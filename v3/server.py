"""Local universe preview and read-only LoopForge bridge."""

import argparse
import hashlib
import http.client
from http.cookies import CookieError, SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
import os
from pathlib import Path
import re
import ssl
from urllib.parse import parse_qs, urlencode, urlsplit
from run_evidence import MAX_ARTIFACT, result_evidence


ROOT = Path(__file__).resolve().parent
NATIVE = "http://127.0.0.1:8090"
NEXUS_PORT = 4205
DEFAULT_PREVIEW_INDEX = Path(os.environ.get("LOCALAPPDATA", Path.home())) / "FDE-Nexus/v3-review/customer-followup/preview-index.json"
READS = {
    "/api/health", "/api/auth/current", "/api/capabilities", "/api/openapi.yaml",
    "/api/projects", "/api/issues", "/api/assistant/sessions", "/api/workflows",
    "/api/runs", "/api/assistant/models",
}
PUBLIC_FILES = {
    "/": "universe/index.html",
    "/universe.css": "universe/universe.css",
    "/app.js": "universe/app.js",
    "/scene.js": "universe/scene.js",
    "/planet-appearance.js": "universe/planet-appearance.js",
    "/shaders.js": "universe/shaders.js",
    "/loopforge.js": "universe/loopforge.js",
    "/three/three.module.js": "node_modules/three/build/three.module.js",
    "/three/three.core.js": "node_modules/three/build/three.core.js",
    "/brand.png": "universe/brand.png",
}
RUN_READ = re.compile(r"/api/runs/[-a-zA-Z0-9_]{1,120}(?:/stream|/logs|/telemetry|/preview)?")
RUN_EVIDENCE = re.compile(r"/api/runs/([-a-zA-Z0-9_]{1,120})/result-evidence")
SESSION_READ = re.compile(r"/api/assistant/sessions/[-a-zA-Z0-9_]{1,120}/deliverables")
ISSUE_CONVERSATIONS = re.compile(r"/api/issues/[-a-zA-Z0-9_]{1,120}/conversations")
GENERATION_READ = re.compile(r"/api/assistant/sessions/[-a-zA-Z0-9_]{1,120}/generation-facts")


def https_origin(value):
    origin = urlsplit(value)
    if (origin.scheme != "https" or not origin.hostname or origin.username is not None or
            origin.path not in ("", "/") or origin.query or origin.fragment or origin.port == 0 or
            any(char.isspace() or char == "\\" for char in value)):
        raise ValueError("Expected an HTTPS origin without credentials, path, query or fragment.")
    return origin


class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.headers.get("Host") != self.server.public_host:
            self.reply(403, b'{"error":"Use the configured Nexus origin."}')
            return
        path = urlsplit(self.path)
        if path.path == "/deployment-config.js":
            config = "globalThis.NEXUS_DEPLOYMENT = Object.freeze(" + json.dumps(self.server.deployment) + ");\n"
            self.reply(200, config.encode(), "text/javascript")
            return
        if path.path == "/local-preview.json":
            preview = self.server.local_preview
            if self.server.preview_index:
                try:
                    signed = json.loads(self.server.preview_index.read_text(encoding="utf-8-sig"))
                    entries = [validate_preview(entry) for entry in signed]
                except FileNotFoundError:
                    entries = []
                except (OSError, TypeError, ValueError, KeyError):
                    self.reply(502, b'{"error":"Invalid local preview index"}')
                    return
                self.reply(200, json.dumps([checked_preview(item) for item in entries]).encode())
            else:
                self.reply(200, json.dumps(preview and checked_preview(preview)).encode())
            return
        if path.path.startswith("/loopforge/"):
            self.forward(path.path.removeprefix("/loopforge"), path.query)
            return
        item = PUBLIC_FILES.get(path.path)
        if not item or not (ROOT / item).is_file():
            self.reply(404, b'{"error":"Not found."}')
            return
        mime = mimetypes.guess_type(item)[0] or "application/octet-stream"
        self.reply(200, (ROOT / item).read_bytes(), mime)

    def do_POST(self):
        self.reply(405, b'{"error":"Use the native LoopForge page for writes."}')

    def reply(self, status, body, mime="application/json"):
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(body)

    def forward(self, path, query):
        deliverables = bool(SESSION_READ.fullmatch(path))
        generation = bool(GENERATION_READ.fullmatch(path))
        evidence = RUN_EVIDENCE.fullmatch(path)
        if (path not in READS and not RUN_READ.fullmatch(path) and not ISSUE_CONVERSATIONS.fullmatch(path)
                and not deliverables and not generation and not evidence):
            self.reply(404, b'{"error":"This LoopForge route is not exposed."}')
            return
        permitted = {}
        if deliverables:
            path = path.removesuffix("/deliverables")
            permitted = {"view": "recent"}
        elif generation:
            path = path.removesuffix("-facts")
        elif path.endswith("/stream"):
            permitted = {key: value[0] for key, value in parse_qs(query).items()
                         if key in {"after", "logsAfter"} and re.fullmatch(r"[0-9]{1,16}", value[0])}
        elif path == "/api/issues":
            permitted = {key: value[0] for key, value in parse_qs(query).items()
                         if key in {"limit", "offset"} and re.fullmatch(r"[0-9]{1,8}", value[0])}
        accept = "text/event-stream" if path.endswith("/stream") else (
            "application/yaml" if path.endswith(".yaml") else "application/json"
        )
        headers = {"Accept": accept}
        cookie = SimpleCookie()
        try:
            cookie.load(self.headers.get("Cookie", ""))
        except CookieError:
            cookie.clear()
        if "agentflow_user" in cookie:
            headers["Cookie"] = cookie["agentflow_user"].OutputString(attrs=[])
        for header in ("Last-Event-ID",):
            if self.headers.get(header):
                headers[header] = self.headers[header]
        if evidence:
            self.read_run_evidence(evidence[1], headers)
            return
        connection = self.server.upstream(30)
        started = False
        try:
            destination = f"{path}?{urlencode(permitted)}" if permitted else path
            connection.request("GET", destination, headers=headers)
            response = connection.getresponse()
            mime = response.headers.get("Content-Type", "").split(";")[0]
            if mime == "text/event-stream" and response.status == 200:
                self.send_response(200)
                self.send_header("Content-Type", mime)
                self.send_header("Cache-Control", "no-store")
                self.send_header("X-Content-Type-Options", "nosniff")
                self.send_header("X-Accel-Buffering", "no")
                self.end_headers()
                started = True
                while chunk := response.read1(8192):
                    self.wfile.write(chunk)
                    self.wfile.flush()
            elif mime in ("application/json", "application/yaml", "application/x-yaml", "text/yaml", "text/plain"):
                body = response.read(4 * 1024 * 1024 + 1)
                if len(body) > 4 * 1024 * 1024:
                    self.reply(502, b'{"error":"LoopForge response exceeded the preview limit."}')
                elif deliverables and response.status == 200:
                    self.reply(200, session_deliverables(body))
                elif generation and response.status == 200:
                    self.reply(200, generation_facts(body))
                else:
                    self.reply(response.status, body, mime)
            else:
                self.reply(502, b'{"error":"Unexpected LoopForge response."}')
        except (OSError, http.client.HTTPException, ValueError, TypeError, AttributeError):
            if not started:
                try:
                    self.reply(502, json.dumps({"error": "LoopForge unreachable"}).encode())
                except OSError:
                    pass
        finally:
            connection.close()
            self.close_connection = True

    def read_run_evidence(self, run_id, headers):
        def fetch(destination, limit):
            connection = self.server.upstream(4)
            try:
                connection.request("GET", destination, headers={**headers, "Accept": "*/*"})
                response = connection.getresponse()
                if response.status != 200:
                    return response.status, None
                body = response.read(limit + 1)
                return (200, body) if len(body) <= min(limit, MAX_ARTIFACT) else (502, None)
            except (OSError, http.client.HTTPException):
                return 502, None
            finally:
                connection.close()

        try:
            status, raw = fetch("/api/runs/" + run_id, 4 * 1024 * 1024)
            if status != 200:
                self.reply(status, b'{"error":"Cannot read the native Run."}')
                return
            run = json.loads(raw)
            if run.get("id") != run_id or run.get("kind") == "workspace":
                self.reply(409, b'{"error":"Run identity does not match."}')
                return
            self.reply(200, json.dumps(result_evidence(run, fetch)).encode())
        except (ValueError, TypeError, KeyError, AttributeError):
            self.reply(502, b'{"error":"Malformed native delivery evidence."}')


def session_deliverables(body):
    session = json.loads(body)
    files = {}
    replies = {}
    requested_at = None
    requests = []
    for message in session.get("messages") or []:
        if message.get("role") == "user":
            requested_at = requested_at or message.get("createdAt")
            content = message.get("content")
            requests.append({"at": message.get("createdAt"), "text": content[:420] if isinstance(content, str) else None,
                             "generationId": message.get("generationId")})
        if message.get("role") != "assistant":
            continue
        generation_id = message.get("generationId")
        if generation_id:
            reply = {key: message.get(key) for key in ("generationId", "createdAt", "startedAt", "unfinished")}
            reply["activity"] = [event_signature(step) for step in message.get("activity") or [] if step.get("kind")]
            explicit = [item for item in requests if item["generationId"] == generation_id]
            paired = explicit or [item for item in requests if not item["generationId"]]
            if len(paired) == 1 and (explicit or len(requests) == 1):
                reply["request"] = {**paired[0], "relation": "native" if explicit else "conversation-order"}
            replies[generation_id] = reply
        requests = []
        for item in message.get("attachments") or []:
            if item.get("id") and item.get("name"):
                own = {key: item.get(key) for key in ("id", "name", "mimeType", "size")}
                own.update({"generationId": generation_id, "publishedAt": message.get("createdAt")})
                previous = files.get(item["id"])
                if previous and previous["generationId"] != generation_id:
                    own.update(generationId=None, publishedAt=None)
                files[item["id"]] = own
    return json.dumps({
        "id": session["id"], "projectId": session.get("projectId"), "issueId": session.get("issueId"),
        "workspaceRunId": session.get("workspaceRunId"), "partial": session.get("messagesPartial", False),
        "requestedAt": requested_at,
        "items": list(files.values()), "replies": list(replies.values()),
    }, ensure_ascii=False).encode()


def generation_facts(body):
    generation = json.loads(body)
    facts = {key: generation.get(key) for key in (
        "id", "sessionId", "projectId", "workspaceRunId", "status", "cancelRequested", "startedAt", "updatedAt", "messageCount"
    )}
    events = []
    for entry in generation.get("events") or []:
        data = entry.get("data") or {}
        if isinstance(data, dict):
            event_type = data.get("kind") or data.get("type")
            if isinstance(event_type, str):
                events.append({"sequence": entry.get("sequence"), **event_signature(data)})
    facts["events"] = events
    return json.dumps(facts, ensure_ascii=False).encode()


def event_signature(event):
    return {"type": event.get("kind") or event.get("type"), "at": event.get("at") or event.get("createdAt"),
            "tool": event.get("tool"), "failed": event.get("failed", False)}


def validate_preview(entry):
    keys = ("projectId", "sessionId", "runId", "generationId", "artifactId", "href",
            "sha256", "verification", "verifiedAt", "acceptance")
    if entry.get("kind") == "loop":
        strings = ("projectId", "issueId", "runId", "nodeId", "artifactId", "verifiedAt")
        integers = ("executionGeneration", "attempt")
        if (any(not isinstance(entry.get(key), str) or not entry[key].strip() for key in strings) or
                any(type(entry.get(key)) is not int or entry[key] < 1 for key in integers) or
                entry.get("deliveryKind") not in ("web", "file") or entry.get("verification") != "passed"):
            raise ValueError("A LOOP receipt needs exact native identifiers and a passing verification")
        if entry.get("acceptance") not in (None, "accepted") or (
                entry.get("acceptance") == "accepted" and
                any(not isinstance(entry.get(key), str) or not entry[key].strip() for key in ("acceptedAt", "acceptedBy"))):
            raise ValueError("Acceptance needs an explicit reviewer and time")
        keys += (*strings, *integers, "kind", "deliveryKind", "acceptedAt", "acceptedBy")
    if not re.fullmatch(r"[0-9a-f]{64}", entry["sha256"]):
        raise ValueError("The preview must have a SHA-256 digest")
    if entry.get("kind") == "loop" and entry["deliveryKind"] == "file":
        if entry.get("href"):
            raise ValueError("File verification does not include a web preview")
        return {key: entry.get(key) for key in keys}
    href = urlsplit(entry["href"])
    if (href.scheme != "http" or href.hostname != "localhost" or href.username or not href.port or
            href.path != "/" or href.query or href.fragment):
        raise ValueError("The preview must be on a separate localhost origin")
    return {key: entry.get(key) for key in keys}


def checked_preview(preview):
    if preview.get("kind") == "loop" and preview.get("deliveryKind") == "file":
        return {**preview, "available": False, "previewStatus": "not-required"}
    host = urlsplit(preview["href"])
    connection = http.client.HTTPConnection("127.0.0.1", host.port, timeout=1.5)
    try:
        connection.request("GET", "/", headers={"Host": host.netloc})
        response = connection.getresponse()
        if response.status != 200 or not response.headers.get("Content-Type", "").startswith("text/html"):
            status = "unavailable"
        else:
            body = response.read(1024 * 1024 + 1)
            status = "ready" if len(body) <= 1024 * 1024 and hashlib.sha256(body).hexdigest() == preview["sha256"] else "digest-mismatch"
    except (OSError, http.client.HTTPException):
        status = "offline"
    finally:
        connection.close()
    return {**preview, "available": status == "ready", "previewStatus": status}


class NexusServer(ThreadingHTTPServer):
    request_queue_size = 32

    def upstream(self, timeout):
        origin = self.loopforge
        if origin.scheme == "https":
            return http.client.HTTPSConnection(origin.hostname, origin.port, timeout=timeout, context=self.tls_context)
        return http.client.HTTPConnection(origin.hostname, origin.port, timeout=timeout)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=NEXUS_PORT)
    parser.add_argument("--local-preview", type=Path, help="Optional manifest for one reviewed local artifact")
    parser.add_argument("--delivery-evidence", type=Path, help="Optional independent verification receipt for the local artifact")
    parser.add_argument("--preview-index", type=Path, help="Optional local preview receipts read on each request")
    parser.add_argument("--loopforge-url", help="Single LoopForge HTTPS origin for API and native links")
    parser.add_argument("--public-url", help="Nexus HTTPS origin behind a reverse proxy on the same hostname")
    parser.add_argument("--loopforge-ca", type=Path, help="Trusted CA bundle for the LoopForge origin")
    args = parser.parse_args()
    external = bool(args.loopforge_url or args.public_url or args.loopforge_ca)
    loopforge = urlsplit(NATIVE)
    public = urlsplit(f"http://127.0.0.1:{args.port}")
    tls_context = None
    policies = {}
    if external:
        if not args.loopforge_url or not args.public_url or any((args.preview_index, args.local_preview, args.delivery_evidence)):
            parser.error("External mode needs both HTTPS origins and cannot use local preview receipts.")
        try:
            loopforge, public = map(https_origin, (args.loopforge_url, args.public_url))
            if loopforge.hostname != public.hostname or (loopforge.port or 443) == (public.port or 443):
                raise ValueError("LoopForge and Nexus need the same hostname and distinct HTTPS ports for the native session cookie.")
            tls_context = ssl.create_default_context(cafile=str(args.loopforge_ca) if args.loopforge_ca else None)
        except (OSError, ValueError) as error:
            parser.error(str(error))
    elif (ROOT / "local-phase-policies.json").is_file():
        policies = json.loads((ROOT / "local-phase-policies.json").read_text(encoding="utf-8"))
    preview = None
    if args.local_preview:
        manifest = json.loads(args.local_preview.read_text(encoding="utf-8-sig"))
        href = urlsplit(manifest["href"])
        if href.scheme != "http" or href.hostname != "localhost" or href.username or not href.port or href.path != "/" or href.query or href.fragment:
            parser.error("The local artifact needs a separate localhost origin and a root URL")
        preview = {key: manifest[key] for key in ("sessionId", "artifactId", "href", "sha256")}
        if args.delivery_evidence:
            receipt = json.loads(args.delivery_evidence.read_text(encoding="utf-8-sig"))
            if any(receipt.get(key) != preview[key] for key in ("sessionId", "artifactId", "sha256")):
                parser.error("Independent verification must reference the exact preview artifact")
            preview.update({key: receipt.get(key) for key in ("projectId", "runId", "generationId", "verification", "acceptance")})
    with NexusServer(("127.0.0.1", args.port), Handler) as server:
        server.loopforge = loopforge
        server.public_host = public.netloc
        server.tls_context = tls_context
        server.deployment = {"loopforgeUrl": loopforge.geturl(), "external": external, "phasePolicies": policies}
        server.local_preview = preview
        server.preview_index = None if external else args.preview_index or (
            DEFAULT_PREVIEW_INDEX if not args.local_preview and (ROOT / "local-phase-policies.json").is_file() else None)
        print(f"FDE Nexus universe at http://127.0.0.1:{args.port}/", flush=True)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
