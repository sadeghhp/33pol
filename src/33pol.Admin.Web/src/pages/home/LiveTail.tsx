import { For, Show } from 'solid-js';
import { DurationCell } from '../../components/DurationCell';
import { IconCopy, IconPin, IconSearch } from '../../components/icons';
import { formatDurationMs, formatNum, formatTime } from '../../domain/format';
import {
  formatClock,
  formatRequestCost,
  hasTokens,
  pricingStatusLabel,
  requestCostClass,
  requestCostText,
  requestRowClass,
  requestTokensText,
  requestTokensTitle,
  shortRequestId,
  tokenSourceLabel,
  tokensPerSecText,
  type RequestRowFields,
} from '../../domain/requestRow';
import { pushToast } from '../../stores/auth';
import { useRequestsStore } from '../../stores/requests';
import { Chip } from '../../components/primitives';

/**
 * Home's live tail (console redesign, phase 6): the last requests as the SSE stream (or the poll
 * behind it) brings them, in-flight rows first, with filters, pins and a detail row per request.
 * Moved unchanged from the old Overview page; the wallboard hides columns by position.
 */
export function LiveTail() {
  const req = useRequestsStore();
  const rows = () => req.visibleOrder();

  const copyRequestId = async (id: string) => {
    try {
      await navigator.clipboard.writeText(id);
      pushToast('Request ID copied.');
    } catch {
      pushToast('Could not access clipboard.', 'error');
    }
  };

  return (
    <section class="home-tail" aria-label="Live tail">
        <div class="section-header">
          <div><span class="eyebrow">Live tail</span><h3>Recent requests</h3></div>
          <div class="tail-filters wb-hide">
            <label class="filter-field narrow">
              <span class="icon"><IconSearch /></span>
              <input placeholder="model" aria-label="Filter by model" value={req.modelFilter()} onInput={(e) => req.setModelFilter(e.currentTarget.value)} />
            </label>
            <label class="filter-field narrow">
              <span class="icon"><IconSearch /></span>
              <input placeholder="tenant" aria-label="Filter by tenant" value={req.tenantFilter()} onInput={(e) => req.setTenantFilter(e.currentTarget.value)} />
            </label>
            <label class="filter-field narrow">
              <span class="icon"><IconSearch /></span>
              <input placeholder="status code" aria-label="Filter by status code" value={req.statusFilter()} onInput={(e) => req.setStatusFilter(e.currentTarget.value)} />
            </label>
            <label class="checkbox field-inline" title="Slower than 5 s">
              <input type="checkbox" checked={req.slowOnly()} onChange={(e) => req.setSlowOnly(e.currentTarget.checked)} /> Slow
            </label>
          </div>
        </div>
        <div>
          <div class="table-wrap">
            <table class="data-table t-requests">
              {/* Column shares drive the fixed table layout: the wide free-text columns (route,
                  model) absorb the space, the rest stay at their natural size. The wallboard
                  hides columns by position, so the order here is part of that contract. */}
              <colgroup>
                <col /><col /><col /><col />
                <col /><col /><col />
                <col /><col /><col /><col /><col />
              </colgroup>
              <thead>
                <tr>
                  <th aria-label="Pin" />
                  <th>Time</th>
                  <th>Request ID</th>
                  <th>Route</th>
                  <th>Model</th>
                  <th>Cost center</th>
                  <th>Status</th>
                  <th class="num" title="Prompt → completion tokens">Tokens</th>
                  <th class="num" title="Input + output cost from the model's rate card">Cost</th>
                  <th class="num" title="Time to first token (streaming)">TTFT</th>
                  <th class="num" title="Completion tokens per second">tok/s</th>
                  <th class="num">Duration</th>
                </tr>
              </thead>
              <tbody>
                <For each={rows()}>
                  {(id) => {
                    const row = () => (req.byId[id] ?? {}) as RequestRowFields;
                    const expanded = () => req.expandedId() === id;
                    const pinned = () => req.pinnedIds().includes(id);
                    const inFlight = () => row().isInFlight === true;
                    const priced = () => row().pricingStatus === 'priced';
                    const toggle = () => req.setExpandedId(expanded() ? null : id);
                    return (
                      <>
                        <tr
                          class={`request-row ${requestRowClass(row())}`}
                          classList={{ 'row-enter': req.isNewRow(id), expanded: expanded(), 'is-pinned': pinned() }}
                          role="button"
                          tabIndex={0}
                          aria-expanded={expanded()}
                          onClick={toggle}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              toggle();
                            }
                          }}
                        >
                          <td class="cell-pin" onClick={(e) => e.stopPropagation()}>
                            <button
                              type="button"
                              class="icon-btn"
                              classList={{ 'is-on': pinned() }}
                              title={pinned() ? 'Unpin' : 'Pin to the top of the feed'}
                              aria-label="Pin request"
                              onClick={() => req.togglePin(id)}
                            >
                              <span class="icon"><IconPin /></span>
                            </button>
                          </td>
                          <td class="cell-time" title={formatTime(row().timestampUtc)}>{formatClock(row().timestampUtc)}</td>
                          <td class="cell-code" onClick={(e) => e.stopPropagation()}>
                            <span class="cell-code-inner">
                              <code title={String(row().requestId ?? id)}>{shortRequestId(row().requestId ?? id)}</code>
                              <button type="button" class="icon-btn" title="Copy request ID" aria-label="Copy request ID" onClick={() => void copyRequestId(String(row().requestId ?? id))}>
                                <span class="icon"><IconCopy /></span>
                              </button>
                            </span>
                          </td>
                          <td class="cell-route" title={row().path ?? ''}>
                            <Chip>{row().method ?? '—'}</Chip>
                            <span class="route-path">{row().path ?? ''}</span>
                          </td>
                          <td class="col-truncate" title={row().modelId ?? ''}>{row().modelId ?? '—'}</td>
                          <td class="col-truncate">
                            <span class="cc-tag" classList={{ 'is-empty': !row().costCenter }}>{row().costCenter || '—'}</span>
                          </td>
                          <td class="cell-status">
                            <span class="status-line">
                              <Show when={inFlight()}><span class="pulse-dot live" aria-hidden="true" /></Show>
                              <span class="status-code">{inFlight() ? '···' : String(row().statusCode ?? '—')}</span>
                            </span>
                            <Show when={inFlight() || row().errorCode}>
                              <span class="status-error" classList={{ live: inFlight(), error: !inFlight() }} title={inFlight() ? 'running' : String(row().errorCode)}>
                                {inFlight() ? 'running' : String(row().errorCode)}
                              </span>
                            </Show>
                          </td>
                          <td class="num" title={requestTokensTitle(row())}>{requestTokensText(row())}</td>
                          <td class={`num cost-cell ${requestCostClass(row())}`} title={pricingStatusLabel(row())}>{requestCostText(row())}</td>
                          <td class="num" title={row().isStreaming ? 'Time to first token' : 'Buffered response'}>
                            {row().timeToFirstTokenMs != null ? formatDurationMs(row().timeToFirstTokenMs) : inFlight() ? '…' : '—'}
                          </td>
                          <td class="num" title="Completion tokens per second">{tokensPerSecText(row())}</td>
                          <td class="num">
                            <DurationCell startedAt={row().timestampUtc} durationMs={row().durationMs} inFlight={inFlight()} />
                          </td>
                        </tr>
                        <Show when={expanded()}>
                          <tr class="request-detail-row">
                            <td colspan="12">
                              <dl class="request-detail-list">
                                <div><dt>Request ID</dt><dd><code>{String(row().requestId ?? id)}</code></dd></div>
                                <div><dt>Started</dt><dd>{formatTime(row().timestampUtc)}</dd></div>
                                <div><dt>Status</dt><dd>{inFlight() ? 'In progress' : String(row().statusCode ?? '—')}</dd></div>
                                <div><dt>Error code</dt><dd>{inFlight() ? 'running' : (row().errorCode ?? '—')}</dd></div>
                                <div><dt>Duration</dt><dd>{formatDurationMs(row().durationMs)}{inFlight() ? ' so far' : ''}</dd></div>
                                <div><dt>Tenant</dt><dd>{row().tenantId ?? '—'}</dd></div>
                                <div><dt>Cost center</dt><dd>{row().costCenter || '—'}</dd></div>
                                <div><dt>Streaming</dt><dd>{row().isStreaming ? 'Yes' : 'No'}</dd></div>
                              </dl>
                              <dl class="request-detail-list request-detail-usage">
                                <div><dt>Prompt tokens</dt><dd>{hasTokens(row()) ? formatNum(row().promptTokens ?? 0) : '—'}</dd></div>
                                <div><dt>Completion tokens</dt><dd>{hasTokens(row()) ? formatNum(row().completionTokens ?? 0) : '—'}</dd></div>
                                <div><dt>Total tokens</dt><dd>{hasTokens(row()) ? formatNum(row().totalTokens ?? 0) : '—'}</dd></div>
                                <div><dt>Output speed</dt><dd>{tokensPerSecText(row()) === '—' || inFlight() ? '—' : `${tokensPerSecText(row())} tok/s`}</dd></div>
                                <div><dt>Input cost</dt><dd class="cost-detail">{priced() ? formatRequestCost(row().inputCost, row().currency) : requestCostText(row())}</dd></div>
                                <div><dt>Output cost</dt><dd class="cost-detail">{priced() ? formatRequestCost(row().outputCost, row().currency) : requestCostText(row())}</dd></div>
                                <div><dt>Total cost</dt><dd class="cost-detail is-total">{priced() ? formatRequestCost(row().totalCost, row().currency) : requestCostText(row())}</dd></div>
                                <div><dt>Token source</dt><dd>{hasTokens(row()) ? tokenSourceLabel(row().tokenSource) : '—'}</dd></div>
                                <div class="span-2"><dt>Pricing</dt><dd>{pricingStatusLabel(row())}</dd></div>
                              </dl>
                            </td>
                          </tr>
                        </Show>
                      </>
                    );
                  }}
                </For>
              </tbody>
            </table>
          </div>
          <Show when={rows().length === 0}>
            <p class="hint">No requests match — traffic appears here as it arrives.</p>
          </Show>
        </div>
    </section>
  );
}
