using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Routing;
using Pol33.Core.Abstractions;
using Pol33.Core.Identity;
using Pol33.Core.Models;
using Pol33.Core.Security;

namespace Pol33.Api.Endpoints;

/// <summary>
/// Key rotation and the Infisical binding it writes through. Operator only: the gateway's Infisical
/// identity can write wherever it has access, so choosing a target is not something a tenant's own
/// admin key may do.
/// </summary>
public static class AdminKeyRotationEndpoints
{
    public static IEndpointRouteBuilder MapAdminKeyRotationEndpoints(this IEndpointRouteBuilder endpoints)
    {
        var keys = endpoints.MapGroup("/admin/api/keys")
            .RequireAuthorization(GatewayAuthPolicies.Operator);

        keys.MapPost("/{id:guid}/rotate", RotateAsync);
        keys.MapGet("/{id:guid}/secret-target", GetSecretTargetAsync);
        keys.MapPut("/{id:guid}/secret-target", SetSecretTargetAsync);
        keys.MapDelete("/{id:guid}/secret-target", DeleteSecretTargetAsync);

        endpoints.MapGet("/admin/api/secret-store", GetSecretStoreStatus)
            .RequireAuthorization(GatewayAuthPolicies.Operator);

        return endpoints;
    }

    private static async Task<IResult> RotateAsync(
        Guid id,
        HttpContext httpContext,
        IAuditLogger audit,
        [FromServices] IApiKeyRotationService? rotation,
        [FromBody] RotateApiKeyRequest? request,
        CancellationToken cancellationToken)
    {
        if (rotation is null)
        {
            return Unavailable();
        }

        if (!AdminTenantScope.TryResolve(httpContext, out var tenantId))
        {
            return AdminTenantScope.Denied();
        }

        request ??= new RotateApiKeyRequest();
        var actor = httpContext.User.FindFirst(GatewayAuthClaims.ApiKeyId)?.Value;

        ApiKeyRotationResponse result;
        try
        {
            result = await rotation
                .RotateAsync(tenantId, id, request, GetActorKeyId(httpContext), cancellationToken)
                .ConfigureAwait(false);
        }
        catch (KeyNotFoundException)
        {
            return Results.NotFound();
        }
        catch (UnauthorizedAccessException)
        {
            return Results.Forbid();
        }
        catch (ApiKeyLifecycleException ex)
        {
            return Results.Json(
                new ApiKeyLifecycleConflictResponse { Code = ex.Code, Message = ex.Message },
                statusCode: StatusCodes.Status409Conflict);
        }
        catch (ArgumentException ex)
        {
            return Results.BadRequest(new { message = ex.Message });
        }
        catch (SecretStoreException ex)
        {
            // Nothing changed: the successor was removed and the old key is untouched.
            audit.LogAdminAction(
                "api_key.rotate_failed",
                new AuditLogEntry(tenantId.ToString(), actor, new { KeyId = id, Reason = ex.Message }));
            return Results.Json(
                new { code = "secret_store_failed", message = ex.Message + " Nothing was changed; the old key still works." },
                statusCode: StatusCodes.Status502BadGateway);
        }

        audit.LogAdminAction(
            "api_key.rotate",
            new AuditLogEntry(
                tenantId.ToString(),
                actor,
                new
                {
                    result.OldKeyId,
                    result.OldKeyPrefix,
                    result.OldKeyValidUntil,
                    result.OldKeyRevoked,
                    result.NewKeyId,
                    result.NewKeyPrefix,
                    result.SecretStoreUpdated,
                    result.SecretLocation,
                    result.Copied,
                    WarningCount = result.Warnings.Count,
                }));

        return Results.Json(result, statusCode: StatusCodes.Status201Created);
    }

    private static async Task<IResult> GetSecretTargetAsync(
        Guid id,
        HttpContext httpContext,
        [FromServices] IApiKeyRotationService? rotation,
        CancellationToken cancellationToken)
    {
        if (rotation is null)
        {
            return Unavailable();
        }

        if (!AdminTenantScope.TryResolve(httpContext, out var tenantId))
        {
            return AdminTenantScope.Denied();
        }

        try
        {
            var target = await rotation.GetSecretTargetAsync(tenantId, id, cancellationToken).ConfigureAwait(false);
            return target is null ? Results.NoContent() : Results.Json(target);
        }
        catch (KeyNotFoundException)
        {
            return Results.NotFound();
        }
        catch (UnauthorizedAccessException)
        {
            return Results.Forbid();
        }
    }

    private static async Task<IResult> SetSecretTargetAsync(
        Guid id,
        ApiKeySecretTargetRequest request,
        HttpContext httpContext,
        IAuditLogger audit,
        [FromServices] IApiKeyRotationService? rotation,
        CancellationToken cancellationToken)
    {
        if (rotation is null)
        {
            return Unavailable();
        }

        if (!AdminTenantScope.TryResolve(httpContext, out var tenantId))
        {
            return AdminTenantScope.Denied();
        }

        try
        {
            var target = await rotation.SetSecretTargetAsync(tenantId, id, request, cancellationToken).ConfigureAwait(false);
            audit.LogAdminAction(
                "api_key.secret_target.set",
                new AuditLogEntry(
                    tenantId.ToString(),
                    httpContext.User.FindFirst(GatewayAuthClaims.ApiKeyId)?.Value,
                    new { KeyId = id, target.ProjectId, target.Environment, target.SecretPath, target.SecretName }));
            return Results.Json(target);
        }
        catch (KeyNotFoundException)
        {
            return Results.NotFound();
        }
        catch (UnauthorizedAccessException)
        {
            return Results.Forbid();
        }
        catch (ApiKeyLifecycleException ex)
        {
            return Results.Json(
                new ApiKeyLifecycleConflictResponse { Code = ex.Code, Message = ex.Message },
                statusCode: StatusCodes.Status409Conflict);
        }
        catch (ArgumentException ex)
        {
            return Results.BadRequest(new { message = ex.Message });
        }
    }

    private static async Task<IResult> DeleteSecretTargetAsync(
        Guid id,
        HttpContext httpContext,
        IAuditLogger audit,
        [FromServices] IApiKeyRotationService? rotation,
        CancellationToken cancellationToken)
    {
        if (rotation is null)
        {
            return Unavailable();
        }

        if (!AdminTenantScope.TryResolve(httpContext, out var tenantId))
        {
            return AdminTenantScope.Denied();
        }

        try
        {
            var removed = await rotation.DeleteSecretTargetAsync(tenantId, id, cancellationToken).ConfigureAwait(false);
            if (removed)
            {
                audit.LogAdminAction(
                    "api_key.secret_target.delete",
                    new AuditLogEntry(
                        tenantId.ToString(),
                        httpContext.User.FindFirst(GatewayAuthClaims.ApiKeyId)?.Value,
                        new { KeyId = id }));
            }

            return Results.NoContent();
        }
        catch (KeyNotFoundException)
        {
            return Results.NotFound();
        }
        catch (UnauthorizedAccessException)
        {
            return Results.Forbid();
        }
    }

    private static IResult GetSecretStoreStatus([FromServices] IApiKeyRotationService? rotation) =>
        rotation is null ? Unavailable() : Results.Json(rotation.GetSecretStoreStatus());

    private static IResult Unavailable() =>
        Results.Json(
            new { code = "store_unavailable", message = "Key rotation requires ConnectionStrings:GatewayDb." },
            statusCode: StatusCodes.Status503ServiceUnavailable);

    private static Guid? GetActorKeyId(HttpContext context) =>
        Guid.TryParse(context.User.FindFirst(GatewayAuthClaims.ApiKeyId)?.Value, out var id) ? id : null;
}
