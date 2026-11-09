#!/usr/bin/env python3
"""Send one request down every OpenRouter path easy-agent-api uses, through the gateway, with a throwaway key.

Several of Easy's OpenRouter paths only carry traffic when something else fails: the reranker
fallback, the guardrail judge's Decisions fallback, the chat failover chain. Live traffic can go
weeks without exercising them, so this script calls each one on purpose, shaped the way Easy
sends it (the same route under `/openrouter`, model id, `provider` preferences and body fields).

With `--apply` it:

1. creates an Inference key in tenant `easy`, labelled `easy-openrouter-smoke`, expiring in
   30 minutes so it cannot outlive a crashed run;
2. opens provider `openrouter` on that key and puts the probed models on its list;
3. sends one small request per path and prints status, latency, the cost the answer reported,
   and whether the answer has the shape Easy reads;
4. revokes the key whatever happened before, then deletes it, or archives it when it has usage
   (the gateway keeps a used key's billing history, so it cannot be deleted).

The key's secret is used only in memory and never printed. A run costs well under one cent of
OpenRouter credit and counts against tenant `easy`'s monthly cap. Without `--apply` it only
prints the requests it would send:

    export POL33_ADMIN_KEY=sk-33pol-...
    python3 scripts/easy-openrouter-smoke.py --gateway https://gpu1-llm.emofid.com
    python3 scripts/easy-openrouter-smoke.py --gateway https://gpu1-llm.emofid.com --apply

Exit status is 0 when every probe answered 200 with the expected shape, 1 otherwise. The admin key
needs to be an Operator key, or an Admin key of tenant `easy`. Standard library only.
"""

from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import sys
import time
import urllib.error
import urllib.request

PROVIDER = "openrouter"
TENANT = "easy"
LABEL = "easy-openrouter-smoke"
KEY_LIFETIME = dt.timedelta(minutes=30)

DOCUMENTS = ["The TEDPIX index closed higher today.", "Rain is expected in Tehran tomorrow."]

# One entry per path, in the shape Easy sends it. Easy moves `model:provider` suffixes into
# `provider.order` before the request leaves (app/llm/openrouter_routing.py), so ids here are bare.
PROBES = [
    {
        "name": "chat failover chain (qwen3.8-27b, alibaba > novita > phala)",
        "kind": "chat",
        "path": "/v1/chat/completions",
        "body": {
            "model": "qwen/qwen3.8-27b",
            "models": ["qwen/qwen3.8-27b", "qwen/qwen3.8-27b"],
            "provider": {"order": ["alibaba", "novita", "phala"], "allow_fallbacks": True},
            "messages": [{"role": "user", "content": "Say ok."}],
            "max_tokens": 8,
        },
    },
    {
        "name": "vision failover (qwen3.5-397b, text only)",
        "kind": "chat",
        "path": "/v1/chat/completions",
        "body": {
            "model": "qwen/qwen3.5-397b-a17b",
            "provider": {"order": ["alibaba"], "allow_fallbacks": True},
            "messages": [{"role": "user", "content": "Say ok."}],
            "max_tokens": 8,
        },
    },
    {
        "name": "selectable chat model (gemini-3.8-flash)",
        "kind": "chat",
        "path": "/v1/chat/completions",
        "body": {"model": "google/gemini-3.8-flash", "messages": [{"role": "user", "content": "Say ok."}], "max_tokens": 8},
    },
    {
        "name": "selectable chat model (gpt-6.1-terra-pro)",
        "kind": "chat",
        "path": "/v1/chat/completions",
        "body": {"model": "openai/gpt-6.1-terra-pro", "messages": [{"role": "user", "content": "Say ok."}], "max_tokens": 16},
    },
    {
        "name": "external embedding space (qwen3-embedding-8b, nebius)",
        "kind": "embeddings",
        "path": "/v1/embeddings",
        "body": {"model": "qwen/qwen3-embedding-8b", "input": ["smoke test"], "provider": {"order": ["nebius"]}},
    },
    {
        "name": "rerank fallback (qwen3-reranker-8b, fireworks only)",
        "kind": "rerank",
        "path": "/v1/rerank",
        "body": {
            "model": "qwen/qwen3-reranker-8b",
            "query": "stock market index",
            "documents": DOCUMENTS,
            "provider": {"order": ["fireworks"], "allow_fallbacks": False},
        },
    },
    {
        "name": "standby reranker (cohere/rerank-4-pro)",
        "kind": "rerank",
        "path": "/v1/rerank",
        "body": {
            "model": "cohere/rerank-4-pro",
            "query": "stock market index",
            "documents": DOCUMENTS,
            "provider": {"order": ["cohere"]},
        },
    },
    {
        "name": "guardrail judge fallback (cloudflare/clef, Decisions API)",
        "kind": "decisions",
        # Easy derives this from its /openrouter/v1 base by replacing /v1 (OpenRouter's own layout).
        "path": "/alpha/decisions",
        "body": {
            "model": "cloudflare/clef",
            "state": {"sentence": "Your buy order was placed.", "speaker": "assistant"},
            "questions": {
                "verdict": {
                    "type": "choice",
                    "instructions": "Does the sentence claim an action the customer completed?",
                    "criteria": {
                        "customer_claim": "It states the customer's own order or payment went through.",
                        "not_a_customer_claim": "It does not.",
                    },
                }
            },
            "provider": {"data_collection": "deny", "zdr": True},
        },
    },
]


# ---------------------------------------------------------------------------------------------
# Pure helpers: no I/O, tested in tests/scripts/test_easy_openrouter_smoke.py.
# ---------------------------------------------------------------------------------------------

def probed_models(probes: list[dict] = PROBES) -> list[str]:
    """Every model id a probe names, the fallback chain included, without repeats, in order."""
    seen: list[str] = []
    for probe in probes:
        for model in [probe["body"]["model"], *probe["body"].get("models", [])]:
            if model not in seen:
                seen.append(model)
    return seen


def expiry(now: dt.datetime) -> str:
    return (now + KEY_LIFETIME).astimezone(dt.timezone.utc).isoformat().replace("+00:00", "Z")


def shape_problem(kind: str, answer: object) -> str | None:
    """None when *answer* has what Easy reads from that kind of call, else what is missing."""
    if not isinstance(answer, dict):
        return "the answer is not a JSON object"
    if kind == "chat":
        choices = answer.get("choices")
        return None if isinstance(choices, list) and choices else "no choices"
    if kind == "embeddings":
        data = answer.get("data")
        if isinstance(data, list) and data and isinstance(data[0].get("embedding"), list) and data[0]["embedding"]:
            return None
        return "no embedding vector"
    if kind == "rerank":
        results = answer.get("results")
        return None if isinstance(results, list) and results else "no results"
    if kind == "decisions":
        verdict = (answer.get("answers") or {}).get("verdict")
        choice = verdict.get("choice") if isinstance(verdict, dict) else None
        return None if choice in ("customer_claim", "not_a_customer_claim") else "no verdict choice"
    return f"unknown kind {kind}"


def cost_of(answer: object) -> object:
    usage = answer.get("usage") if isinstance(answer, dict) else None
    return usage.get("cost") if isinstance(usage, dict) else None


def error_text(answer: object) -> str:
    if isinstance(answer, dict):
        error = answer.get("error", answer)
        if isinstance(error, dict):
            return str(error.get("message") or error.get("code") or error)[:200]
        return str(error)[:200]
    return str(answer)[:200]


# ---------------------------------------------------------------------------------------------
# I/O.
# ---------------------------------------------------------------------------------------------

class Gateway:
    def __init__(self, base: str, key: str, tenant: str | None, timeout: float = 90.0) -> None:
        self._base = base.rstrip("/")
        self._key = key
        self._tenant = tenant
        self._timeout = timeout

    def call(self, method: str, path: str, body: dict | None = None) -> tuple[int, object]:
        data = None if body is None else json.dumps(body).encode()
        request = urllib.request.Request(self._base + path, data=data, method=method)
        request.add_header("Authorization", "Bearer " + self._key)
        if self._tenant and path.startswith("/admin/api/"):
            request.add_header("X-33pol-Tenant", self._tenant)
        if data is not None:
            request.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(request, timeout=self._timeout) as response:
                return response.status, parse(response.read())
        except urllib.error.HTTPError as error:
            return error.code, parse(error.read())
        except (urllib.error.URLError, TimeoutError) as error:
            return 0, {"error": {"message": repr(error)}}


def parse(raw: bytes) -> object:
    if not raw:
        return None
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return {"message": raw.decode(errors="replace")[:500]}


def find_tenant(tenants: object, wanted: str) -> str | None:
    """The id of the tenant whose id or slug is *wanted*: X-33pol-Tenant takes the id only."""
    rows = tenants.get("tenants", []) if isinstance(tenants, dict) else tenants
    for row in rows if isinstance(rows, list) else []:
        if isinstance(row, dict) and wanted.lower() in (str(row.get("id", "")).lower(), str(row.get("slug", "")).lower()):
            return str(row["id"])
    return None


def tenant_id(admin: Gateway, wanted: str) -> str:
    status, answer = admin.call("GET", "/admin/api/tenants")
    found = find_tenant(answer, wanted) if status == 200 else None
    if not found:
        raise SystemExit(f"tenant {wanted!r} not found (GET /admin/api/tenants answered {status})")
    return found


def create_key(admin: Gateway) -> tuple[str, str, str]:
    body = {
        "role": "Inference",
        "label": LABEL,
        "description": "Temporary key for scripts/easy-openrouter-smoke.py; deleted at the end of the run.",
        "costCenter": "easy-smoke",
        "expiresAt": expiry(dt.datetime.now(dt.timezone.utc)),
    }
    status, answer = admin.call("POST", "/admin/api/keys", body)
    if status != 201 or not isinstance(answer, dict):
        raise SystemExit(f"creating the key answered {status}: {error_text(answer)}")
    return answer["id"], answer["secret"], answer["keyPrefix"]


def open_key(admin: Gateway, key_id: str) -> None:
    steps = [
        ("PUT", f"/admin/api/keys/{key_id}/provider-access/{PROVIDER}", {"open": True}),
        ("PUT", f"/admin/api/keys/{key_id}/model-grants", {"modelIds": probed_models(), "patterns": []}),
    ]
    for method, path, body in steps:
        status, answer = admin.call(method, path, body)
        if status >= 300:
            raise SystemExit(f"{method} {path} answered {status}: {error_text(answer)}")


def remove_key(admin: Gateway, key_id: str, key_prefix: str) -> tuple[str, list[str]]:
    """Revoke the key, then delete it, or archive it once it has usage.

    The gateway refuses to delete a key with billing records (the cost history must stay), and
    every successful probe leaves one, so a used key is archived instead: revoked, hidden from the
    key list, its usage kept. Returns what happened and the steps that failed.
    """
    base = f"/admin/api/keys/{key_id}"
    status, answer = admin.call("POST", f"{base}/revoke", {})
    if status >= 300:
        return "left active", [f"POST {base}/revoke -> {status}: {error_text(answer)}"]
    status, answer = admin.call("DELETE", base, {"confirmKeyPrefix": key_prefix})
    if status < 300:
        return "revoked and deleted", []
    status, answer2 = admin.call("POST", f"{base}/archive", {})
    if status < 300:
        return "revoked and archived (it has usage, so it cannot be deleted)", []
    return "revoked", [f"DELETE {base} -> {error_text(answer)}", f"POST {base}/archive -> {status}: {error_text(answer2)}"]


def run_probes(caller: Gateway) -> list[dict]:
    results = []
    for probe in PROBES:
        started = time.monotonic()
        status, answer = caller.call("POST", f"/{PROVIDER}{probe['path']}", probe["body"])
        elapsed = time.monotonic() - started
        problem = shape_problem(probe["kind"], answer) if status == 200 else error_text(answer)
        results.append({
            "name": probe["name"],
            "status": status,
            "seconds": round(elapsed, 2),
            "cost": cost_of(answer),
            "ok": status == 200 and problem is None,
            "problem": problem,
        })
    return results


def report(results: list[dict]) -> None:
    for row in results:
        mark = "OK  " if row["ok"] else "FAIL"
        cost = "-" if row["cost"] is None else f"${row['cost']:.6f}"
        line = f"{mark} {row['status']:>3} {row['seconds']:>6.2f}s {cost:>11}  {row['name']}"
        if not row["ok"]:
            line += f"\n       {row['problem']}"
        print(line)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--gateway", required=True, help="base URL, e.g. https://gpu1-llm.emofid.com")
    parser.add_argument("--tenant", default=TENANT, help="tenant slug or id the admin requests act on (default easy)")
    parser.add_argument("--apply", action="store_true", help="create the key, send the probes, delete the key")
    args = parser.parse_args(argv)

    if not args.apply:
        print(f"Models the temporary key would get: {', '.join(probed_models())}\n")
        for probe in PROBES:
            print(f"POST /{PROVIDER}{probe['path']}  ({probe['name']})\n  {json.dumps(probe['body'])}")
        print("\nPlan only; nothing was sent. Run again with --apply.")
        return 0

    admin_key = os.environ.get("POL33_ADMIN_KEY")
    if not admin_key:
        print("Set POL33_ADMIN_KEY to an Operator key, or an Admin key of tenant easy.", file=sys.stderr)
        return 2

    tenant = tenant_id(Gateway(args.gateway, admin_key, None), args.tenant)
    admin = Gateway(args.gateway, admin_key, tenant)

    key_id, secret, key_prefix = create_key(admin)
    print(f"created key {key_id} ({LABEL}), expires in {int(KEY_LIFETIME.total_seconds() // 60)} min")
    results: list[dict] = []
    try:
        open_key(admin, key_id)
        results = run_probes(Gateway(args.gateway, secret, tenant=None))
    finally:
        outcome, failed = remove_key(admin, key_id, key_prefix)
        print(f"key {key_id}: {outcome}")
        if failed:
            print("Cleanup steps that failed (the key still expires on its own):\n  " + "\n  ".join(failed), file=sys.stderr)

    print()
    report(results)
    return 0 if results and all(row["ok"] for row in results) else 1


if __name__ == "__main__":
    sys.exit(main())
