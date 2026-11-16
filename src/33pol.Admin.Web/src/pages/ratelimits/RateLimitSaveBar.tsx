import { For, Show } from 'solid-js';
import { Button } from '../../components/primitives';
import { useChangesStore } from '../../stores/changes';
import { useRateLimitDrawersStore, useRateLimitsStore } from '../../stores/rateLimits';

/**
 * The sticky bar that appears while rate-limit edits are staged. The edits are one entry in the
 * shared change tray (the rate-limit PUT replaces the whole configuration); this bar lists them
 * with an undo each, and saving goes through the tray so every staged change is reviewed in one
 * place.
 */
export function RateLimitSaveBar() {
  const store = useRateLimitsStore();
  const drawers = useRateLimitDrawersStore();
  const changes = useChangesStore();
  const dirtyView = () => drawers.dirtyView();
  const others = () => changes.count() - (store.dirty() ? 1 : 0);

  return (
    <Show when={dirtyView().show}>
      <div class="rl-savebar" role="region" aria-label="Unsaved rate-limit changes">
        <Show when={drawers.reviewOpen()}>
          <div class="rl-review" id="rl-review">
            <ul class="rl-diff" aria-label="Unsaved changes">
              <For each={dirtyView().items}>
                {(item) => (
                  <li class="rl-diff-item">
                    <span class={item.kindCls}>{item.kind}</span>
                    <span class="rl-diff-what">
                      <b>{item.subject}</b>
                      <Show when={item.change}>
                        <span class="rl-diff-change">{item.change}</span>
                      </Show>
                    </span>
                    <Show when={store.editable()}>
                      <button type="button" class="rl-link rl-undo" onClick={() => drawers.undoDirtyChange(item.id)}>
                        Undo
                      </button>
                    </Show>
                  </li>
                )}
              </For>
            </ul>
          </div>
        </Show>
        <div class="rl-savebar-row">
          <span class="rl-dot accent" aria-hidden="true" />
          <div class="rl-savebar-text" role="status">
            <span>{dirtyView().countText}</span>
            <small>
              {dirtyView().detail}
              <Show when={others() > 0}>
                {` · and ${others()} other staged change${others() === 1 ? '' : 's'}`}
              </Show>
            </small>
          </div>
          <span class="spacer" />
          <Button variant="ghost" onClick={() => store.discard()} disabled={store.saving() || store.locked()}>
            Discard
          </Button>
          <Button
            variant="ghost"
            onClick={() => drawers.setReviewOpen(!drawers.reviewOpen())}
            disabled={store.saving()}
            aria-expanded={drawers.reviewOpen()}
            aria-controls="rl-review"
          >
            {drawers.reviewOpen() ? 'Hide edits' : 'Show edits'}
          </Button>
          <Button
            class="rl-primary"
            onClick={() => changes.openTray()}
            disabled={store.locked() || store.saving() || !store.dirty()}
          >
            {store.saving() ? 'Saving…' : 'Review and save'}
          </Button>
        </div>
      </div>
    </Show>
  );
}
