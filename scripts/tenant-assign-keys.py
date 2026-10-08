#!/usr/bin/env python3
"""Give each consuming team its own tenant and move its API keys into it.

On a gateway whose keys were all issued from the console, every key sits in the operator's tenant
and draws on one bucket (docs/rate-limit-guide.en.md, "Tiers"). This script sorts those keys into
teams by their label and moves each one into its team's tenant, so one team's burst no longer
refuses another's. A key no team claims goes to a shared tenant for personal keys.

It plans by default and changes nothing:

    export POL33_ADMIN_KEY=sk-33pol-...
    python3 scripts/tenant-assign-keys.py --gateway https://gateway.example.com

That prints which tenant each key would move to and writes the plan to a file. Read the table,
correct TEAMS below or the plan file if a key landed in the wrong team, then apply exactly that
plan:

    python3 scripts/tenant-assign-keys.py --gateway https://gateway.example.com \\
        --apply tenant-plan.json

Applying creates the tenants that do not exist yet and moves the keys. A moved key keeps its
secret, role, model grants and its own rate-limit rules, so its holder changes nothing
(docs/security.md, "Tenants"). Admin keys, and revoked or archived keys, are left where they are.
To undo, move the keys back into the tenant the plan names as `from`. Standard library only.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import urllib.error
import urllib.request

# (tenant slug, tenant name, patterns matched against the key label, case-insensitive). The first
# team with a matching pattern takes the key. The slug is permanent: it becomes the `tenant`
# metric label and the `team` label GatewayTenantThrottled routes on.
TEAMS: list[tuple[str, str, list[str]]] = [
    ("easy", "Easy", [r"^easy\b"]),
    ("fanus", "Fanus", [r"^fanus"]),
    ("mofid-app", "Mofid App", [r"^mofid[-_ ]?app"]),
    ("network", "Network department", [r"^network"]),
    ("security", "Security team", [r"^security"]),
    ("funds", "Funds", [r"^funds?\b"]),
    ("sre", "SRE", [r"^sre\b"]),
    ("gpt-emofid", "gpt.emofid.com", [r"^gpt\.emofid"]),
    ("gateway-probe", "Gateway probe", [r"^probe$"]),
]
FALLBACK = ("personal-keys", "کلیدهای شخصی")
MOVE_BATCH = 500


def team_for(label: str | None) -> tuple[str, str]:
    for slug, name, patterns in TEAMS:
        if any(re.search(p, label or "", re.IGNORECASE) for p in patterns):
            return slug, name
    return FALLBACK


def plan_moves(keys: list[dict]) -> tuple[list[dict], list[dict]]:
    """Return (keys to move, keys left alone with the reason). Pure: no I/O."""
    moves, kept = [], []
    for key in sorted(keys, key=lambda k: (k.get("label") or "").lower()):
        row = {"id": key["id"], "label": key.get("label") or "(no label)"}
        if key.get("revokedAt") or key.get("archivedAt"):
            kept.append({**row, "reason": "revoked or archived"})
        elif str(key.get("role", "")).lower() in ("admin", "both", "1", "2"):
            kept.append({**row, "reason": "admin key, stays with the operator tenant"})
        else:
            slug, name = team_for(key.get("label"))
            moves.append({**row, "tenant": slug, "tenantName": name})
    return moves, kept


class Gateway:
    def __init__(self, base: str, admin_key: str, timeout: float = 30.0) -> None:
        self._base = base.rstrip("/")
        self._key = admin_key
        self._timeout = timeout

    def call(self, method: str, path: str, body: dict | None = None) -> tuple[int, dict | list | None]:
        data = None if body is None else json.dumps(body).encode()
        request = urllib.request.Request(self._base + path, data=data, method=method)
        request.add_header("Authorization", "Bearer " + self._key)
        if data is not None:
            request.add_header("Content-Type", "application/json")
        try:
            with urllib.request.urlopen(request, timeout=self._timeout) as response:
                raw = response.read()
                return response.status, json.loads(raw) if raw else None
        except urllib.error.HTTPError as error:
            raw = error.read()
            try:
                return error.code, json.loads(raw) if raw else None
            except json.JSONDecodeError:
                return error.code, {"message": raw.decode(errors="replace")[:300]}

    def get(self, path: str) -> dict | list:
        status, body = self.call("GET", path)
        if status != 200 or body is None:
            raise SystemExit(f"GET {path} answered {status}: {body}")
        return body


def cmd_plan(gateway: Gateway, out: str) -> int:
    tenants = {t["slug"]: t for t in gateway.get("/admin/api/tenants")}
    source = next((t for t in tenants.values() if t.get("isOperatorTenant")), None)
    moves, kept = plan_moves(gateway.get("/admin/api/keys"))

    width = max([len(m["label"]) for m in moves] + [10])
    by_tenant: dict[str, list[dict]] = {}
    for move in moves:
        by_tenant.setdefault(move["tenant"], []).append(move)
    for slug in sorted(by_tenant, key=lambda s: (s == FALLBACK[0], s)):
        state = "exists" if slug in tenants else "to create"
        print(f"\n{slug}  ({by_tenant[slug][0]['tenantName']}, {state}, {len(by_tenant[slug])} keys)")
        for move in by_tenant[slug]:
            print(f"  {move['label']:<{width}}  {move['id']}")
    if kept:
        print("\nLeft where they are:")
        for row in kept:
            print(f"  {row['label']:<{width}}  {row['reason']}")

    plan = {
        "from": source["slug"] if source else None,
        "tenants": [{"slug": s, "name": by_tenant[s][0]["tenantName"]} for s in sorted(by_tenant)],
        "moves": [{"id": m["id"], "label": m["label"], "tenant": m["tenant"]} for m in moves],
    }
    with open(out, "w", encoding="utf-8") as handle:
        json.dump(plan, handle, indent=2, ensure_ascii=False)
        handle.write("\n")
    print(f"\nNothing was changed. {len(moves)} keys in {len(by_tenant)} tenants planned; saved to {out}.")
    return 0


def cmd_apply(gateway: Gateway, path: str) -> int:
    with open(path, encoding="utf-8") as handle:
        plan = json.load(handle)

    tenants = {t["slug"]: t for t in gateway.get("/admin/api/tenants")}
    for tenant in plan["tenants"]:
        if tenant["slug"] in tenants:
            continue
        status, body = gateway.call("POST", "/admin/api/tenants", tenant)
        if status != 201 or not isinstance(body, dict):
            raise SystemExit(f"Creating tenant {tenant['slug']} answered {status}: {body}")
        tenants[tenant["slug"]] = body
        print(f"Created tenant {tenant['slug']}.")

    failed = 0
    by_tenant: dict[str, list[str]] = {}
    for move in plan["moves"]:
        by_tenant.setdefault(move["tenant"], []).append(move["id"])
    for slug, ids in sorted(by_tenant.items()):
        for start in range(0, len(ids), MOVE_BATCH):
            status, body = gateway.call(
                "POST", f"/admin/api/tenants/{tenants[slug]['id']}/keys/move",
                {"keyIds": ids[start:start + MOVE_BATCH]})
            if status != 200 or not isinstance(body, dict):
                raise SystemExit(f"Moving keys into {slug} answered {status}: {body}")
            skipped = [s for s in body.get("skipped") or [] if s.get("code") != "already_in_tenant"]
            failed += len(skipped)
            print(f"{slug}: moved {len(body.get('moved') or [])}, skipped {len(body.get('skipped') or [])}")
            for skip in skipped:
                print(f"  not moved: {skip.get('id')} ({skip.get('code')})")
    return 1 if failed else 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    parser.add_argument("--gateway", required=True, help="base URL, e.g. https://gateway.example.com")
    parser.add_argument("--out", default="tenant-plan.json")
    parser.add_argument("--apply", metavar="PLAN", help="create the tenants and move the keys in this plan file")
    args = parser.parse_args()

    admin_key = os.environ.get("POL33_ADMIN_KEY", "")
    if not admin_key:
        print("Set POL33_ADMIN_KEY to an Operator admin key.", file=sys.stderr)
        return 2

    gateway = Gateway(args.gateway, admin_key)
    return cmd_apply(gateway, args.apply) if args.apply else cmd_plan(gateway, args.out)


if __name__ == "__main__":
    sys.exit(main())
