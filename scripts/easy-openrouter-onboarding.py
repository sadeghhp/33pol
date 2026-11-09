#!/usr/bin/env python3
"""Open OpenRouter on easy-agent-api's keys, so Easy can send all its OpenRouter traffic through 33pol.

Three steps, in this order, because each is refused until the one before it is done:

1. Register the OpenRouter models Easy calls that the gateway does not have yet, under the ids
   Easy sends, with upstream https://openrouter.ai/api, the same OpenRouter credential the
   existing `google/gemini-3.8-flash` record uses, and the price from OpenRouter's catalogue.
2. Open provider `openrouter` on every active key of tenant `easy`, with no cap of the key's own:
   the tenant's monthly cap stays the only limit.
3. Add the OpenRouter models to each key's model list. A PUT replaces the whole list and a list
   naming an unregistered model is refused, so each key's list is read first and sent back with
   the models added, after step 1.

It plans by default and changes nothing. It prints every request it would send:

    export POL33_ADMIN_KEY=sk-33pol-...
    python3 scripts/easy-openrouter-onboarding.py --gateway https://gpu1-llm.emofid.com

Read the plan, then send exactly those requests:

    python3 scripts/easy-openrouter-onboarding.py --gateway https://gpu1-llm.emofid.com --apply

`--verify-key` (an easy-stage key) then makes one `max_tokens: 8` call per chat model, streamed and
not, and prints the `usage` each answer carried (`cost`, `cached_tokens`). It spends a few cents
of OpenRouter credit, so it runs only when asked.

The admin key needs to be an Operator key, or an Admin key of tenant `easy`. Standard library only.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.parse
import urllib.request

PROVIDER = "openrouter"
UPSTREAM = "https://openrouter.ai/api"
REFERENCE_MODEL = "google/gemini-3.8-flash"
TENANT = "easy"

# Ids exactly as Easy sends them, with the type the gateway's health check is shaped by.
NEW_MODELS = [
    {"id": "qwen/qwen3.8-27b", "modelType": "text-generation", "role": "chat failover and fast model"},
    {"id": "qwen/qwen3.5-397b-a17b", "modelType": "text-generation", "role": "vision failover"},
    {"id": "cohere/rerank-4-pro", "modelType": "rerank", "role": "standby reranker", "perRequest": True},
    {"id": "qwen/qwen3-reranker-8b", "modelType": "rerank", "role": "per-call rerank fallback", "perRequest": True},
    {"id": "qwen/qwen3-embedding-8b", "modelType": "embedding", "role": "external embedding space, 4096 dims"},
    {"id": "cloudflare/clef", "modelType": "text-generation", "role": "judge fallback (Decisions API)"},
]
ALREADY_REGISTERED = ["google/gemini-3.8-flash", "openai/gpt-6.1-terra-pro"]
ALL_MODELS = [m["id"] for m in NEW_MODELS] + ALREADY_REGISTERED

# The keys Easy runs on. A key of the tenant that is not named here is listed and left alone.
EASY_KEYS = [
    "easy-prod-main", "easy-prod-background", "easy-prod-fast-action", "easy-prod-vision",
    "easy-prod-report", "easy-prod-embedder", "easy-stage", "easy-bench", "easy-ci-bench",
]
CHAT_MODELS = ["qwen/qwen3.8-27b", "qwen/qwen3.5-397b-a17b", "google/gemini-3.8-flash", "openai/gpt-6.1-terra-pro"]

# About what Easy spends at OpenRouter today (Gemini + GPT-6.1, estimated from tokens).
CURRENT_MONTHLY_USD = 130


# ---------------------------------------------------------------------------------------------
# Planning. Pure: no I/O, so it can be tested without a gateway.
# ---------------------------------------------------------------------------------------------

def find_reference(models: list[dict]) -> dict:
    """The admin listing's record of the reference model: its URL and upstream credential."""
    for row in models:
        model = row.get("model", row)
        if str(model.get("id", "")).lower() == REFERENCE_MODEL:
            return model
    raise ValueError(f"{REFERENCE_MODEL} is not registered; there is no OpenRouter credential to copy")


def registered_ids(models: list[dict]) -> set[str]:
    return {str(row.get("model", row).get("id", "")).lower() for row in models}


def model_request(spec: dict, reference: dict, catalog_item: dict | None) -> tuple[dict, list[str]]:
    """The POST /admin/api/models body for one new model, and warnings an operator should read."""
    warnings = []
    auth = reference.get("upstreamAuth")
    if not auth:
        warnings.append(f"{REFERENCE_MODEL} has no upstreamAuth; {spec['id']} would be sent with no key")
    model = {
        "id": spec["id"],
        "url": reference.get("url") or UPSTREAM,
        "provider": PROVIDER,
        "modelType": spec["modelType"],
        "maxContextLength": int((catalog_item or {}).get("contextLength") or 0),
    }
    if auth:
        model["upstreamAuth"] = {k: v for k, v in auth.items() if v}
    body = {"model": model}

    pricing = None
    if catalog_item:
        inp = catalog_item.get("inputPricePerMillionTokens")
        out = catalog_item.get("outputPricePerMillionTokens")
        per = catalog_item.get("pricePerRequest")
        if inp is not None or out is not None or per is not None:
            pricing = {
                "inputPricePerMillionTokens": inp or 0,
                "outputPricePerMillionTokens": out or 0,
            }
            if catalog_item.get("cachedInputPricePerMillionTokens") is not None:
                pricing["cachedInputPricePerMillionTokens"] = catalog_item["cachedInputPricePerMillionTokens"]
            if per is not None:
                pricing["pricePerRequest"] = per
    else:
        warnings.append(f"{spec['id']} is not in OpenRouter's catalogue: registered unpriced, set its price by hand")

    if spec.get("perRequest") and not (pricing or {}).get("pricePerRequest"):
        warnings.append(f"{spec['id']} is a reranker priced per request, and the catalogue gives no per-request price: set it by hand")
    if pricing:
        body["pricing"] = pricing
    return body, warnings


def plan_keys(keys: list[dict], access: dict[str, dict], grants: dict[str, dict]) -> tuple[list[dict], list[str]]:
    """One row per key of the tenant: what is sent for it, or why nothing is.

    `access` and `grants` are each key's GET answers, by key id.
    """
    rows, notes = [], []
    by_label = {}
    for key in keys:
        label = key.get("label") or key.get("keyPrefix") or key.get("id")
        by_label[str(label).lower()] = key

    for name in EASY_KEYS:
        if name not in by_label:
            notes.append(f"key {name} was not found in tenant {TENANT}")
    for label, key in sorted(by_label.items()):
        key_id = key["id"]
        row = {"id": key_id, "label": label, "requests": []}
        if label not in EASY_KEYS:
            row["action"] = "skip: not one of Easy's keys"
        elif key.get("revokedAt") or key.get("archivedAt"):
            row["action"] = "skip: revoked or archived"
        else:
            row["action"] = "update"
            if not is_open(access.get(key_id)):
                row["requests"].append(("PUT", f"/admin/api/keys/{key_id}/provider-access/{PROVIDER}", {"open": True}))
            current = grants.get(key_id) or {}
            model_ids = list(current.get("modelIds") or [])
            missing = [m for m in ALL_MODELS if m.lower() not in {x.lower() for x in model_ids}]
            denied = {d.lower() for d in current.get("deniedModelIds") or []}
            if denied & {m.lower() for m in ALL_MODELS}:
                notes.append(f"key {label} denies some of the models outright; the denial is kept")
            if missing:
                row["requests"].append(("PUT", f"/admin/api/keys/{key_id}/model-grants", {
                    "modelIds": model_ids + missing,
                    "patterns": list(current.get("patterns") or []),
                    "deniedModelIds": list(current.get("deniedModelIds") or []),
                }))
            if not row["requests"]:
                row["action"] = "keep: already done"
        rows.append(row)
    return rows, notes


def is_open(answer: dict | None) -> bool:
    """Whether a key's GET provider-access answer says OpenRouter is open for it."""
    for provider in (answer or {}).get("providers") or []:
        if str(provider.get("provider", "")).lower() == PROVIDER:
            return bool(provider.get("open"))
    return False


def tenant_list_request(tenant_grants: dict | None) -> tuple | None:
    """A PUT of the tenant's own model list, when it has one that leaves the models out."""
    if not tenant_grants or tenant_grants.get("usesDefaultAccess", False):
        return None
    current = list(tenant_grants.get("modelIds") or [])
    missing = [m for m in ALL_MODELS if m.lower() not in {x.lower() for x in current}]
    if not missing:
        return None
    return ("PUT", "/admin/api/tenant/model-grants", {"modelIds": current + missing})


# ---------------------------------------------------------------------------------------------
# I/O
# ---------------------------------------------------------------------------------------------

class Gateway:
    def __init__(self, base: str, key: str, tenant: str | None, timeout: float = 60.0) -> None:
        self._base = base.rstrip("/")
        self._key = key
        self._tenant = tenant
        self._timeout = timeout

    def call(self, method: str, path: str, body: dict | None = None) -> tuple[int, object]:
        data = None if body is None else json.dumps(body).encode()
        request = urllib.request.Request(self._base + path, data=data, method=method)
        request.add_header("Authorization", "Bearer " + self._key)
        if self._tenant and path.startswith("/admin/api/"):
            # Honoured for an Operator key only: the tenant this admin request acts on.
            request.add_header("X-33pol-Tenant", self._tenant)
        if data is not None:
            request.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(request, timeout=self._timeout) as response:
                raw = response.read()
                return response.status, parse(raw, response.headers.get("Content-Type", ""))
        except urllib.error.HTTPError as error:
            return error.code, parse(error.read(), error.headers.get("Content-Type", ""))

    def get(self, path: str) -> object:
        status, body = self.call("GET", path)
        if status != 200:
            raise SystemExit(f"GET {path} answered {status}: {body}")
        return body


def parse(raw: bytes, content_type: str) -> object:
    if not raw:
        return None
    if "event-stream" in content_type:
        return raw.decode(errors="replace")
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        return {"message": raw.decode(errors="replace")[:500]}


def as_list(answer: object, *fields: str) -> list:
    if isinstance(answer, list):
        return answer
    for field in fields:
        if isinstance(answer, dict) and isinstance(answer.get(field), list):
            return answer[field]
    raise SystemExit(f"an answer had a shape this script does not know: {str(answer)[:200]}")


def catalog_item(gateway: Gateway, model_id: str) -> dict | None:
    query = urllib.parse.quote(model_id)
    answer = gateway.get(f"/admin/api/providers/{PROVIDER}/catalog?q={query}")
    for item in as_list(answer, "models"):
        if str(item.get("id", "")).lower() == model_id.lower():
            return item
    return None


def build_plan(gateway: Gateway) -> tuple[list[tuple], list[str]]:
    requests, notes = [], []
    models = as_list(gateway.get("/admin/api/models"), "models", "items")
    reference = find_reference(models)
    have = registered_ids(models)

    for name in ALREADY_REGISTERED:
        if name not in have:
            notes.append(f"{name} was expected to be registered and is not; add it before Easy switches")
    for spec in NEW_MODELS:
        if spec["id"].lower() in have:
            notes.append(f"{spec['id']} is already registered: left as it is")
            continue
        body, warnings = model_request(spec, reference, catalog_item(gateway, spec["id"]))
        requests.append(("POST", "/admin/api/models", body))
        notes.extend(warnings)

    tenant_put = tenant_list_request(gateway.get("/admin/api/tenant/model-grants"))
    if tenant_put:
        requests.append(tenant_put)

    keys = as_list(gateway.get("/admin/api/keys"), "keys", "items", "data")
    access, grants = {}, {}
    for key in keys:
        if str(key.get("label", "")).lower() in EASY_KEYS and not (key.get("revokedAt") or key.get("archivedAt")):
            access[key["id"]] = gateway.get(f"/admin/api/keys/{key['id']}/provider-access")
            grants[key["id"]] = gateway.get(f"/admin/api/keys/{key['id']}/model-grants")
    rows, key_notes = plan_keys(keys, access, grants)
    notes.extend(key_notes)

    print(f"{'key':<26} action")
    for row in rows:
        print(f"{row['label']:<26} {row['action']}")
        requests.extend(row["requests"])

    tenant_access = gateway.get("/admin/api/tenant/provider-access")
    for provider in (tenant_access or {}).get("providers") or []:
        if str(provider.get("provider", "")).lower() == PROVIDER:
            cap = provider.get("monthlyCapUsd")
            if not provider.get("open"):
                notes.append(f"tenant {TENANT} is not opened for OpenRouter; an operator opens it first")
            if cap is not None:
                notes.append(
                    f"tenant cap is {cap} USD/month; Easy already spends about {CURRENT_MONTHLY_USD} USD/month at "
                    "OpenRouter on Gemini + GPT-6.1 alone, so the new failover traffic can reach it")
    return requests, notes


def verify(gateway_url: str, key: str) -> None:
    caller = Gateway(gateway_url, key, tenant=None)
    for model in CHAT_MODELS:
        for stream in (False, True):
            body = {"model": model, "max_tokens": 8, "stream": stream,
                    "messages": [{"role": "user", "content": "Say ok."}]}
            if stream:
                body["stream_options"] = {"include_usage": True}
            status, answer = caller.call("POST", f"/{PROVIDER}/v1/chat/completions", body)
            print(f"{model} stream={stream}: {status} usage={usage_of(answer)}")
    status, answer = caller.call("GET", f"/{PROVIDER}/v1/key")
    print(f"GET /{PROVIDER}/v1/key: {status} {json.dumps(answer)}")


def usage_of(answer: object) -> object:
    if isinstance(answer, dict):
        return answer.get("usage") or answer.get("error")
    if isinstance(answer, str):
        usage = None
        for line in answer.splitlines():
            if line.startswith("data:") and '"usage"' in line:
                try:
                    usage = json.loads(line[5:]).get("usage") or usage
                except json.JSONDecodeError:
                    pass
        return usage
    return answer


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--gateway", required=True, help="base URL, e.g. https://gpu1-llm.emofid.com")
    parser.add_argument("--tenant", default=TENANT, help="tenant slug or id the admin requests act on (default easy)")
    parser.add_argument("--apply", action="store_true", help="send the planned requests")
    parser.add_argument("--verify-key", help="an easy-stage key: make one small call per chat model after apply")
    args = parser.parse_args(argv)

    admin_key = os.environ.get("POL33_ADMIN_KEY")
    if not admin_key:
        print("Set POL33_ADMIN_KEY to an Operator key, or an Admin key of tenant easy.", file=sys.stderr)
        return 2

    gateway = Gateway(args.gateway, admin_key, args.tenant)
    requests, notes = build_plan(gateway)

    print()
    for method, path, body in requests:
        print(f"{method} {path}\n  {json.dumps(body)}")
    if not requests:
        print("Nothing to send: everything is in place.")
    for note in notes:
        print(f"NOTE: {note}")

    if not args.apply:
        print("\nPlan only; nothing was sent. Run again with --apply to send these requests.")
        return 0

    for method, path, body in requests:
        status, answer = gateway.call(method, path, body)
        print(f"{method} {path} -> {status}")
        if status >= 300:
            print(f"  {answer}\nStopped: the requests after this one were not sent.", file=sys.stderr)
            return 1

    if args.verify_key:
        verify(args.gateway, args.verify_key)
    return 0


if __name__ == "__main__":
    sys.exit(main())
