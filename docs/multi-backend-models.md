# Several backends for one model

One model name can be served by several upstreams. A request goes to one that is in service,
healthy and able to hold it. A backend can be taken out without the model going away, and the
caller of the admin API can tell when it has emptied.

This is the 33pol half of the proposal *Making 33pol follow the models and containers* (its
step 3, and the `labels` of step 4), which lives with 40sotun's deployment notes because it
names hosts.

- [What a model looks like](#what-a-model-looks-like)
- [How a backend is chosen](#how-a-backend-is-chosen)
- [Taking a backend out](#taking-a-backend-out)
- [Admin API](#admin-api)
- [Health, attention, metrics](#health-attention-metrics)
- [What did not change](#what-did-not-change)
- [Left out](#left-out)

## What a model looks like

```json
{
  "id": "Qwen3.8-27B",
  "aliases": [],
  "publicAccess": false,
  "state": "serving",
  "labels": {},
  "url": "http://…",
  "maxContextLength": 1000000,
  "backends": [
    { "name": "a", "url": "http://…", "maxContextLength": 262144, "state": "serving",
      "upstreamAuth": { "type": "bearer", "secretRef": "file:model:Qwen3.8-27B:backend:a" },
      "labels": { "managed-by": "40sotun" } },
    { "name": "long", "url": "http://…", "maxContextLength": 1000000, "state": "serving", "labels": {} }
  ]
}
```

- A backend's `name` is unique within its model: 1 to 63 letters, digits, `.`, `_` or `-`.
- **The one-url shape is still valid.** A model written with `url`, `upstreamAuth` and
  `maxContextLength` and no `backends` has one backend named `default`. Every model registered
  before this, and every admin call that worked before this, is unchanged.
- On a read the top-level `url` and `upstreamAuth` are the first backend's, and
  `maxContextLength` is the largest among the backends in service. That is what
  `GET /v1/models` reports and what caps the rate limiter's token reservation.
- A backend's stored key is filed as `file:model:{id}:backend:{name}`. The `default` backend
  keeps `file:model:{id}`, so no stored key moved.
- `labels` is a map of strings on a model and on a backend, at most 16 entries (key up to 63
  characters, value up to 255). The gateway stores and returns them and reads nothing into them.
- **A model may have no backends.** It stays registered with its grants and its price, is
  absent from `GET /v1/models`, and refuses requests with `backend_unhealthy`. The Overview
  shows it as needing attention until it is given a backend or stopped.

**Storage.** Two nullable columns on `model_routes`, `BackendsJson` and `LabelsJson`
(migration `ModelRouteBackends`). A row where `BackendsJson` is null is a model in the one-url
shape; nothing is backfilled. `Url`, `MaxContextLength` and `UpstreamAuthJson` keep being
written from the first backend, so the previous build still routes every model after a
rollback, to that one backend. A model with no backends does not survive a rollback: the
previous build drops a route with no url. `models.json` accepts both shapes.

## How a backend is chosen

For a request to a model in service, after the grant check (`BackendSelector`,
`ModelRouterMiddleware.SelectBackend`):

1. **Candidates** are the backends that are `serving` and healthy.
2. **By size.** Candidates whose `maxContextLength` is smaller than the request are left out,
   and the smallest context comes first. This keeps ordinary requests off a backend built for
   long ones; fewest-in-flight alone would send them there whenever it is idle. A backend with
   `maxContextLength` 0 holds anything and ranks as the largest.
3. **By load.** Within one size, the fewest requests in flight comes first. Equals are shuffled.
4. The request enters the first backend in that order whose circuit breaker admits it. An open
   breaker refuses and the next backend is tried, larger sizes included. A size that is only
   busy is never passed over.

The request's size is its body's bytes divided by 4, plus the `max_tokens` it asked for. It is
computed only for a model with more than one candidate. It runs high for a body carrying
base64 images, which sends such a request to the larger backend.

**The gateway never refuses on the estimate.** When no backend is large enough the request
goes to the largest and the upstream answers.

When no backend takes the request the answers are the ones a single-backend model gives:
`backend_unhealthy` when none is in service and healthy, `circuit_open` when every healthy
one's breaker refused.

The concurrency ceiling and its queue (`MaxConcurrentForwardsPerModel`) stay per model. A
request waiting for a slot is not tied to one backend. The count the choice reads is taken per
backend after that wait.

**Every backend of a model must serve it under the model's id.** The gateway sends the model's
id as `model` to whichever backend it picks. Two model servers started under different served
names cannot be joined under one model until one is restarted with the other's name.

## Taking a backend out

`stop` on a backend removes it from the candidates. Requests it is already answering finish.
`GET /admin/api/backends` reports `inFlight` per backend, so a rollout does: stop, wait for
`inFlight` to reach 0 or a deadline, take the container down, and `start` or `DELETE` after.

`inFlight` counts this gateway process's requests. With several gateway replicas each reports
its own.

A stopped backend is not probed and raises no attention item.

## Admin API

Each backend call is its own write under the registry gate and the route version, like `stop`
and `start` of a model. Two callers each adding a backend to one model do not overwrite each
other; one of them may get `409` and retries.

| Call | Does |
|---|---|
| `POST /admin/api/models/{id}/backends` | Add. Body `{backend: {name, url, maxContextLength?, labels?, upstreamAuth?}, apiKey?}`. `409` when the name is taken |
| `PATCH /admin/api/models/{id}/backends/{name}` | Replace the backend's `maxContextLength` and `labels`. A blank `url` keeps its address; a body with neither `apiKey`, `clearApiKey` nor `upstreamAuth` keeps its credential. Name and state do not change |
| `POST /admin/api/models/{id}/backends/{name}/stop`, `/start` | Take out of, put back into, the choice. Idempotent |
| `POST /admin/api/models/{id}/backends/{name}/test` | Try that backend's upstream |
| `DELETE /admin/api/models/{id}/backends/{name}` | Remove it and its stored key. Removing the last leaves the model registered |

Calls that existed before, and what they do for a model with several backends:

| Call | Behaviour |
|---|---|
| `POST /admin/api/models` | A body with `model.backends` registers them all; `model.backends: []` registers a model with none. `apiKey` belongs to the first backend |
| `PATCH /admin/api/models/{id}` with `model.backends` | Replaces the list. Each backend keeps the state it had |
| `PATCH /admin/api/models/{id}` without `model.backends` | Changes the model's own fields and keeps the list. Refused with `400` when it carries `apiKey`, `clearApiKey`, or a `url` other than the one the model reports. For a model with one backend it changes that backend, as before |
| `POST /admin/api/models/{id}/stop`, `/start` | The whole model, all backends |
| `POST /admin/api/models/{id}/test` | The first backend |
| `DELETE /admin/api/models/{id}` | The model, every backend's stored key, and its pricing. Grants are patterns stored apart and are left |
| `GET /admin/api/backends` | One row per backend. A row gains `backend`, `maxContextLength`, `inFlight` and `labels`; `state` is `stopped` when either the backend or its model is |

## Health, attention, metrics

- The sweep probes each backend in service and judges it on its own. A model is healthy, for
  readiness, `/health` and `GET /v1/models`, while at least one of its backends is.
- The circuit breaker is per backend. One backend's failures do not close the model.
- Attention raises "`{model} / {backend}` is unhealthy" and "Circuit open for …" per backend.
- `gateway_backend_health` and `gateway_circuit_breaker_state` gain a `backend` label and are
  one series per backend. `max by (model)` of either is what it was before. A model with one
  backend has `backend="default"`.
- Request metrics, usage and the recent-requests feed are per model. A recent request records
  the address it was forwarded to.

## What did not change

Grants, pricing, usage, billing, quotas and rate-limit rules are keyed by model id and never
see a backend. Upstream timeouts are global and already grow with the request: 300 s for the
first byte plus 60 s per megabyte of body, up to 3600 s, which gives a million-token prompt
about 540 s.

## Left out

| Thing | Why |
|---|---|
| Replaying a failed request on another backend | A streamed answer may have started. It is possible before the first byte, since the body is buffered, and it changes what the circuit breaker sees, so it is its own change |
| Reading vLLM's `/metrics` for load | The gateway's own count is accurate once the model servers accept only the gateway |
| An upstream name per backend | Every backend serves under the model's id |
| A timeout per backend | Not needed unless a measurement on a long-context backend shows 540 s is too short |
| Adding, editing and removing a backend in the console | The console lists a model's backends and stops and starts them. The rest is through the admin API, which is how a rollout does it |
