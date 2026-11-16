import { Show } from 'solid-js';
import { useChangesStore } from '../stores/changes';

/**
 * The top-bar entry to the change tray: "N changes to review". Shows only while something is
 * staged. Mount it once in the shell next to `<ChangeTray />`.
 */
export function ChangeTrayButton() {
  const changes = useChangesStore();
  return (
    <Show when={changes.count() > 0}>
      <button
        type="button"
        class="change-tray-button"
        aria-haspopup="dialog"
        aria-expanded={changes.trayOpen()}
        onClick={() => changes.openTray()}
      >
        <span class="change-tray-dot" aria-hidden="true" />
        {changes.count()} change{changes.count() === 1 ? '' : 's'} to review
      </button>
    </Show>
  );
}
