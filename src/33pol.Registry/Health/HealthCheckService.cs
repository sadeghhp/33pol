using System.Collections.Concurrent;
using System.Net;
using System.Net.Http.Headers;
using Microsoft.Extensions.Hosting;
using Microsoft.Extensions.Logging;
using Microsoft.Extensions.Options;
using Pol33.Core.Abstractions;
using Pol33.Core.Diagnostics;
using Pol33.Core.Configuration;
using Pol33.Core.Models;

namespace Pol33.Registry.Health;

public sealed class HealthCheckService : BackgroundService
{
    /// <summary>
    /// Probed in order. <c>/v1/models</c> first because it is the surface the gateway actually
    /// forwards to — a backend that answers it is a backend that can serve inference.
    /// </summary>
    /// <remarks>
    /// The fallbacks exist for runtimes that do not implement the models endpoint. <c>/</c> is
    /// deliberately last and deliberately weak: many things answer 200 on the site root without the
    /// model server being up, so it is a last resort rather than the primary signal it used to be.
    /// </remarks>
    private static readonly string[] ProbePaths = ["/v1/models", "/health", "/api/tags", "/"];

    /// <summary>Bounds fan-out so a large registry does not open one connection per model at once.</summary>
    private const int MaxConcurrentProbes = 8;

    private readonly IModelRegistry _registry;
    private readonly IBackendHealthStore _healthStore;
    private readonly IUpstreamBearerTokenResolver _bearerTokenResolver;
    private readonly GatewayOptions _options;
    private readonly ILogger<HealthCheckService> _logger;
    private readonly HttpClient _httpClient;
    private readonly bool _ownsHttpClient;
    private readonly IGatewayErrorRecorder? _errorRecorder;
    private readonly IGatewaySelfAddressProvider? _selfAddress;

    // This service's own memory of each backend's last verdict. Transition detection cannot lean
    // on the store: a stub store (or one that was just pruned) answers "unknown" every sweep, which
    // would turn a standing outage into one error record per interval.
    private readonly ConcurrentDictionary<string, bool> _lastVerdict = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>
    /// Consecutive failed sweeps per backend. A backend is only taken out of service once this
    /// reaches <see cref="GatewayOptions.HealthCheckUnhealthyThreshold"/>.
    /// </summary>
    /// <remarks>
    /// One failed probe used to be enough, and the router refuses every request to an unhealthy
    /// backend outright — so a single slow sweep took a model out of service until the next
    /// successful one. That is the wrong trade here: <c>/v1/models</c> is served by the same process
    /// that is busy generating, so a saturated model server answers its own health probe slowly
    /// exactly when it is under the most load. The probe then failed <em>because</em> the model was
    /// busy, and the gateway responded by refusing all its traffic.
    /// </remarks>
    private readonly ConcurrentDictionary<string, int> _consecutiveFailures = new(StringComparer.OrdinalIgnoreCase);

    /// <summary>
    /// The probe path that last answered for each backend, tried first on the next sweep. A backend
    /// that does not implement <c>/v1/models</c> would otherwise pay for the full walk down
    /// <see cref="ProbePaths"/> on every sweep, at the probe timeout each.
    /// </summary>
    private readonly ConcurrentDictionary<string, string> _lastGoodProbePath = new(StringComparer.OrdinalIgnoreCase);

    public HealthCheckService(
        IModelRegistry registry,
        IBackendHealthStore healthStore,
        IUpstreamBearerTokenResolver bearerTokenResolver,
        IOptions<GatewayOptions> options,
        ILogger<HealthCheckService> logger,
        HttpClient? httpClient = null,
        IGatewayErrorRecorder? errorRecorder = null,
        IGatewaySelfAddressProvider? selfAddress = null)
    {
        _registry = registry;
        _healthStore = healthStore;
        _bearerTokenResolver = bearerTokenResolver;
        _options = options.Value;
        _logger = logger;
        _errorRecorder = errorRecorder;
        _selfAddress = selfAddress;
        _httpClient = httpClient ?? new HttpClient(new SocketsHttpHandler { AllowAutoRedirect = false })
        {
            Timeout = TimeSpan.FromSeconds(Math.Max(1, _options.HealthCheckTimeoutSeconds)),
        };
        _ownsHttpClient = httpClient is null;
    }

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(_options.HealthCheckIntervalSeconds));

        do
        {
            try
            {
                await CheckAllBackendsAsync(stoppingToken).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested)
            {
                return;
            }
            catch (Exception ex)
            {
                // Never let one bad model (a malformed URL, say) escape: an unhandled exception here
                // takes the whole host down under the default BackgroundService behaviour, and
                // freezes every backend's health state on the way out.
                _logger.LogError(ex, "Backend health sweep failed; will retry on the next interval");
            }
        }
        while (await timer.WaitForNextTickAsync(stoppingToken).ConfigureAwait(false));
    }

    public async Task CheckAllBackendsAsync(CancellationToken cancellationToken = default)
    {
        // Stopped routes and stopped backends are not probed: the gateway will not forward to
        // them, so a probe would cost a connection per sweep and — worse — record an error and
        // raise an attention item for a backend an operator deliberately took out of service. They
        // are excluded from the prune set too, so a stopped backend's last verdict does not sit
        // frozen in the backends view.
        var targets = _registry.GetAllModels()
            .Where(m => m.IsServing())
            .SelectMany(m => m.GetBackends().Where(b => b.IsServing()).Select(b => (Model: m, Backend: b)))
            .ToList();

        // Removed, renamed or stopped backends must not linger with their last status: prune first
        // so a sweep over an emptied registry also clears the store.
        PruneRemovedBackends(targets.Select(t => ModelBackends.Key(t.Model.Id, t.Backend.Name)).ToList());
        if (targets.Count == 0)
        {
            return;
        }

        using var gate = new SemaphoreSlim(MaxConcurrentProbes, MaxConcurrentProbes);
        var tasks = targets.Select(async target =>
        {
            await gate.WaitAsync(cancellationToken).ConfigureAwait(false);
            try
            {
                await CheckBackendAsync(target.Model, target.Backend, cancellationToken).ConfigureAwait(false);
            }
            finally
            {
                gate.Release();
            }
        });

        await Task.WhenAll(tasks).ConfigureAwait(false);
    }

    private void PruneRemovedBackends(IReadOnlyList<string> keys)
    {
        // IBackendHealthStore has no prune operation; only the real store accumulates entries, so
        // fakes and always-healthy stubs are left alone.
        if (_healthStore is BackendHealthStore store)
        {
            store.RetainOnly(keys);
        }

        // Forget removed backends here too, or one deleted while unhealthy and later re-added
        // would be remembered as already-down and its next outage would go unrecorded.
        var known = keys.ToHashSet(StringComparer.OrdinalIgnoreCase);
        foreach (var key in _lastVerdict.Keys)
        {
            if (!known.Contains(key))
            {
                _lastVerdict.TryRemove(key, out _);
                _consecutiveFailures.TryRemove(key, out _);
                _lastGoodProbePath.TryRemove(key, out _);
            }
        }
    }

    /// <summary>Probes every backend of <paramref name="model"/> that is in service.</summary>
    public async Task CheckBackendAsync(ModelConfig model, CancellationToken cancellationToken = default)
    {
        foreach (var backend in model.GetBackends().Where(b => b.IsServing()))
        {
            await CheckBackendAsync(model, backend, cancellationToken).ConfigureAwait(false);
        }
    }

    public async Task CheckBackendAsync(
        ModelConfig model,
        ModelBackendConfig backend,
        CancellationToken cancellationToken = default)
    {
        // Everything this service remembers about an upstream is filed under the backend, not the
        // model: two backends of one model fail and recover independently.
        var key = ModelBackends.Key(model.Id, backend.Name);
        var display = ModelBackends.Display(model.Id, backend.Name);
        bool probeHealthy;
        int? statusCode;
        string? error;
        string? succeededPath = null;

        // A route whose upstream is this gateway certifies itself. The probe asks us for
        // /v1/models, that path is anonymous, we answer 200, and the backend is scored healthy
        // forever on the strength of our own reply — which is how two demo routes pointing at
        // http://localhost:8080 could look like a working fleet. Never probed, never healthy.
        var isSelfRoute = _selfAddress?.IsSelf(backend.Url) == true;
        if (isSelfRoute)
        {
            probeHealthy = false;
            statusCode = null;
            error = $"Backend URL '{backend.Url}' is this gateway's own listen address, so probing it "
                    + "would only measure the gateway answering itself. Point this model's url at "
                    + "the upstream model server.";
        }
        else
        {
            // Probes carry the model's own upstream credential. Without it an authenticated upstream
            // answers 401 to every probe path, so the backend was permanently marked unhealthy and every
            // inference request to it returned 502 — a total outage for any cloud provider.
            var bearerToken = ResolveBearerTokenSafely(backend.UpstreamAuth, display);

            _lastGoodProbePath.TryGetValue(key, out var preferredPath);
            (probeHealthy, statusCode, error, succeededPath) = await ProbeBackendAsync(
                    backend.Url,
                    bearerToken,
                    preferredPath,
                    cancellationToken)
                .ConfigureAwait(false);
        }

        int consecutiveFailures;
        if (probeHealthy)
        {
            // Slow to condemn, fast to forgive: one good probe clears the streak outright. A backend
            // that is answering is serving, whatever the previous sweeps looked like.
            _consecutiveFailures.TryRemove(key, out _);
            consecutiveFailures = 0;
            if (succeededPath is not null)
            {
                _lastGoodProbePath[key] = succeededPath;
            }
        }
        else
        {
            consecutiveFailures = _consecutiveFailures.AddOrUpdate(key, 1, static (_, count) => count + 1);
        }

        var threshold = Math.Max(1, _options.HealthCheckUnhealthyThreshold);

        // The failure threshold exists to ride out a busy model server answering its probe slowly.
        // A self-referential URL is not a flap — it is a configuration fault that no number of
        // retries will resolve — so it skips the grace period entirely.
        var isHealthy = !isSelfRoute && (probeHealthy || consecutiveFailures < threshold);

        // The observed status and error are stored even while the backend is still being served, so
        // the Backends card shows a degradation building rather than flipping from clean to down.
        _healthStore.SetHealth(new BackendHealth(
            model.Id,
            backend.Url,
            isHealthy,
            statusCode,
            error,
            DateTimeOffset.UtcNow,
            BackendName: backend.Name));

        if (!probeHealthy && isHealthy)
        {
            _logger.LogWarning(
                "Backend {ModelId} at {Url} failed its health probe ({ConsecutiveFailures} of {Threshold} "
                + "consecutive failures needed to take it out of service): {Error}",
                display,
                backend.Url,
                consecutiveFailures,
                threshold,
                error ?? statusCode?.ToString() ?? "unknown");
        }

        if (!isHealthy)
        {
            var detail = error ?? statusCode?.ToString() ?? "unknown";
            _logger.LogWarning(
                "Backend {ModelId} at {Url} is unhealthy after {ConsecutiveFailures} consecutive failed probes: {Error}",
                display,
                backend.Url,
                consecutiveFailures,
                detail);

            // One record per transition, not per sweep: an outage is one fault however many
            // probes observe it, and a repeat every interval would bury everything else. The
            // attention item shows the live state; this is the durable history of it.
            var wasHealthy = !_lastVerdict.TryGetValue(key, out var last) || last;
            if (wasHealthy)
            {
                _errorRecorder?.Record(new GatewayErrorRecord
                {
                    Id = $"err_{Guid.NewGuid():N}",
                    Fingerprint = string.Empty,
                    OccurredAt = DateTimeOffset.UtcNow,
                    Level = GatewayLogLevel.Error.ToString(),
                    Source = GatewayErrorSourceNames.Health,
                    Category = nameof(HealthCheckService),
                    EventCode = "backend_unhealthy",
                    Message = ModelBackends.IsDefault(backend.Name)
                        ? $"Backend for model '{model.Id}' became unhealthy: {detail}"
                        : $"Backend '{backend.Name}' of model '{model.Id}' became unhealthy: {detail}",
                    StatusCode = statusCode ?? 0,
                    ModelId = model.Id,
                    UpstreamTarget = backend.Url,
                    Outcome = "backend_unhealthy",
                    Hint = GatewayLogHints.ForUpstreamStatus(statusCode ?? 0, backend.Url, null, model.Id),
                });
            }
        }

        _lastVerdict[key] = isHealthy;
    }

    private string? ResolveBearerTokenSafely(UpstreamAuthConfig? upstreamAuth, string display)
    {
        try
        {
            return _bearerTokenResolver.ResolveBearerToken(upstreamAuth);
        }
        catch (Exception ex)
        {
            _logger.LogWarning(
                ex, "Could not resolve upstream credential for model {ModelId}; probing without it", display);
            return null;
        }
    }

    public Task<(bool IsHealthy, int? StatusCode, string? Error)> ProbeBackendAsync(
        string baseUrl,
        CancellationToken cancellationToken = default) =>
        ProbeBackendAsync(baseUrl, bearerToken: null, cancellationToken);

    /// <summary>
    /// Probes a backend, returning the most informative outcome observed across the probe paths.
    /// </summary>
    /// <remarks>
    /// A 401/403 counts as <em>healthy</em>: the backend answered, so it is reachable and serving.
    /// A credential problem is a configuration fault that belongs in the model's upstream auth
    /// settings, not a reason to take the model out of rotation — and reporting it as ill health
    /// produced an opaque 502 that pointed at the wrong thing entirely.
    ///
    /// The real status code and error are retained rather than collapsed into a fixed string; they
    /// are what the admin backends view shows an operator trying to work out why a model is down.
    /// </remarks>
    public async Task<(bool IsHealthy, int? StatusCode, string? Error)> ProbeBackendAsync(
        string baseUrl,
        string? bearerToken,
        CancellationToken cancellationToken = default)
    {
        var (isHealthy, statusCode, error, _) = await ProbeBackendAsync(
                baseUrl,
                bearerToken,
                preferredPath: null,
                cancellationToken)
            .ConfigureAwait(false);
        return (isHealthy, statusCode, error);
    }

    /// <param name="preferredPath">
    /// The path that answered for this backend last time, tried first. A backend that does not
    /// implement <c>/v1/models</c> otherwise walks the whole of <see cref="ProbePaths"/> on every
    /// sweep, paying the probe timeout for each miss — which on a large registry can outrun the
    /// sweep interval itself.
    /// </param>
    /// <returns>
    /// The verdict plus the path that produced it, so the caller can remember it for the next sweep.
    /// </returns>
    private async Task<(bool IsHealthy, int? StatusCode, string? Error, string? SucceededPath)> ProbeBackendAsync(
        string baseUrl,
        string? bearerToken,
        string? preferredPath,
        CancellationToken cancellationToken)
    {
        int? lastStatusCode = null;
        string? lastError = null;

        foreach (var path in OrderProbePaths(preferredPath))
        {
            Uri requestUri;
            try
            {
                requestUri = BuildProbeUri(baseUrl, path);
            }
            catch (Exception ex) when (ex is UriFormatException or ArgumentException)
            {
                return (false, null, $"Invalid backend URL '{baseUrl}': {ex.Message}", null);
            }

            try
            {
                using var request = new HttpRequestMessage(HttpMethod.Get, requestUri);
                if (!string.IsNullOrWhiteSpace(bearerToken))
                {
                    request.Headers.Authorization = new AuthenticationHeaderValue("Bearer", bearerToken);
                }

                using var response = await _httpClient.SendAsync(request, cancellationToken).ConfigureAwait(false);
                var status = (int)response.StatusCode;

                if (response.IsSuccessStatusCode)
                {
                    return (true, status, null, path);
                }

                if (response.StatusCode is HttpStatusCode.Unauthorized or HttpStatusCode.Forbidden)
                {
                    return (true, status, $"Backend reachable but rejected the gateway's credential (HTTP {status}). "
                                          + "Check this model's upstream auth configuration.", path);
                }

                lastStatusCode = status;
                lastError = $"GET {path} returned HTTP {status}";
            }
            catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
            {
                throw;
            }
            catch (Exception ex) when (ex is HttpRequestException or TaskCanceledException or OperationCanceledException)
            {
                lastError = $"{ex.Message} (GET {path})";
            }
        }

        return (false, lastStatusCode, lastError ?? "All probe endpoints failed", null);
    }

    /// <summary>
    /// <see cref="ProbePaths"/> with <paramref name="preferredPath"/> moved to the front, if it is
    /// one of them. Every path is still tried, so a backend that stops serving its usual path still
    /// falls back to the rest.
    /// </summary>
    private static IEnumerable<string> OrderProbePaths(string? preferredPath)
    {
        if (preferredPath is null || Array.IndexOf(ProbePaths, preferredPath) <= 0)
        {
            return ProbePaths;
        }

        var ordered = new List<string>(ProbePaths.Length) { preferredPath };
        foreach (var path in ProbePaths)
        {
            if (!string.Equals(path, preferredPath, StringComparison.Ordinal))
            {
                ordered.Add(path);
            }
        }

        return ordered;
    }

    public static Uri BuildProbeUri(string baseUrl, string path)
    {
        var normalizedBase = baseUrl.EndsWith('/') ? baseUrl : baseUrl + "/";
        var trimmedPath = path.TrimStart('/');
        return new Uri(new Uri(normalizedBase, UriKind.Absolute), trimmedPath);
    }

    public override void Dispose()
    {
        if (_ownsHttpClient)
        {
            _httpClient.Dispose();
        }

        base.Dispose();
    }
}
