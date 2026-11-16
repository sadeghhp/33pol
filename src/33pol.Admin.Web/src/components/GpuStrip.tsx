import { For, Show } from 'solid-js';
import { A } from '@solidjs/router';
import { useSotun40 } from '../stores/sotun40Feed';
import { GPU_HEALTH } from './GpuCard';
import { Chip } from './primitives';

/** At or above this load a GPU is working, not just holding a model in memory. */
const BUSY_LOAD_PCT = 10;

/**
 * "GPUs right now" for Home (console redesign, phase 6): one bar per GPU, its height the load,
 * per host. Opens the GPUs tab of Models and GPUs. Renders nothing when 40sotun is not shown
 * (hub not deployed, or not an operator's key). Not mounted yet.
 */
export function GpuStrip() {
  const feed = useSotun40();
  const totals = () => feed.gpuTotals();
  // "In use" meant a model is loaded, which read against bars at 0% load as a contradiction; the
  // header now says both: loaded, and actually working.
  const busy = () => feed.gpuHosts().reduce((n, h) => n + h.cards.filter((c) => (c.loadPct ?? 0) >= BUSY_LOAD_PCT).length, 0);
  return (
    <Show when={feed.shown()}>
      <section class="card gpu-strip" aria-labelledby="gpu-strip-title">
        <header class="gpu-strip-head">
          <h2 id="gpu-strip-title">GPUs right now</h2>
          <Chip tone="info" title="Read from 40sotun, the GPU and model console">from 40sotun</Chip>
          <span class="spacer" />
          <Show when={totals().unhealthy > 0}>
            <Chip tone="bad">{totals().unhealthy} not answering</Chip>
          </Show>
          <span class="muted" title={`A GPU counts as busy at ${BUSY_LOAD_PCT}% load or more. Bar height is the load; hover a bar for its model.`}>
            {totals().cards - totals().idle} of {totals().cards} with a model loaded · {busy()} busy
          </span>
        </header>
        <For each={feed.gpuHosts()}>
          {(host) => (
            <div class="gpu-strip-host">
              <span class="gpu-strip-name">{host.host}</span>
              <div class="gpu-strip-bars">
                <For each={host.cards}>
                  {(c) => {
                    const tip = () =>
                      `${host.host} GPU ${c.index}: ${c.servers.map((s) => s.servedName).join(', ') || 'free'}, load ${c.loadPct ?? '—'}%, ${GPU_HEALTH[c.health].label}`;
                    return (
                      <A
                        class="gpu-strip-bar"
                        classList={{ 'is-bad': c.health === 'unhealthy', 'is-idle': c.health === 'idle' }}
                        href="/models-and-gpus?tab=gpus"
                        title={tip()}
                        aria-label={tip()}
                      >
                        <span style={{ height: `${Math.max(4, c.loadPct ?? 0)}%` }} />
                      </A>
                    );
                  }}
                </For>
              </div>
            </div>
          )}
        </For>
      </section>
    </Show>
  );
}
