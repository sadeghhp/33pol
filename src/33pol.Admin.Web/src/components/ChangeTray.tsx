import { For, Show, createSignal } from 'solid-js';
import { Button, Drawer } from './primitives';
import { useChangesStore } from '../stores/changes';
import '../styles/change-tray.css';

/**
 * The one place every staged config edit is reviewed and saved. Saving runs the changes in
 * order and stops at the first failure; there is no transaction across endpoints, so after a
 * failure the tray says which changes went through and keeps the failed one with its error.
 */
export function ChangeTray() {
  const changes = useChangesStore();
  const [report, setReport] = createSignal('');

  const saveAll = async () => {
    setReport('');
    const total = changes.count();
    const result = await changes.saveAll();
    if (result.failed) {
      const n = result.saved.length;
      setReport(
        n > 0
          ? `${n} of ${total} change${total === 1 ? '' : 's'} saved. Saving stopped at the one below; nothing after it was sent.`
          : 'Nothing was saved. Saving stopped at the first change; nothing after it was sent.',
      );
    } else if (changes.count() === 0) {
      changes.closeTray();
    }
  };

  const close = () => {
    setReport('');
    changes.closeTray();
  };

  return (
    <Drawer open={changes.trayOpen()} title="Changes to review" onClose={close}>
      <div class="change-tray">
        <Show
          when={changes.count() > 0}
          fallback={<p class="change-tray-empty">Nothing is staged. Edits you make are listed here before they are saved.</p>}
        >
          <Show when={report()}>
            <p class="change-tray-report" role="status">{report()}</p>
          </Show>
          <ol class="change-tray-list" aria-label="Staged changes">
            <For each={changes.changes()}>
              {(c) => (
                <li class="change-tray-item" classList={{ failed: !!c.error }}>
                  <div class="change-tray-head">
                    <span class="tag">{c.area}</span>
                    <b class="change-tray-title">{c.title}</b>
                    <button
                      type="button"
                      class="change-tray-discard"
                      disabled={changes.saving()}
                      onClick={() => changes.discard(c.id)}
                      aria-label={`Discard ${c.title}`}
                    >
                      Discard
                    </button>
                  </div>
                  <p class="change-tray-effect">{c.effect}</p>
                  <Show when={c.before || c.after}>
                    <p class="change-tray-diff">
                      <span class="change-tray-before">{c.before || '—'}</span>
                      <span> → </span>
                      <span class="change-tray-after">{c.after || '—'}</span>
                    </p>
                  </Show>
                  <Show when={c.details?.length}>
                    <ul class="change-tray-details">
                      <For each={c.details}>{(d) => <li>{d}</li>}</For>
                    </ul>
                  </Show>
                  <Show when={c.error}>
                    <p class="field-error change-tray-error" role="alert">Not saved: {c.error}</p>
                  </Show>
                </li>
              )}
            </For>
          </ol>
          <div class="change-tray-actions">
            <Button variant="ghost" onClick={() => { setReport(''); changes.discardAll(); }} disabled={changes.saving()}>
              Discard all
            </Button>
            <Button onClick={() => void saveAll()} disabled={changes.saving()}>
              {changes.saving() ? 'Saving…' : `Save all (${changes.count()})`}
            </Button>
          </div>
        </Show>
      </div>
    </Drawer>
  );
}
