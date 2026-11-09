# 33pol Gateway Error Catalog

Machine-readable error codes for OpenAI-compatible clients and SDKs.

## Envelope

All gateway errors use this JSON shape:

```json
{
  "error": {
    "message": "Human-readable description",
    "type": "authentication_error",
    "code": "invalid_api_key",
    "param": "authorization",
    "details": {}
  }
}
```

`param` and `details` are omitted when empty.

## Response headers

| Header | When |
|--------|------|
| `X-Request-Id` | Every response (echoes client value when provided, otherwise `req_<guid>`) |
| `X-33pol-Error-Code` | Error responses; mirrors `error.code` |
| `Retry-After` | `429` responses when retry timing is known |

Every code below is implemented. `Phase` in `GatewayErrorDefinition` records which delivery phase introduced the code and is used by `GatewayErrorCatalog.IsPhase3`; it does not indicate readiness.

## Phase 3 codes

| HTTP | `type` | `code` |
|------|--------|--------|
| 400 | `invalid_request_error` | `invalid_json` |
| 400 | `invalid_request_error` | `request_incomplete` |
| 400 | `invalid_request_error` | `missing_model` |
| 400 | `invalid_request_error` | `model_not_allowed` |
| 400 | `invalid_request_error` | `request_too_large` |
| 400 | `invalid_request_error` | `unsupported_parameter` |
| 400 | `invalid_request_error` | `model_not_on_provider_route` |
| 401 | `authentication_error` | `invalid_api_key` |
| 401 | `authentication_error` | `expired_api_key` |
| 403 | `permission_error` | `insufficient_scope` |
| 403 | `permission_error` | `provider_closed_for_tenant` |
| 403 | `permission_error` | `provider_closed_for_key` |
| 403 | `permission_error` | `model_not_on_key_list` |
| 403 | `permission_error` | `spend_cap_reached` |
| 403 | `permission_error` | `fallback_model_not_allowed` |
| 404 | `invalid_request_error` | `model_not_found` |
| 502 | `backend_error` | `backend_unhealthy` |
| 502 | `backend_error` | `upstream_error` |
| 502 | `backend_error` | `circuit_open` |
| 503 | `service_unavailable` | `gateway_draining` |
| 503 | `service_unavailable` | `not_ready` |

### Grant vs policy

| Situation | HTTP | `code` |
|-----------|------|--------|
| The model is served by a paid provider the **tenant** is not opened for | 403 | `provider_closed_for_tenant` |
| The model is served by a paid provider the **key** is not opened for | 403 | `provider_closed_for_key` |
| No allow entry on the **key's model list** matches the model, or a deny entry does | 403 | `model_not_on_key_list` |
| The key's or the tenant's **monthly cap** at the model's provider is used up | 403 | `spend_cap_reached` |
| The model is not on a restricted **tenant's model list** | 403 | `insufficient_scope` |
| Model blocked by **plan/feature/policy** (not scope) | 400 | `model_not_allowed` |

The four rows above are checked in that order and the first refusal ends the request. Each
carries `error.details.reason` (the tenant-list refusal as `model_not_on_tenant_list`) and
`error.details.provider`. A key without a grant used to be answered `insufficient_scope`; a
client that matched on that code for a missing grant should match `model_not_on_key_list` too.

### The `models` fallback list and provider routes

A chat body may carry OpenRouter's `models` array of fallback ids. Every id in it is held to the
rules `model` is: it must be registered, in service, served by the same provider as `model`, and
on the key's list. The first id that is not refuses the whole request with 403
`fallback_model_not_allowed`, with `error.details.model` naming it and `error.details.reason`
saying why (`model_not_found`, `model_stopped`, `other_provider`, or the grant refusal's own
reason). Each accepted id is rewritten to its upstream id before forwarding. A `models` value that
is not an array of strings is 400 `invalid_json`.

The routes are also served under a provider prefix, `/openrouter/v1/...` and
`/openrouter/alpha/decisions`. A model whose provider is not that one is refused there with 400
`model_not_on_provider_route`, and so is a non-OpenRouter model on `/alpha/decisions`, which only
OpenRouter serves.
See [Paid providers](security.md#paid-providers).

`spend_cap_reached` is checked last, after a backend is chosen, and carries
`error.details.scope` (`api_key` or `tenant`). It is 403 and not 429 on purpose: the cap does not
lift on a retry, and a client that fails over on 429 would move the spend to where it is not
counted. It clears when the calendar month (UTC) ends or the cap is raised.

## Phase 4 codes

| HTTP | `type` | `code` | When |
|------|--------|--------|------|
| 429 | `rate_limit_error` | `rate_limit_exceeded` | Tenant/key RPM or burst budget exhausted (WP4.1) |
| 429 | `rate_limit_error` | `quota_exceeded` | Monthly quota hard limit (WP4.2) |
| 429 | `rate_limit_error` | `concurrency_limit_exceeded` | Streaming concurrency cap (WP4.1) |

Responses include `Retry-After` when retry timing is known (RPM window reset).

## Implementation notes

- Canonical definitions live in `GatewayErrorCatalog` (`33pol.Core`).
- Responses are produced by `OpenAiErrorResponseWriter` and written through `IErrorResponseWriter`.
- Golden JSON fixtures for every Phase 3 code are in `tests/33pol.Core.Tests/TestData/`.
- `GatewayExceptionHandlingMiddleware` is the pipeline's terminal handler, so a failure no other
  middleware catches still produces one of these bodies rather than a bare status line from the
  server. It maps a server-side payload-too-large rejection to `request_too_large` and anything else
  unhandled to `upstream_error`. This is what makes an oversized body answer the same way whether the
  client declared a `Content-Length` (caught up front) or streamed it chunked (caught mid-read).
- Once the response has started nothing can be rewritten, so a mid-response failure aborts the
  connection instead of appending a second, contradictory status.
