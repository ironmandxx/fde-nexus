"""Read-only checks against current, native Run artifacts."""

from datetime import datetime, timezone
from hashlib import sha256
from io import BytesIO
import json
from pathlib import PurePosixPath
import re
from urllib.parse import quote
from zipfile import BadZipFile, ZipFile


MAX_ARTIFACT = 32 * 1024 * 1024
MAX_PROOF = 64 * 1024
ID = re.compile(r"[-a-zA-Z0-9_]{1,120}")
SHA = re.compile(r"[0-9a-f]{64}")
CHECKS = {"static-check.json", "verification.json", "backend-check.json"}
FILES = {".xlsx", ".xls", ".pdf", ".csv", ".docx", ".pptx", ".zip", ".html", ".htm"}
CHECKSUM_LINE = re.compile(r"([0-9a-f]{64}) [ *](.+)")


def read_state(status):
    return {200: "ready", 401: "login", 403: "forbidden", 404: "missing", 410: "expired"}.get(status, "unavailable")


def bound(artifact):
    return {key: artifact[key] for key in ("id", "nodeId", "attempt", "sha256")}


def zip_manifest(body):
    with ZipFile(BytesIO(body)) as site:
        files = [info for info in site.infolist() if not info.is_dir()]
        if len(files) > 2000 or sum(info.file_size for info in files) > MAX_ARTIFACT:
            raise ValueError("Site archive exceeds check limits")
        manifest = {info.filename: sha256(site.read(info)).hexdigest() for info in files}
        if len(manifest) != len(files):
            raise ValueError("Duplicate archive entries")
        return manifest


def report_manifest(raw, source_prefix):
    manifest = {}
    for line in raw.decode("utf-8-sig").splitlines():
        match = CHECKSUM_LINE.fullmatch(line)
        if not match or not match[2].startswith(source_prefix):
            continue
        path = match[2].removeprefix(source_prefix)
        if not path or "\\" in path or any(part in ("", ".", "..") for part in path.split("/")) or path in manifest:
            return {}
        manifest[path] = match[1]
    return manifest


def success_ancestors(edges, target):
    pending = [target]
    visited = {target}
    while pending:
        node = pending.pop()
        for edge in edges:
            source = edge.get("source")
            if source and edge.get("target") == node and edge.get("when") in (None, "success") and source not in visited:
                visited.add(source)
                pending.append(source)
    return visited - {target}


def result_evidence(run, fetch):
    prefix = "/api/runs/" + quote(run["id"], safe="")
    snapshot = run.get("workflowSnapshot") or {}
    graph = {node["id"]: node for node in snapshot.get("nodes") or []}
    nodes = run.get("nodes") or {}
    generation = run.get("executionGeneration")
    candidates = []
    for item in run.get("artifacts") or []:
        node = nodes.get(item.get("nodeId")) or {}
        if (item.get("runId") == run["id"] and not item.get("stale") and
                item.get("executionGeneration") in (None, generation) and
                isinstance(item.get("attempt"), int) and item["attempt"] > 0 and
                item["attempt"] == node.get("attempt") and node.get("status") == "succeeded" and
                ID.fullmatch(item.get("id") or "") and SHA.fullmatch(item.get("sha256") or "") and
                isinstance(item.get("path"), str)):
            candidates.append(item)
    candidates.sort(key=lambda item: item.get("createdAt") or "", reverse=True)

    def archive(item, limit=MAX_ARTIFACT):
        status, body = fetch(prefix + "/artifacts/" + quote(item["id"], safe=""), limit)
        state = read_state(status)
        if state == "ready" and sha256(body).hexdigest() != item["sha256"]:
            return "mismatch", None
        return state, body

    def required_output(item):
        return any(out.get("path") == item["path"] and out.get("required") is True
                   for out in graph.get(item["nodeId"], {}).get("artifactOutputs") or [])

    proof = []
    approvals = []
    for item in [x for x in candidates if PurePosixPath(x["path"]).name in CHECKS and
                 required_output(x)][:6]:
        state, raw = archive(item, MAX_PROOF)
        if state != "ready":
            continue
        try:
            check = json.loads(raw)
        except (UnicodeError, ValueError):
            continue
        if isinstance(check, dict):
            proof.append((item, check))

    for item in [x for x in candidates if x["path"] == "decision.md" and
                 graph.get(x["nodeId"], {}).get("type") == "approval"][:6]:
        state, raw = archive(item, MAX_PROOF)
        if state == "ready" and raw.splitlines()[:3] == [b"# Approval", b"", b"Approved by a human gate."]:
            approvals.append(bound(item))

    spec = snapshot.get("preview") or {}
    source_prefix = spec.get("sourcePath", "dist").rstrip("/") + "/"
    entry = source_prefix + spec.get("indexFile", "index.html") if spec.get("enabled") else None
    artifacts = []
    site_manifests = {}
    web_entry = None
    for item in [x for x in candidates if PurePosixPath(x["path"]).suffix.lower() in FILES][:8]:
        suffix = PurePosixPath(item["path"]).suffix.lower()
        record = {**bound(item), "kind": "web" if suffix in (".html", ".htm") else "file"}
        digest = item["sha256"]
        for checked, data in proof:
            if (item["path"] == entry == data.get("entry") and data.get("check") == "passed" and
                    digest == data.get("entry_sha256")):
                record["check"] = bound(checked)
            elif (suffix == ".xlsx" and data.get("format_check") == "passed" and
                  digest == data.get("xlsx_sha256") and item["nodeId"] == checked["nodeId"]):
                record["check"] = bound(checked)
            elif suffix == ".zip" and data.get("result") == "passed" and digest == data.get("source_sha256"):
                record.update(kind="source", check=bound(checked))
            elif suffix == ".zip" and data.get("check") == "passed" and digest == data.get("site_zip_sha256"):
                # A site ZIP is a download for the web result, not a second completed delivery.
                record.update(kind="site-bundle", check=bound(checked))
        record["archive"], raw = archive(item)
        if record["kind"] == "site-bundle" and record["archive"] == "ready":
            try:
                site_manifests[record["check"]["id"]] = zip_manifest(raw)
            except (BadZipFile, ValueError, RuntimeError, NotImplementedError):
                record["archive"] = "mismatch"
        if item["path"] == entry and record["archive"] == "ready" and web_entry is None:
            web_entry = record
        artifacts.append(record)

    preview = {"state": "not-required"}
    if spec.get("enabled") or any(a["kind"] == "web" for a in artifacts):
        status, raw = fetch(prefix + "/preview", MAX_PROOF)
        preview = {"state": read_state(status)}
        if status == 200:
            value = json.loads(raw)
            if value.get("runId") != run["id"] or not value.get("id"):
                preview["state"] = "mismatch"
            elif value.get("status") == "ready":
                preview["state"] = "unverified"
                expires = value.get("expiresAt")
                if expires and datetime.fromisoformat(expires.replace("Z", "+00:00")) <= datetime.now(timezone.utc):
                    preview["state"] = "expired"
                elif web_entry and entry == value.get("sourcePath", "").rstrip("/") + "/" + value.get("entryFile", ""):
                    status, bundle = fetch(prefix + "/preview/download", MAX_ARTIFACT)
                    preview["state"] = read_state(status)
                    if status == 200:
                        try:
                            actual = zip_manifest(bundle)
                            expected = site_manifests.get(web_entry.get("check", {}).get("id"))
                            report = None
                            if not web_entry.get("check"):
                                # Legacy frontend flows archive a test report before building preview.
                                ancestors = success_ancestors(snapshot.get("edges") or [], web_entry["nodeId"])
                                reports = [item for item in candidates if item["path"] == "test-report.md" and
                                           item["nodeId"] in ancestors and required_output(item) and
                                           (nodes[item["nodeId"]].get("gateResult") or {}).get("decision") == "pass"]
                                if len(reports) == 1:
                                    status, raw = archive(reports[0], MAX_PROOF)
                                    if status == "ready":
                                        expected = report_manifest(raw, source_prefix) or None
                                        report = reports[0] if expected else None
                            if actual.get(value["entryFile"]) != web_entry["sha256"] or (expected is not None and actual != expected):
                                preview["state"] = "mismatch"
                            elif expected is not None or len(actual) == 1:
                                if report:
                                    web_entry["check"] = bound(report)
                                preview.update(state="ready", artifactId=web_entry["id"])
                            else:
                                preview["state"] = "unverified"
                        except (BadZipFile, KeyError, RuntimeError, ValueError, NotImplementedError):
                            preview["state"] = "mismatch"
            else:
                preview["state"] = value.get("status") or "unknown"
    return {"runId": run["id"], "revision": run.get("revision"), "executionGeneration": generation,
            "artifacts": artifacts, "approvals": approvals, "preview": preview}
