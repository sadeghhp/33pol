# Rotating a caller's API key

A rotation replaces a key with a new one that has the same settings, writes the new value to the
Infisical secret the caller reads, and lets the old key keep working for a grace window so the
caller can pick up the new value without an outage.

## What a rotation does

1. Creates the new key with the old key's role, label, assignee, cost center and description. If
   the old key had an expiry, the new key gets the same lifetime counted from now.
2. Copies the old key's model grants, provider switches, provider caps, and `api_key` /
   `api_key_model` rate-limit rules to the new key.
3. Writes the new value to the key's Infisical secret, then reads it back to check it.
4. Only then shortens the old key: it expires at *now + grace* (default 24 h), or is revoked at
   once when the grace window is 0.
5. Moves the Infisical binding to the new key, records a `Rotated` lifecycle event on the old key,
   and writes an `api_key.rotate` audit entry.

If step 2 or 3 fails, the new key is deleted and **nothing changes**: the old key keeps working and
the API answers `502 secret_store_failed` (Infisical) or `400`.

When the value is written to Infisical, the API does **not** return it. When the key has no
Infisical binding (or you choose "don't write to Infisical"), the value is shown once instead.

## One-time setup

1. In Infisical, create a machine identity (for example `33pol-key-rotator`) with **Universal
   Auth**, and give it read + write on the folders that hold gateway keys only (for example
   `/gateway` in the `prod` environment of each caller project). Whatever this identity can write,
   a gateway operator can overwrite with a rotation.
2. On the gateway host, set in `deploy/docker/.env` and redeploy:

   ```
   GATEWAY_INFISICAL_SITE_URL=https://infisical.example.com
   GATEWAY_INFISICAL_CLIENT_ID=...
   GATEWAY_INFISICAL_CLIENT_SECRET=...
   GATEWAY_INFISICAL_PROJECT_ID=...      # default project, optional
   GATEWAY_INFISICAL_ENVIRONMENT=prod    # default environment, optional
   ```

   The gateway must be able to reach that URL. `GET /admin/api/secret-store` shows whether it is
   configured.
3. For each key, set where its value lives: Console → **API keys** → key icon (Rotate) → *Infisical
   secret* → **Save target**. Or:

   ```
   PUT /admin/api/keys/{id}/secret-target
   { "projectId": null, "environment": "prod", "secretPath": "/gateway", "secretName": "GATEWAY_API_KEY" }
   ```

   Blank project or environment uses the defaults above.

## Rotating

Console → **API keys** → key icon on the row → set the grace window → **Rotate key**.

```
POST /admin/api/keys/{id}/rotate
{ "graceHours": 24 }
```

Optional fields: `expiresAt` (new key's expiry), `secretTarget` (write somewhere else this time,
and store it on the new key), `skipSecretStore: true` (do not write; return the value).

All of these endpoints are **Operator** only.

## After rotating

- The callers get the new value on their next Infisical sync. With the Infisical Kubernetes
  operator, pods reload only if the deployment has `secrets.infisical.com/auto-reload: "true"`;
  otherwise restart them (for example `kubectl rollout restart`).
- Check the new key's **Last used** in the console. Once it is recent and the old key's is not,
  revoke the old key early if you want.
- The old key stops by itself at its new expiry.

## Leaked key

Rotate with `graceHours: 0`. The old key is revoked at once; callers fail until they have the new
value, so restart them right after. You cannot do this with the key you are signed in with.

## Things to know

- During the grace window both keys work and each has its own per-key rate limit, so together they
  can use twice the per-key limit. The tenant limit still holds.
- Provider caps are copied, but this month's spend stays on the old key; the new key starts the
  month at zero.
- Usage history stays with the old key. Reports show the two keys separately.
- If the Infisical write succeeds but shortening the old key fails (rare: a database error at that
  step), the rotation still returns 201 with a warning: the new key is in Infisical and the old one
  stays valid until you revoke it.
