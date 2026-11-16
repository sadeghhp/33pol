import { For, Show, createSignal } from 'solid-js';
import { Button, Chip } from '../../components/primitives';
import { IconX } from '../../components/icons';
import {
  attentionHeadline,
  hasCriticalAttention,
  type AttentionAction,
  type HomeAttentionRow,
} from '../../domain/attention';
import { stageModelState } from '../../stores/modelsAndGpus';

const SOURCE_LABEL: Record<HomeAttentionRow['source'], string> = {
  gateway: 'gateway',
  drift: '40sotun',
  balance: 'provider credit',
};

/** What the source chip means, on hover: a bare "gateway" chip read as a category nobody explained. */
const SOURCE_TITLE: Record<HomeAttentionRow['source'], string> = {
  gateway: "Raised by the gateway's own checks",
  drift: 'Found by comparing the gateway with 40sotun, the GPU and model console',
  balance: "Read from a paid provider's balance",
};

/**
 * "N things need you" at the top of Home (console redesign, phase 6). Each row has one primary
 * and one secondary action (domain/attention.ts): open a page or drawer, open 40sotun in a new
 * tab, or stage a change in the tray. Dismiss hides a row for this browser session; the wallboard
 * shows every row and no buttons.
 */
export function HomeAttention(props: {
  rows: HomeAttentionRow[];
  wallboard: boolean;
  navigate: (path: string) => void;
  onDismiss: (key: string) => void;
}) {
  const [collapsed, setCollapsed] = createSignal(false);

  const run = (row: HomeAttentionRow, action: AttentionAction) => {
    switch (action.kind) {
      case 'go':
        props.navigate(action.path);
        break;
      case 'external':
        window.open(action.href, '_blank', 'noopener');
        break;
      case 'stage-model-start':
        stageModelState(action.modelId, 'start');
        break;
      case 'dismiss':
        props.onDismiss(row.key);
        break;
    }
  };

  return (
    <section
      class="card home-attention"
      classList={{ 'is-critical': hasCriticalAttention(props.rows), 'is-clear': props.rows.length === 0 }}
      aria-labelledby="home-attention-title"
    >
      <header class="home-attention-head">
        <h2 id="home-attention-title">{attentionHeadline(props.rows.length)}</h2>
        <Show when={props.rows.length > 0 && !props.wallboard}>
          <button type="button" class="link-btn" onClick={() => setCollapsed((v) => !v)}>
            {collapsed() ? 'Show' : 'Hide'}
          </button>
        </Show>
      </header>
      <Show when={props.rows.length === 0}>
        <p class="muted">The gateway, the GPUs and provider credit look fine.</p>
      </Show>
      <Show when={props.rows.length > 0 && (!collapsed() || props.wallboard)}>
        <ul class="attention-list home-attention-list">
          <For each={props.rows}>
            {(row) => (
              <li class={row.cls} data-attention={row.key}>
                <span class="home-attention-dot" aria-hidden="true" />
                <div class="attention-body">
                  <strong>{String(row.title ?? row.code ?? 'Notice')}</strong>
                  <span class="attention-detail">{String(row.message ?? row.detail ?? '')}</span>
                </div>
                <Chip
                  tone={row.severity === 'critical' ? 'bad' : row.severity === 'warning' ? 'warn' : 'info'}
                  title={SOURCE_TITLE[row.source]}
                >
                  {SOURCE_LABEL[row.source]}
                </Chip>
                <Show when={!props.wallboard}>
                  <div class="attention-actions">
                    <Button size="sm" onClick={() => run(row, row.primary)}>{row.primary.label}</Button>
                    <Button variant="secondary" size="sm" onClick={() => run(row, row.secondary)}>
                      {row.secondary.label}
                    </Button>
                    <Show when={row.primary.kind !== 'dismiss' && row.secondary.kind !== 'dismiss'}>
                      <button
                        type="button"
                        class="icon-btn"
                        title="Dismiss for this session"
                        aria-label={`Dismiss ${String(row.title ?? row.code ?? 'notice')}`}
                        onClick={() => props.onDismiss(row.key)}
                      >
                        <span class="icon"><IconX /></span>
                      </button>
                    </Show>
                  </div>
                </Show>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </section>
  );
}
