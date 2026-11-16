import { For, Show } from 'solid-js';
import type { GpuCard as GpuCardData, GpuCardHealth } from '../domain/gpuCards';
import { Chip, type Tone } from './primitives';
import '../styles/gpus.css';

export const GPU_HEALTH: Record<GpuCardHealth, { tone: Tone; label: string }> = {
  healthy: { tone: 'ok', label: 'healthy' },
  unhealthy: { tone: 'bad', label: 'not answering' },
  idle: { tone: 'neutral', label: 'free' },
  unknown: { tone: 'info', label: 'unknown' },
};

const pct = (v: number | null) => (v === null ? '—' : `${v}%`);
const gib = (mib: number | null) => (mib === null ? '—' : `${(mib / 1024).toFixed(mib >= 10240 ? 0 : 1)} GiB`);

/** One GPU, as 40sotun last read it: load, memory, temperature, the model servers on it and whether they answer. */
export function GpuCard(props: { card: GpuCardData }) {
  const c = () => props.card;
  const health = () => GPU_HEALTH[c().health];
  return (
    <div
      class="gpu-card"
      classList={{ 'is-idle': c().health === 'idle', 'is-bad': c().health === 'unhealthy', 'is-stale': c().stale }}
      data-gpu={`${c().host}:${c().index}`}
    >
      <div class="gpu-card-head">
        <b>GPU {c().index}</b>
        <span class="gpu-card-name" title={c().name}>{c().name}</span>
        <span class="spacer" />
        <span class="muted">{c().temperatureC === null ? '' : `${c().temperatureC} °C`}</span>
      </div>
      <div class="gpu-meter">
        <span class="gpu-meter-label">Load</span>
        <div class="bar" role="meter" aria-label={`GPU ${c().index} load`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={c().loadPct ?? 0}>
          <span style={{ width: `${c().loadPct ?? 0}%` }} />
        </div>
        <span class="gpu-meter-value">{pct(c().loadPct)}</span>
      </div>
      <div class="gpu-meter">
        <span class="gpu-meter-label">Memory</span>
        <div class="bar bar-info" role="meter" aria-label={`GPU ${c().index} memory`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={c().memoryPct ?? 0}>
          <span style={{ width: `${c().memoryPct ?? 0}%` }} />
        </div>
        <span class="gpu-meter-value" title={`${gib(c().memoryUsedMiB)} of ${gib(c().memoryTotalMiB)}`}>{pct(c().memoryPct)}</span>
      </div>
      <Show when={c().servers.length > 0} fallback={<p class="gpu-card-free">No model server</p>}>
        <ul class="gpu-card-servers">
          <For each={c().servers}>
            {(s) => (
              <li title={s.error || (s.inventoryName ? `inventory: ${s.inventoryName}` : 'not in the inventory')}>
                <code>{s.servedName}</code>
                <Show when={s.healthy === false}><Chip tone="bad">not answering</Chip></Show>
                <Show when={s.healthy === null}><Chip tone="info">unknown</Chip></Show>
                <Show when={!s.inventoryName}><Chip tone="warn">by hand</Chip></Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
      <Show when={c().wantedBy.length > 0}>
        <p class="gpu-card-note">Wanted by {c().wantedBy.join(', ')}, not running</p>
      </Show>
      <Show when={c().otherProcesses > 0}>
        <p class="gpu-card-note">{c().otherProcesses} other {c().otherProcesses === 1 ? 'process' : 'processes'}</p>
      </Show>
      <div class="gpu-card-foot">
        <Chip tone={health().tone} dot>{c().stale ? 'last reading' : health().label}</Chip>
      </div>
    </div>
  );
}
