#!/usr/bin/env python3
"""Send each model one real request a minute and say whether it worked.

A health check that asks "is the server up" stays green while requests fail. On 2026-10-05 a
backend had been answering HTTP 500 to every request that carried a `strict: true` tool for five
days, behind a probe that sent no tools. This probe sends what agents send: a chat request with a
strict tool, an embeddings request, a rerank request, or a small image for an OCR model to read,
through the gateway, with a key of its own.

It runs in two ways.

As a service, it probes on an interval and serves the results to Prometheus:

    export PROBE_API_KEY=sk-33pol-...          # an inference key issued for the probe
    python3 scripts/gateway-probe.py --gateway http://localhost:8080 --listen 0.0.0.0:9115

Once, for a cron job or a look by hand. It prints one line per model and exits 1 if any failed:

    python3 scripts/gateway-probe.py --gateway https://gateway.example.com --once

Run it on the gateway's host to watch the models, and on another host against the public address
to learn that the gateway cannot be reached at all, which nothing on its own host can report.
`--failure-webhook` is for that second copy: it posts a message when every probe has failed for
`--webhook-after` rounds in a row, and again when one works.

Models come from `GET /v1/models` on every round, so a model added to the gateway is probed without
a change here; `--models` names them instead. A named model the listing leaves out (stopped, removed,
or not granted to the probe's key) is skipped as `not_listed`: no request, no success series, and
`gateway_probe_listed` 0, so stopping a model neither fills the gateway's error log nor pages. The listing does not say what a model is for, so the
kind is guessed from the id (`embed`, `bge`, `e5` are embeddings; `rerank` is rerank; `ocr` is OCR;
the rest are chat) and `--kind id=chat|embeddings|rerank|ocr` corrects a guess. A 429 is the probe's own key being
rate limited, not the model failing: it is reported as `rate_limited` and does not count as a
failure. Each request asks for at most 32 tokens. Standard library only.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
import struct
import sys
import threading
import time
import urllib.error
import urllib.request
import zlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

CHAT = "chat"
EMBEDDINGS = "embeddings"
RERANK = "rerank"
OCR = "ocr"
KINDS = (CHAT, EMBEDDINGS, RERANK, OCR)

PATHS = {
    CHAT: "/v1/chat/completions",
    EMBEDDINGS: "/v1/embeddings",
    RERANK: "/v1/rerank",
    OCR: "/v1/chat/completions",
}

# The shape that failed for five days unseen: a function tool with strict set and a closed schema.
STRICT_TOOL = {
    "type": "function",
    "function": {
        "name": "get_weather",
        "description": "Get the current weather for a city.",
        "strict": True,
        "parameters": {
            "type": "object",
            "properties": {"city": {"type": "string", "description": "City name"}},
            "required": ["city"],
            "additionalProperties": False,
        },
    },
}

def _png(width: int, height: int) -> bytes:
    """A white image with a black bar across the middle, built without an imaging library."""
    rows = b""
    for y in range(height):
        row = bytearray(b"\xff" * (width * 3))
        if height // 3 <= y < 2 * height // 3:
            row[(width // 4) * 3:(3 * width // 4) * 3] = b"\x00" * ((3 * width // 4 - width // 4) * 3)
        rows += b"\x00" + bytes(row)

    def chunk(kind: bytes, data: bytes) -> bytes:
        body = kind + data
        return struct.pack(">I", len(data)) + body + struct.pack(">I", zlib.crc32(body))

    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
            + chunk(b"IDAT", zlib.compress(rows, 9)) + chunk(b"IEND", b""))


# What an OCR model is sent: a 64 by 64 image, about 200 characters as a data URI. It holds no
# text, so the answer is not judged: an OCR model that returns an empty string has worked.
PROBE_IMAGE = "data:image/png;base64," + base64.b64encode(_png(64, 64)).decode("ascii")

OK = "ok"
RATE_LIMITED = "rate_limited"
HTTP_ERROR = "http_error"
BAD_BODY = "bad_body"
UNREACHABLE = "unreachable"
# A model named with --models that GET /v1/models does not list for the probe's key: stopped by an
# operator, removed, or not granted to the key. Nothing is sent, because the gateway would answer
# 404 or 403 and every such request is a line in its error log. Not a failure: an operator took
# it out of service, and the alert is for models that should answer.
NOT_LISTED = "not_listed"


def guess_kind(model_id: str) -> str:
    name = model_id.lower()
    if "rerank" in name:
        return RERANK
    if "ocr" in name:
        return OCR
    if any(mark in name for mark in ("embed", "bge", "e5-", "-e5", "gte-")):
        return EMBEDDINGS
    return CHAT


def build_request(model_id: str, kind: str) -> dict:
    if kind == EMBEDDINGS:
        return {"model": model_id, "input": "gateway probe"}
    if kind == RERANK:
        return {"model": model_id, "query": "gateway probe", "documents": ["probe", "gateway"]}
    if kind == OCR:
        # No tools: an OCR model is not asked to call one, and a server that does not know tools
        # answers 400 to a request that carries them.
        return {
            "model": model_id,
            "messages": [{"role": "user", "content": [
                {"type": "image_url", "image_url": {"url": PROBE_IMAGE}},
                {"type": "text", "text": "Read the text in this image."},
            ]}],
            "max_tokens": 32,
            "temperature": 0,
            "stream": False,
        }
    return {
        "model": model_id,
        "messages": [{"role": "user", "content": "What is the weather in Tehran? Use the tool."}],
        "tools": [STRICT_TOOL],
        "tool_choice": "auto",
        "max_tokens": 32,
        "temperature": 0,
        "stream": False,
    }


def body_is_valid(kind: str, body: object) -> bool:
    """Whether a 200 carried an answer of the right shape.

    A tool call and plain text both count, and so does reasoning alone: a reasoning model spends
    the probe's 32 tokens thinking and stops with `content` null, which is the backend working.
    """
    if not isinstance(body, dict):
        return False
    if kind == EMBEDDINGS:
        data = body.get("data")
        return isinstance(data, list) and bool(data) and isinstance(data[0], dict) and bool(data[0].get("embedding"))
    if kind == RERANK:
        results = body.get("results", body.get("data"))
        return isinstance(results, list) and bool(results)
    choices = body.get("choices")
    if not isinstance(choices, list) or not choices or not isinstance(choices[0], dict):
        return False
    message = choices[0].get("message")
    if not isinstance(message, dict):
        return False
    reasoning = message.get("reasoning") or message.get("reasoning_content")
    return message.get("content") is not None or bool(message.get("tool_calls")) or bool(reasoning)


def classify(kind: str, status: int | None, raw: bytes | None) -> str:
    if status is None:
        return UNREACHABLE
    if status == 429:
        return RATE_LIMITED
    if status != 200:
        return HTTP_ERROR
    try:
        body = json.loads(raw or b"")
    except ValueError:
        return BAD_BODY
    return OK if body_is_valid(kind, body) else BAD_BODY


class Gateway:
    def __init__(self, base_url: str, api_key: str, timeout: float):
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key
        self.timeout = timeout

    def call(self, method: str, path: str, payload: dict | None = None) -> tuple[int | None, bytes | None]:
        """The status and body, or (None, None) when the gateway could not be reached in time."""
        data = None if payload is None else json.dumps(payload).encode("utf-8")
        request = urllib.request.Request(self.base_url + path, data=data, method=method)
        request.add_header("Accept", "application/json")
        request.add_header("User-Agent", "33pol-gateway-probe")
        if data is not None:
            request.add_header("Content-Type", "application/json")
        if self.api_key:
            request.add_header("Authorization", "Bearer " + self.api_key)
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                return response.status, response.read()
        except urllib.error.HTTPError as error:
            return error.code, error.read()
        except (urllib.error.URLError, TimeoutError, OSError):
            return None, None

    def list_models(self) -> list[str] | None:
        status, raw = self.call("GET", "/v1/models")
        if status != 200:
            return None
        try:
            data = json.loads(raw or b"").get("data")
        except (ValueError, AttributeError):
            return None
        if not isinstance(data, list):
            return None
        return sorted({item["id"] for item in data if isinstance(item, dict) and isinstance(item.get("id"), str)})


class Result:
    def __init__(self, model: str, kind: str, outcome: str, status: int | None, seconds: float):
        self.model = model
        self.kind = kind
        self.outcome = outcome
        self.status = status
        self.seconds = seconds

    @property
    def failed(self) -> bool:
        return self.outcome not in (OK, RATE_LIMITED, NOT_LISTED)

    @property
    def probed(self) -> bool:
        return self.outcome != NOT_LISTED


def probe_model(gateway: Gateway, model_id: str, kind: str, clock=time.monotonic) -> Result:
    started = clock()
    status, raw = gateway.call("POST", PATHS[kind], build_request(model_id, kind))
    return Result(model_id, kind, classify(kind, status, raw), status, clock() - started)


class Round:
    """One pass over every model. `listed` is False when the model listing itself failed."""

    def __init__(self, listed: bool, results: list[Result], finished_at: float):
        self.listed = listed
        self.results = results
        self.finished_at = finished_at

    @property
    def gateway_unreachable(self) -> bool:
        """Nothing worked: the listing failed, or every model that was probed failed."""
        if not self.listed:
            return True
        probed = [result for result in self.results if result.probed]
        return bool(probed) and all(result.failed for result in probed)


def run_round(gateway: Gateway, models: list[str] | None, kinds: dict[str, str], now=time.time) -> Round:
    """Probe every listed model, or the named ones.

    Named models are checked against the listing too: one the gateway does not list is skipped as
    `not_listed` instead of being sent a request the gateway refuses. When the listing itself
    fails, every named model is probed, since there is nothing to tell them apart by.
    """
    listing = gateway.list_models()
    listed = True
    if models is None:
        if listing is None:
            listed = False
        ids = listing or []
        serving = set(ids)
    else:
        ids = models
        serving = set(listing) if listing is not None else set(models)
    results = []
    for model in ids:
        kind = kinds.get(model) or guess_kind(model)
        if model not in serving:
            results.append(Result(model, kind, NOT_LISTED, None, 0.0))
            continue
        results.append(probe_model(gateway, model, kind))
    return Round(listed, results, now())


def escape_label(value: str) -> str:
    return value.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n")


def render_metrics(last: Round | None, origin: str) -> str:
    """The last round in Prometheus text format. Empty of model series until a round has run."""
    lines = [
        "# HELP gateway_probe_success 1 when the last probe request for the model was answered correctly.",
        "# TYPE gateway_probe_success gauge",
    ]
    origin_label = escape_label(origin)
    every = last.results if last else []
    # A model that was not listed was not asked, so it has no success, status or duration: a 0 there
    # would page for a model an operator stopped on purpose. gateway_probe_listed says it was skipped.
    results = [result for result in every if result.probed]

    def labels(result: Result) -> str:
        return f'model="{escape_label(result.model)}",kind="{result.kind}",origin="{origin_label}"'

    for result in results:
        lines.append(f"gateway_probe_success{{{labels(result)}}} {0 if result.failed else 1}")
    lines += [
        "# HELP gateway_probe_rate_limited 1 when the last probe request was refused with 429.",
        "# TYPE gateway_probe_rate_limited gauge",
    ]
    for result in results:
        lines.append(f"gateway_probe_rate_limited{{{labels(result)}}} {1 if result.outcome == RATE_LIMITED else 0}")
    lines += [
        "# HELP gateway_probe_http_status Status of the last probe request; 0 when there was no answer.",
        "# TYPE gateway_probe_http_status gauge",
    ]
    for result in results:
        lines.append(f"gateway_probe_http_status{{{labels(result)}}} {result.status or 0}")
    lines += [
        "# HELP gateway_probe_duration_seconds Time the last probe request took.",
        "# TYPE gateway_probe_duration_seconds gauge",
    ]
    for result in results:
        lines.append(f"gateway_probe_duration_seconds{{{labels(result)}}} {result.seconds:.3f}")
    lines += [
        "# HELP gateway_probe_listed 1 when GET /v1/models listed the model; 0 when it was skipped as not served.",
        "# TYPE gateway_probe_listed gauge",
    ]
    for result in every:
        lines.append(f"gateway_probe_listed{{{labels(result)}}} {0 if result.outcome == NOT_LISTED else 1}")
    lines += [
        "# HELP gateway_probe_models_listed 1 when the last round could read the model listing.",
        "# TYPE gateway_probe_models_listed gauge",
        f'gateway_probe_models_listed{{origin="{origin_label}"}} {1 if last and last.listed else 0}',
        "# HELP gateway_probe_last_round_timestamp_seconds When the last round finished; 0 before the first.",
        "# TYPE gateway_probe_last_round_timestamp_seconds gauge",
        f'gateway_probe_last_round_timestamp_seconds{{origin="{origin_label}"}} {last.finished_at if last else 0:.0f}',
    ]
    return "\n".join(lines) + "\n"


class Notifier:
    """Posts once when the gateway has been unreachable for `after` rounds, and once when it is back."""

    def __init__(self, url: str, after: int, origin: str, post=None):
        self.url = url
        self.after = max(1, after)
        self.origin = origin
        self.failed_rounds = 0
        self.notified = False
        self._post = post or self._send

    def observe(self, last: Round, gateway_url: str) -> None:
        if last.gateway_unreachable:
            self.failed_rounds += 1
            if self.failed_rounds >= self.after and not self.notified:
                self.notified = True
                self._post(f"33pol gateway {gateway_url} failed every probe from {self.origin} "
                           f"for {self.failed_rounds} rounds in a row.")
            return
        if self.notified:
            self._post(f"33pol gateway {gateway_url} answers probes from {self.origin} again.")
        self.failed_rounds = 0
        self.notified = False

    def _send(self, text: str) -> None:
        if not self.url:
            return
        request = urllib.request.Request(
            self.url, data=json.dumps({"text": text}).encode("utf-8"), method="POST",
            headers={"Content-Type": "application/json"})
        try:
            urllib.request.urlopen(request, timeout=10).close()
        except (urllib.error.URLError, TimeoutError, OSError) as error:
            print(f"probe: could not post to the failure webhook: {error}", file=sys.stderr)


def parse_kinds(pairs: list[str]) -> dict[str, str]:
    kinds = {}
    for pair in pairs:
        model, _, kind = pair.rpartition("=")
        if not model or kind not in KINDS:
            raise ValueError(f"--kind takes id=chat|embeddings|rerank|ocr, not {pair!r}")
        kinds[model] = kind
    return kinds


def print_round(last: Round) -> None:
    if not last.listed:
        print("probe: GET /v1/models failed; no model was probed")
    for result in last.results:
        print(f"probe: model={result.model} kind={result.kind} outcome={result.outcome} "
              f"status={result.status or 0} seconds={result.seconds:.2f}")


def serve(listen: str, state: dict, origin: str) -> ThreadingHTTPServer:
    host, _, port = listen.rpartition(":")

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):  # noqa: N802 - the name http.server calls
            if self.path.split("?")[0] not in ("/metrics", "/"):
                self.send_error(404)
                return
            payload = render_metrics(state.get("last"), origin).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, *_):
            pass

    server = ThreadingHTTPServer((host or "0.0.0.0", int(port)), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def main(argv: list[str] | None = None) -> int:
    env = os.environ
    parser = argparse.ArgumentParser(description="Probe every model through the gateway.")
    parser.add_argument("--gateway", default=env.get("PROBE_GATEWAY_URL", "http://localhost:8080"))
    parser.add_argument("--interval", type=float, default=float(env.get("PROBE_INTERVAL_SECONDS", "60")))
    parser.add_argument("--timeout", type=float, default=float(env.get("PROBE_TIMEOUT_SECONDS", "60")))
    parser.add_argument("--listen", default=env.get("PROBE_LISTEN", "0.0.0.0:9115"))
    parser.add_argument("--origin", default=env.get("PROBE_ORIGIN", "local"),
                        help="where this copy runs; a label on every series")
    parser.add_argument("--models", default=env.get("PROBE_MODELS", ""),
                        help="comma-separated ids; default is whatever GET /v1/models lists")
    parser.add_argument("--kind", action="append", default=[], metavar="ID=KIND")
    parser.add_argument("--failure-webhook", default=env.get("PROBE_FAILURE_WEBHOOK", ""))
    parser.add_argument("--webhook-after", type=int, default=int(env.get("PROBE_WEBHOOK_AFTER", "3")))
    parser.add_argument("--once", action="store_true")
    args = parser.parse_args(argv)

    api_key = env.get("PROBE_API_KEY", "")
    if not api_key:
        print("probe: PROBE_API_KEY is not set; requests are sent without a key", file=sys.stderr)

    try:
        kinds = parse_kinds(args.kind + [p for p in env.get("PROBE_MODEL_KINDS", "").split(",") if p.strip()])
    except ValueError as error:
        parser.error(str(error))
    models = [m.strip() for m in args.models.split(",") if m.strip()] or None
    gateway = Gateway(args.gateway, api_key, args.timeout)

    if args.once:
        last = run_round(gateway, models, kinds)
        print_round(last)
        return 1 if (not last.listed or any(result.failed for result in last.results)) else 0

    state: dict = {}
    serve(args.listen, state, args.origin)
    notifier = Notifier(args.failure_webhook, args.webhook_after, args.origin)
    print(f"probe: {args.gateway} every {args.interval:.0f}s, metrics on {args.listen}", flush=True)
    skipped: set[str] = set()
    while True:
        started = time.monotonic()
        last = run_round(gateway, models, kinds)
        state["last"] = last
        # Said once when a named model drops out of the listing and once when it is back, not
        # every round.
        now_skipped = {result.model for result in last.results if not result.probed}
        for model in sorted(now_skipped - skipped):
            print(f"probe: model={model} is not listed by GET /v1/models; skipped until it is", flush=True)
        for model in sorted(skipped - now_skipped):
            print(f"probe: model={model} is listed again; probing it", flush=True)
        skipped = now_skipped
        for result in last.results:
            if result.failed:
                print(f"probe: model={result.model} kind={result.kind} outcome={result.outcome} "
                      f"status={result.status or 0}", flush=True)
        if not last.listed:
            print("probe: GET /v1/models failed", flush=True)
        notifier.observe(last, args.gateway)
        time.sleep(max(1.0, args.interval - (time.monotonic() - started)))


if __name__ == "__main__":
    sys.exit(main())
