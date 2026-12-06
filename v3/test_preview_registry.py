import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import tempfile
import threading
import unittest

from register_preview import register
from server import checked_preview, https_origin, session_deliverables


class DeploymentOriginTest(unittest.TestCase):
    def test_requires_an_https_origin(self):
        self.assertEqual(https_origin("https://review.example.org:8443/").hostname, "review.example.org")
        for value in ("http://review.example.org", "https://u@example.org", "https://example.org/api",
                      "https://example.org?next=other", "https://example.org#settings", "https://example.org:0"):
            with self.subTest(value=value), self.assertRaises(ValueError):
                https_origin(value)


class PreviewRegistryTest(unittest.TestCase):
    def setUp(self):
        folder = self.enterContext(tempfile.TemporaryDirectory())
        self.artifact = Path(folder) / "reviewed.html"
        self.index = Path(folder) / "preview-index.json"
        data = b"<h1>Independent fixture</h1>"
        self.artifact.write_bytes(data)

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):
                self.send_response(200)
                self.send_header("Content-Type", "text/html")
                self.end_headers()
                self.wfile.write(self.server.body)

            def log_message(self, *args):
                pass

        self.service = self.enterContext(ThreadingHTTPServer(("127.0.0.1", 0), Handler))
        self.service.body = data
        threading.Thread(target=self.service.serve_forever, daemon=True).start()
        self.addCleanup(self.service.shutdown)
        self.binding = dict(projectId="p", sessionId="s", runId="r", generationId="g", artifactId="a",
                            mimeType="text/html", size=len(data))
        self.receipt = dict(self.binding, verification="passed", verifiedAt="2026-12-04T00:00:00Z",
                            checks=["fixture"], sha256=hashlib.sha256(data).hexdigest(),
                            href=f"http://localhost:{self.service.server_port}/")

    def test_registration_is_idempotent_and_another_round_cannot_replace_it(self):
        self.assertEqual(register(self.index, self.binding, self.artifact, self.receipt), "registered")
        previous = self.index.read_bytes()
        self.assertEqual(register(self.index, self.binding, self.artifact, self.receipt), "already registered")
        with self.assertRaisesRegex(ValueError, "identifiers"):
            register(self.index, dict(self.binding, generationId="new"), self.artifact, self.receipt)
        self.assertEqual(self.index.read_bytes(), previous)
        self.assertFalse(self.index.with_suffix(".lock").exists())

    def test_digest_mismatch_and_stopped_preview_are_distinct(self):
        self.assertEqual(checked_preview(self.receipt)["previewStatus"], "ready")
        self.service.body = b"<h1>Changed</h1>"
        self.assertEqual(checked_preview(self.receipt)["previewStatus"], "digest-mismatch")
        with self.assertRaisesRegex(ValueError, "verified bytes"):
            register(self.index, self.binding, self.artifact, self.receipt)
        self.service.shutdown()
        self.service.server_close()
        self.assertEqual(checked_preview(self.receipt)["previewStatus"], "offline")
        self.assertFalse(self.index.exists())

    def test_reply_provenance_hides_ambiguous_request_and_attachment(self):
        data = {"id": "s", "messages": [
            {"role": "user", "content": "The first request"},
            {"role": "assistant", "generationId": "old", "attachments": [{"id": "shared", "name": "index.html"}]},
            {"role": "user", "content": "Two candidates"},
            {"role": "user", "content": "Another candidate"},
            {"role": "assistant", "generationId": "new", "attachments": [{"id": "shared", "name": "index.html"}]},
        ]}
        got = json.loads(session_deliverables(json.dumps(data).encode()))
        self.assertEqual(got["replies"][0]["request"]["text"], "The first request")
        self.assertNotIn("request", got["replies"][1])
        self.assertIsNone(got["items"][0]["generationId"])

    def test_loop_file_receipt_checks_exact_generation_attempt_and_digest_without_a_preview(self):
        self.artifact.write_bytes(b"Signed delivery report")
        digest = hashlib.sha256(self.artifact.read_bytes()).hexdigest()
        binding = dict(kind="loop", projectId="p", issueId="i", runId="r", executionGeneration=2, nodeId="ship",
                       attempt=1, artifactId="a", mimeType="text/markdown", size=22, sha256=digest)
        receipt = dict(binding, deliveryKind="file", verification="passed", verifiedAt="2026-12-05T00:00:00Z",
                       checks=["read final delivery"], acceptance="accepted", acceptedBy="reviewer",
                       acceptedAt="2026-12-05T00:02:00Z")
        with self.assertRaisesRegex(ValueError, "identifiers"):
            register(self.index, binding, self.artifact, dict(receipt, executionGeneration=3))
        self.assertEqual(register(self.index, binding, self.artifact, receipt), "registered")
        entry, = json.loads(self.index.read_text())
        self.assertEqual(entry["acceptance"], "accepted")
        self.assertEqual(checked_preview(entry)["previewStatus"], "not-required")
        self.assertFalse(checked_preview(entry)["available"])

    def test_loop_web_receipt_requires_live_matching_bytes(self):
        binding = dict(kind="loop", projectId="p", issueId="i", runId="r", executionGeneration=2,
                       nodeId="ship", attempt=2, artifactId="a", mimeType="text/html",
                       size=self.binding["size"], sha256=self.receipt["sha256"])
        receipt = dict(binding, deliveryKind="web", verification="passed", verifiedAt="2026-12-05T00:00:00Z",
                       checks=["real fixture page"], href=self.receipt["href"])
        self.assertEqual(register(self.index, binding, self.artifact, receipt), "registered")
        entry, = json.loads(self.index.read_text())
        self.assertTrue(checked_preview(entry)["available"])
        self.service.body = b"<h1>Different delivery</h1>"
        self.assertEqual(checked_preview(entry)["previewStatus"], "digest-mismatch")


if __name__ == "__main__":
    unittest.main()
