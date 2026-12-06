"""Register independent verification of an exact LoopForge artifact."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import tempfile

from server import DEFAULT_PREVIEW_INDEX, checked_preview, validate_preview


IDENTITY = ("projectId", "sessionId", "runId", "generationId", "artifactId")
LOOP_IDENTITY = ("kind", "projectId", "issueId", "runId", "executionGeneration", "nodeId", "attempt", "artifactId")


def load_json(path):
    return json.loads(path.read_text(encoding="utf-8-sig"))


def register(index, binding, artifact, receipt):
    loop = binding.get("kind") == "loop"
    identity = LOOP_IDENTITY if loop else IDENTITY
    if any(binding.get(key) is None or binding[key] != receipt.get(key) for key in identity):
        raise ValueError("The independent receipt must match the native identifiers.")
    if not loop and any(not isinstance(binding[key], str) or not binding[key] for key in identity):
        raise ValueError("The independent receipt does not match all five native identifiers.")
    web = not loop or receipt.get("deliveryKind") == "web"
    limit = 1024 * 1024 if web else 32 * 1024 * 1024
    if artifact.stat().st_size > limit:
        raise ValueError("The native artifact exceeds the registration size limit.")
    file = artifact.read_bytes()
    if (len(file) != binding.get("size") or len(file) > limit or
            (web and (binding.get("mimeType") != "text/html" or artifact.suffix.lower() != ".html"))):
        raise ValueError("Download the exact native artifact. Web preview registration requires a single HTML file.")
    digest = hashlib.sha256(file).hexdigest()
    if ((loop and binding.get("sha256") != digest) or receipt.get("sha256") != digest or receipt.get("verification") != "passed" or
            not receipt.get("verifiedAt") or not receipt.get("checks")):
        raise ValueError("The exact downloaded bytes need a passing independent receipt with a time and checks.")
    entry = validate_preview(receipt)
    if not loop:
        entry["acceptance"] = None
    if web and not checked_preview(entry)["available"]:
        raise ValueError("The recorded preview URL did not return the verified bytes.")

    index.parent.mkdir(parents=True, exist_ok=True)
    lock = index.with_suffix(".lock")
    lock.touch(exist_ok=False)
    try:
        entries = load_json(index) if index.exists() else []
        key_fields = ("kind", "runId", "executionGeneration", "artifactId") if loop else ("sessionId", "artifactId")
        key = tuple(entry[name] for name in key_fields)
        existing = next((item for item in entries if tuple(item.get(name) for name in key_fields) == key), None)
        if existing:
            if any(existing.get(field) != entry.get(field) for field in (*identity, "sha256", "href", "deliveryKind")):
                raise ValueError("This artifact already has a different binding, digest, or preview URL.")
            if existing.get("verification") == "passed" and (
                    entry.get("acceptance") is None or existing.get("acceptance") == "accepted"):
                return "already registered"
            entries.remove(existing)
        staged = None
        try:
            with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=index.parent, delete=False) as handle:
                staged = Path(handle.name)
                json.dump([*entries, {**entry, "checks": receipt["checks"]}], handle, ensure_ascii=False, indent=2)
                handle.write("\n")
                handle.flush()
                os.fsync(handle.fileno())
            staged.replace(index)
        finally:
            if staged is not None:
                staged.unlink(missing_ok=True)
    finally:
        lock.unlink()
    return "registered"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binding", required=True, type=Path, help="Binding JSON downloaded from the Nexus delivery panel")
    parser.add_argument("--artifact", required=True, type=Path, help="HTML downloaded from the associated native attachment")
    parser.add_argument("--receipt", required=True, type=Path, help="Passing independent verification receipt")
    parser.add_argument("--index", type=Path, default=DEFAULT_PREVIEW_INDEX)
    args = parser.parse_args()
    try:
        print(register(args.index, load_json(args.binding), args.artifact, load_json(args.receipt)))
    except (OSError, ValueError, TypeError, KeyError) as error:
        parser.exit(1, f"{error}\n")
