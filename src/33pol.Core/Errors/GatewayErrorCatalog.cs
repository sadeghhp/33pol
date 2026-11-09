namespace Pol33.Core.Errors;

public static class GatewayErrorCatalog
{
    public static GatewayErrorDefinition Get(GatewayErrorCode code) =>
        Definitions.TryGetValue(code, out var definition)
            ? definition
            : throw new ArgumentOutOfRangeException(nameof(code), code, "Unknown gateway error code.");

    public static bool IsPhase3(GatewayErrorCode code) => Get(code).Phase == 3;

    private static readonly IReadOnlyDictionary<GatewayErrorCode, GatewayErrorDefinition> Definitions =
        new Dictionary<GatewayErrorCode, GatewayErrorDefinition>
        {
            [GatewayErrorCode.InvalidJson] = new(
                400,
                "invalid_request_error",
                "Invalid JSON in request body.",
                Phase: 3),
            [GatewayErrorCode.RequestIncomplete] = new(
                400,
                "invalid_request_error",
                "Request body ended before the declared Content-Length was received, or arrived too slowly.",
                Phase: 3),
            [GatewayErrorCode.MissingModel] = new(
                400,
                "invalid_request_error",
                "Missing required field: model.",
                Phase: 3,
                Param: "model"),
            [GatewayErrorCode.ModelNotAllowed] = new(
                400,
                "invalid_request_error",
                "This model is not allowed for your plan.",
                Phase: 3,
                Param: "model"),
            [GatewayErrorCode.RequestTooLarge] = new(
                400,
                "invalid_request_error",
                "Request body is too large.",
                Phase: 3),
            [GatewayErrorCode.InvalidApiKey] = new(
                401,
                "authentication_error",
                "Invalid or missing API key.",
                Phase: 3,
                Param: "authorization"),
            [GatewayErrorCode.ExpiredApiKey] = new(
                401,
                "authentication_error",
                "The API key has expired.",
                Phase: 3,
                Param: "authorization"),
            [GatewayErrorCode.InsufficientScope] = new(
                403,
                "permission_error",
                "The API key does not have permission for this operation.",
                Phase: 3),
            [GatewayErrorCode.ProviderClosedForTenant] = new(
                403,
                "permission_error",
                "The tenant is not opened for this model's provider.",
                Phase: 3,
                Param: "model"),
            [GatewayErrorCode.ProviderClosedForKey] = new(
                403,
                "permission_error",
                "The API key is not opened for this model's provider.",
                Phase: 3,
                Param: "model"),
            [GatewayErrorCode.ModelNotOnKeyList] = new(
                403,
                "permission_error",
                "The model is not on the API key's model list.",
                Phase: 3,
                Param: "model"),
            // 403, not 429: the cap does not lift on a retry, and a client that fails over on 429
            // would only move the spend somewhere it is not counted.
            [GatewayErrorCode.SpendCapReached] = new(
                403,
                "permission_error",
                "The monthly spend cap for this model's provider is used up.",
                Phase: 3,
                Param: "model"),
            [GatewayErrorCode.ModelNotFound] = new(
                404,
                "invalid_request_error",
                "The requested model was not found.",
                Phase: 3,
                Param: "model"),
            [GatewayErrorCode.RateLimitExceeded] = new(
                429,
                "rate_limit_error",
                "Rate limit exceeded.",
                Phase: 4),
            [GatewayErrorCode.QuotaExceeded] = new(
                429,
                "rate_limit_error",
                "Quota exceeded.",
                Phase: 4),
            [GatewayErrorCode.ConcurrencyLimitExceeded] = new(
                429,
                "rate_limit_error",
                "Concurrency limit exceeded.",
                Phase: 4),
            [GatewayErrorCode.BackendUnhealthy] = new(
                502,
                "backend_error",
                "The model backend is unhealthy.",
                Phase: 3),
            [GatewayErrorCode.UpstreamError] = new(
                502,
                "backend_error",
                "Failed to forward request to backend.",
                Phase: 3),
            [GatewayErrorCode.CircuitOpen] = new(
                502,
                "backend_error",
                "The circuit breaker is open for this backend.",
                Phase: 3),
            [GatewayErrorCode.GatewayDraining] = new(
                503,
                "service_unavailable",
                "The gateway is draining and not accepting new requests.",
                Phase: 3),
            [GatewayErrorCode.NotReady] = new(
                503,
                "service_unavailable",
                "The gateway is not ready.",
                Phase: 3),
            [GatewayErrorCode.UnsupportedParameter] = new(
                400,
                "invalid_request_error",
                "The gateway does not support a parameter of this request.",
                Phase: 3),
            // 403 like the grant refusals: an id in the "models" fallback list is held to the same
            // rules as "model", or the list would be a way round them.
            [GatewayErrorCode.FallbackModelNotAllowed] = new(
                403,
                "permission_error",
                "A model in the models fallback list is not available to this API key.",
                Phase: 3,
                Param: "models"),
            [GatewayErrorCode.ModelNotOnProviderRoute] = new(
                400,
                "invalid_request_error",
                "The model is not served by the provider this route is for.",
                Phase: 3,
                Param: "model"),
        };
}

public sealed record GatewayErrorDefinition(
    int HttpStatusCode,
    string Type,
    string DefaultMessage,
    int Phase,
    string? Param = null);
