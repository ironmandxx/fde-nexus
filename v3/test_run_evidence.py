from hashlib import sha256
from io import BytesIO
import json
import unittest
from zipfile import ZipFile

from run_evidence import result_evidence


def bundled(files):
    buffer = BytesIO()
    with ZipFile(buffer, "w") as archive:
        for name, body in files.items():
            archive.writestr(name, body)
    return buffer.getvalue()


class RunEvidenceTests(unittest.TestCase):
    def fixture(self):
        html = b"<html><script src='app.js'></script></html>"
        site = {"index.html": html, "app.js": b"console.log(1)"}
        package = bundled(site)
        check = json.dumps({
            "entry": "dist/index.html", "entry_sha256": sha256(html).hexdigest(),
            "site_zip_sha256": sha256(package).hexdigest(), "check": "passed",
        }).encode()
        decision = "# Approval\n\nApproved by a human gate.\n\n人工批准继续".encode()
        artifacts = []
        data = {}
        for ident, node, name, value in [
            ("entry", "preview", "dist/index.html", html), ("zip", "pack", "delivery/site.zip", package),
            ("check", "pack", "delivery/static-check.json", check), ("decision", "accept", "decision.md", decision),
        ]:
            artifacts.append({"id": ident, "runId": "r", "nodeId": node, "path": name, "attempt": 1,
                              "sha256": sha256(value).hexdigest(), "executionGeneration": 5})
            data["/artifacts/" + ident] = (200, value)
        data["/preview"] = (200, json.dumps({"id": "pv", "runId": "r", "sourcePath": "dist",
                                            "entryFile": "index.html", "status": "ready"}).encode())
        data["/preview/download"] = (200, package)
        run = {"id": "r", "executionGeneration": 5, "revision": 9, "artifacts": artifacts,
               "nodes": {n: {"status": "succeeded", "attempt": 1} for n in ["pack", "preview", "accept"]},
               "workflowSnapshot": {"preview": {"enabled": True}, "nodes": [
                   {"id": "pack", "artifactOutputs": [{"path": "delivery/static-check.json", "required": True}]},
                   {"id": "accept", "type": "approval"},
               ]}}
        return run, data, site

    def check(self, run, data):
        return result_evidence(run, lambda path, _limit: data.get(path.removeprefix("/api/runs/r"), (404, None)))

    def test_binds_native_preview_and_full_archive_to_the_same_bytes(self):
        run, data, _ = self.fixture()
        evidence = self.check(run, data)
        self.assertEqual(evidence["preview"], {"state": "ready", "artifactId": "entry"})
        self.assertEqual(evidence["artifacts"][0]["check"]["id"], "check")
        self.assertEqual(evidence["approvals"][0]["id"], "decision")
        self.assertEqual(evidence["executionGeneration"], 5)

    def test_rejects_mixed_assets_and_prior_generation_receipts(self):
        run, data, site = self.fixture()
        data["/preview/download"] = (200, bundled({**site, "app.js": b"wrong version"}))
        self.assertEqual(self.check(run, data)["preview"]["state"], "mismatch")
        run["artifacts"][2]["executionGeneration"] = 4
        self.assertTrue(all("check" not in item for item in self.check(run, data)["artifacts"]))

    def legacy_frontend(self):
        run, data, site = self.fixture()
        report = ("# Test results\n\n```text\n" + "".join(
            f"{sha256(body).hexdigest()}  dist/{name}\n" for name, body in site.items()
        ) + "```\n").encode()
        run["artifacts"] = [item for item in run["artifacts"] if item["id"] in ("entry", "decision")]
        run["artifacts"].append({"id": "report", "runId": "r", "nodeId": "site-tests", "path": "test-report.md",
                                 "attempt": 2, "executionGeneration": 5, "sha256": sha256(report).hexdigest()})
        run["nodes"]["site-tests"] = {"status": "succeeded", "attempt": 2, "gateResult": {"decision": "pass"}}
        run["workflowSnapshot"].update(nodes=[
            {"id": "site-tests", "artifactOutputs": [{"path": "test-report.md", "required": True}]},
            {"id": "preview", "artifactOutputs": [{"path": "dist/index.html", "required": True}]},
            {"id": "accept", "type": "approval"},
        ], edges=[{"source": "site-tests", "target": "preview", "when": "success"},
                  {"source": "preview", "target": "accept", "when": "success"}])
        data["/artifacts/report"] = (200, report)
        return run, data, site

    def test_accepts_full_matching_native_site_from_required_passing_test_report(self):
        run, data, _ = self.legacy_frontend()
        evidence = self.check(run, data)
        self.assertEqual(evidence["preview"], {"state": "ready", "artifactId": "entry"})
        self.assertEqual(evidence["artifacts"][0]["check"]["id"], "report")

    def test_rejects_extra_or_changed_files_and_unbound_markup_reports(self):
        run, data, site = self.legacy_frontend()
        for changed in ({**site, "app.js": b"wrong"}, {**site, "extra.js": b"extra"}):
            data["/preview/download"] = (200, bundled(changed))
            self.assertEqual(self.check(run, data)["preview"]["state"], "mismatch")
            self.assertNotIn("check", self.check(run, data)["artifacts"][0])
        for change in [
            lambda r: r["nodes"]["site-tests"].update(gateResult={"decision": "fail"}),
            lambda r: r["nodes"]["site-tests"].update(attempt=3),
            lambda r: r["artifacts"][-1].update(executionGeneration=4),
            lambda r: r["workflowSnapshot"]["edges"][0].update(when="failure"),
        ]:
            run, data, _ = self.legacy_frontend()
            change(run)
            evidence = self.check(run, data)
            self.assertEqual(evidence["preview"]["state"], "unverified")
            self.assertNotIn("check", evidence["artifacts"][0])

    def test_distinguishes_archive_failures_and_preview_expiry(self):
        run, data, _ = self.fixture()
        for code, state in [(403, "forbidden"), (404, "missing"), (502, "unavailable"), (410, "expired")]:
            data["/preview"] = (code, None)
            evidence = self.check(run, data)
            self.assertEqual(evidence["preview"]["state"], state)
            self.assertEqual(evidence["artifacts"][0]["archive"], "ready")
        data["/artifacts/entry"] = (200, b"wrong")
        self.assertEqual(self.check(run, data)["artifacts"][0]["archive"], "mismatch")
