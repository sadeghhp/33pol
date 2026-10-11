import { Show } from 'solid-js';
import { closeDrawer, saveGrants, useKeyGrantsStore } from '../stores/keyGrants';
import { ModelMultiSelect } from './ModelMultiSelect';
import { Button, Drawer } from './primitives';

/** Which models one key may call. Opened with openKeyAccessDrawer, from any list of keys. */
export function KeyModelAccessDrawer() {
  const grants = useKeyGrantsStore();
  const removed = () => grants.choices().filter((c) => c.note === 'removed').length;

  return (
    <Drawer open={grants.drawerOpen()} title={`Model access — ${grants.keyLabel()}`} onClose={() => closeDrawer()}>
      <Show when={grants.loading()}><p class="loading-hint">Loading…</p></Show>
      <Show when={!grants.loading()}>
        <p class="hint">
          The models in service now. A stopped model is listed only while this key holds it.
        </p>
        <ModelMultiSelect
          choices={grants.choices()}
          selected={grants.selected()}
          onChange={(next) => grants.setSelected(next)}
        />
        <Show when={grants.selected().length === 0}>
          <p class="notice warn">With no model selected, this key is refused on every model that needs a key.</p>
        </Show>
        <Show when={removed() > 0}>
          <p class="hint">A model marked removed is no longer registered. Its grant is dropped when you save.</p>
        </Show>
        <Button onClick={() => void saveGrants()} disabled={grants.saving()}>{grants.saving() ? 'Saving…' : 'Save access'}</Button>
      </Show>
    </Drawer>
  );
}
