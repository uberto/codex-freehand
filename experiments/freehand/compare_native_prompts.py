"""Compare two native CLI requests against a loopback Responses endpoint."""

import argparse
import json
import os
import subprocess
import tempfile
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path


class ResponsesHandler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_GET(self):
        self.send_error(404)

    def do_POST(self):
        self.server.requests.append(
            json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        )
        events = [
            {"type": "response.created", "response": {"id": "r1"}},
            {
                "type": "response.output_item.done",
                "item": {
                    "type": "message",
                    "id": "m1",
                    "role": "assistant",
                    "content": [{"type": "output_text", "text": "ok"}],
                },
            },
            {"type": "response.completed", "response": {"id": "r1"}},
        ]
        data = "".join(f"data: {json.dumps(event)}\n\n" for event in events).encode()
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def capture(server, binary, home, model, overrides, *, ephemeral=True):
    home.mkdir()
    env = {k: os.environ[k] for k in ("PATH", "TMPDIR", "LANG") if k in os.environ}
    env.update(HOME=str(home), CODEX_HOME=str(home), MOCK_TEST_KEY="dummy")
    provider = (
        'model_providers.mock={name="mock",'
        f'base_url="http://127.0.0.1:{server.server_port}/v1",'
        'env_key="MOCK_TEST_KEY",wire_api="responses"}'
    )
    server.requests.clear()
    subprocess.run(
        [
            binary,
            "exec",
            *(["--ephemeral"] if ephemeral else []),
            "--skip-git-repo-check",
            "--model",
            model,
            "-c",
            provider,
            "-c",
            'model_provider="mock"',
            *overrides,
            "Respond with ok.",
        ],
        cwd=home.parent,
        env=env,
        stdin=subprocess.DEVNULL,
        stdout=subprocess.DEVNULL,
        check=True,
        timeout=60,
    )
    return server.requests[-1]


def instruction_texts(request):
    if request.get("instructions"):
        return [request["instructions"]]
    return [
        part["text"]
        for item in request["input"]
        if item.get("role") in ("developer", "system")
        for part in item["content"]
        if part.get("type") == "input_text"
    ]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--codex", default="codex", help="Path or command for the stock CLI"
    )
    parser.add_argument(
        "--unleashed", help="Test the packaged command's default prompt"
    )
    parser.add_argument("--model", default="gpt-5.5")
    args = parser.parse_args()
    prompt = Path(__file__).with_name("native-minimal.md").resolve()
    override = (
        []
        if args.unleashed
        else ["-c", "model_instructions_file=" + json.dumps(str(prompt))]
    )
    with ThreadingHTTPServer(("127.0.0.1", 0), ResponsesHandler) as server:
        server.requests = []
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with tempfile.TemporaryDirectory() as tmp:
                stock = capture(server, args.codex, Path(tmp, "stock"), args.model, [])
                minimal = capture(
                    server,
                    args.unleashed or args.codex,
                    Path(tmp, "minimal"),
                    args.model,
                    override,
                )
        finally:
            server.shutdown()
    stock_texts, minimal_texts = map(instruction_texts, (stock, minimal))
    expected = prompt.read_text().strip()
    index = [text.strip() for text in minimal_texts].index(expected)
    if (
        len(stock_texts) != len(minimal_texts)
        or stock_texts[index] == minimal_texts[index]
    ):
        raise RuntimeError("Could not match the replaced base instruction")
    if stock.get("tools") != minimal.get("tools"):
        raise RuntimeError("The top-level tool schemas differed")
    print(
        json.dumps(
            {
                "model": args.model,
                "stock_chars": len(stock_texts[index]),
                "minimal_chars": len(minimal_texts[index]),
                "top_level_tools": len(stock.get("tools", [])),
            },
            indent=2,
        )
    )


if __name__ == "__main__":
    main()
