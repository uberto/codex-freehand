"""Exercise a native build's edit_history tool against a scripted Responses provider."""

import json
import os
from pathlib import Path
import tempfile
import threading
import unittest
from http.server import ThreadingHTTPServer

from compare_native_prompts import ResponsesHandler, capture


class HistoryProvider(ResponsesHandler):
    def do_POST(self):
        request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.server.requests.append(request)
        turn = len(self.server.requests)
        calls = [
            {},
            {"call_id": "missing", "replacement": "invalid edit"},
            {"call_id": "c1", "replacement": "condensed finding"},
            {"call_id": "c1", "replacement": ""},
        ]
        if turn <= len(calls):
            item = {
                "id": f"fc{turn}",
                "type": "function_call",
                "call_id": f"c{turn}",
                "name": "edit_history",
                "arguments": json.dumps(calls[turn - 1]),
            }
        else:
            item = {
                "id": "final",
                "type": "message",
                "role": "assistant",
                "content": [{"type": "output_text", "text": "ok"}],
            }
        response = {"id": f"r{turn}"}
        events = [
            {"type": "response.created", "response": response},
            {"type": "response.output_item.done", "item": item},
            {"type": "response.completed", "response": response},
        ]
        data = "".join(f"data: {json.dumps(event)}\n\n" for event in events).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


class NativeHistoryTest(unittest.TestCase):
    def test_model_request_after_edit(self):
        binary = os.environ.get("CODEX_TEST_BINARY", "codex")
        with ThreadingHTTPServer(("127.0.0.1", 0), HistoryProvider) as server:
            server.requests = []
            threading.Thread(target=server.serve_forever, daemon=True).start()
            try:
                with tempfile.TemporaryDirectory() as tmp:
                    capture(
                        server,
                        binary,
                        Path(tmp, "home"),
                        "gpt-5.5",
                        ["--enable", "editable_history"],
                        ephemeral=False,
                    )
                    records = [
                        json.loads(line)
                        for file in (Path(tmp, "home") / "sessions").rglob("*.jsonl")
                        for line in file.read_text().splitlines()
                    ]
                    originals = [
                        record["payload"].get("output")
                        for record in records
                        if record.get("type") == "response_item"
                        and record["payload"].get("call_id") == "c1"
                        and record["payload"].get("type") == "function_call_output"
                    ]
                    self.assertIn("No completed tool results.", str(originals))
            finally:
                server.shutdown()
            requests = server.requests
        self.assertEqual(len(requests), 5)
        # Incremental tool declarations can appear in input as well as tools.
        self.assertIn("After extracting a finding", json.dumps(requests[0]))

        def outputs(request):
            return {
                item["call_id"]: item["output"]
                for item in request["input"]
                if item.get("type") == "function_call_output"
            }

        self.assertIn("No completed tool results.", str(outputs(requests[1])["c1"]))
        self.assertEqual(outputs(requests[2])["c1"], outputs(requests[1])["c1"])
        self.assertEqual(outputs(requests[3])["c1"], "condensed finding")
        self.assertEqual(outputs(requests[4])["c1"], "")
        self.assertIn("c4", outputs(requests[4]))


if __name__ == "__main__":
    unittest.main()
