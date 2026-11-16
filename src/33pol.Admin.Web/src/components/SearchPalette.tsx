import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from 'solid-js';
import { Portal } from 'solid-js/web';
import { useNavigate } from '@solidjs/router';
import { IconSearch } from './icons';
import { setInertBackground, trapFocus } from './primitives/focusTrap';
import type { HostGpus } from '../domain/gpuCards';
import {
  KIND_LABELS,
  buildSearchIndex,
  moveActive,
  searchIndex,
  type SearchEntry,
} from '../domain/search';
import { loadTenants, useTenantsStore } from '../stores/tenants';
import { loadKeys, useKeysStore } from '../stores/keys';
import { useRoutingStore } from '../stores/routing';
import { loadProviders, useProvidersStore } from '../stores/providers';
import { useSettingsStore } from '../stores/settings';
import { sotun40Client, useSotun40 } from '../stores/sotun40Feed';
import { isTenantAdmin, useSession } from '../stores/session';
import '../styles/search.css';

const [open, setOpen] = createSignal(false);

/** Opens the search palette (the top-bar button, Ctrl K, `/`). */
export function openSearchPalette(): void {
  setOpen(true);
}

export function closeSearchPalette(): void {
  setOpen(false);
}

export const searchPaletteOpen = open;

/** While mounted (the palette is open), polls 40sotun so the GPUs are in the index. Renders nothing. */
function GpuFeed(props: { onHosts: (hosts: HostGpus[]) => void }) {
  const feed = useSotun40();
  createEffect(() => props.onHosts(feed.shown() ? feed.gpuHosts() : []));
  return null;
}

/**
 * The search palette (console redesign, phase 7). The index is built from what the stores hold;
 * the first open reads what is missing (tenants, keys, models, providers) once. Results open the
 * drawer of what was found through the page's address (`?key=`, `?model=`, `?provider=`).
 */
export function SearchPalette() {
  const navigate = useNavigate();
  const session = useSession();
  const tenants = useTenantsStore();
  const keys = useKeysStore();
  const routing = useRoutingStore();
  const providers = useProvidersStore();
  const settings = useSettingsStore();

  const [query, setQuery] = createSignal('');
  const [active, setActive] = createSignal(0);
  const [gpuHosts, setGpuHosts] = createSignal<HostGpus[]>([]);
  let inputRef: HTMLInputElement | undefined;
  let panelRef: HTMLDivElement | undefined;
  let listRef: HTMLUListElement | undefined;
  let previousFocus: HTMLElement | null = null;

  const tenantAdmin = () => isTenantAdmin();

  /** Reads what the index needs and no store holds yet. Each load is a no-op when fresh. */
  const loadSources = () => {
    void loadKeys();
    if (tenantAdmin()) return;
    if (!tenants.loaded()) void loadTenants();
    void routing.loadModels();
    if (!providers.loaded() && !providers.loading()) void loadProviders();
  };

  const index = createMemo(() =>
    buildSearchIndex({
      tenantAdmin: tenantAdmin(),
      ownTenantId: session()?.tenantId || undefined,
      tenants: tenants.tenants(),
      keys: keys.allRows(),
      models: routing.allModels(),
      providers: providers.providers(),
      gpuHosts: gpuHosts(),
    }),
  );
  const results = createMemo(() => searchIndex(index(), query(), { canSearchLogs: !tenantAdmin() }));

  // A new query highlights its best match.
  createEffect(on(query, () => setActive(results().length > 0 ? 0 : -1)));

  createEffect(
    on(open, (isOpen, wasOpen) => {
      if (isOpen) {
        previousFocus = document.activeElement as HTMLElement | null;
        setQuery('');
        setActive(0);
        loadSources();
        // Until focus reaches the input (next frame), keys land outside the panel: Escape is
        // caught on the document so a quick Esc still closes it.
        document.addEventListener('keydown', escapeBeforeFocus, true);
        requestAnimationFrame(() => {
          // Closed again before this frame: leave the page as it is.
          if (!open()) return;
          setInertBackground(true, panelRef);
          inputRef?.focus();
        });
      } else if (wasOpen) {
        document.removeEventListener('keydown', escapeBeforeFocus, true);
        setInertBackground(false);
        if (previousFocus?.isConnected) previousFocus.focus?.();
        previousFocus = null;
      }
    }),
  );

  const choose = (entry: SearchEntry) => {
    setOpen(false);
    if (entry.settingsTab) settings.setSubTab(entry.settingsTab);
    navigate(entry.path);
  };

  const scrollActiveIntoView = () => {
    const el = listRef?.querySelector<HTMLElement>(`[data-index="${active()}"]`);
    el?.scrollIntoView?.({ block: 'nearest' });
  };

  /** Escape pressed while the palette is open but before its own handler can see it. */
  function escapeBeforeFocus(e: KeyboardEvent) {
    if (e.key !== 'Escape' || !open()) return;
    if (panelRef?.contains(e.target as Node)) return; // the panel's own handler takes it
    e.preventDefault();
    e.stopPropagation();
    setOpen(false);
  }

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((i) => moveActive(i, e.key === 'ArrowDown' ? 1 : -1, results().length));
      scrollActiveIntoView();
      return;
    }
    if (e.key === 'Home' && e.ctrlKey) {
      e.preventDefault();
      setActive(results().length ? 0 : -1);
      scrollActiveIntoView();
      return;
    }
    if (e.key === 'Enter') {
      const hit = results()[active()];
      if (hit) {
        e.preventDefault();
        choose(hit.entry);
      }
      return;
    }
    if (panelRef) trapFocus(panelRef, e);
  };

  onCleanup(() => {
    document.removeEventListener('keydown', escapeBeforeFocus, true);
    if (open()) setInertBackground(false);
  });

  const optionId = (i: number) => `search-option-${i}`;

  return (
    <Show when={open()}>
      <Show when={!tenantAdmin() && sotun40Client.shown()}>
        <GpuFeed onHosts={setGpuHosts} />
      </Show>
      <Portal>
        <div class="modal-backdrop search-backdrop" role="presentation" onClick={(e) => e.target === e.currentTarget && setOpen(false)}>
          <div
            class="search-palette"
            role="dialog"
            aria-modal="true"
            aria-label="Search the console"
            ref={panelRef}
            onKeyDown={onKeyDown}
          >
            <div class="search-input-row">
              <span class="icon"><IconSearch /></span>
              <input
                ref={inputRef}
                id="search-palette-input"
                type="text"
                role="combobox"
                aria-expanded="true"
                aria-controls="search-palette-list"
                aria-autocomplete="list"
                aria-activedescendant={active() >= 0 && results()[active()] ? optionId(active()) : undefined}
                placeholder={
                  tenantAdmin()
                    ? 'Find a key, a page or an action'
                    : 'Find a key, tenant, model, provider, GPU, setting or request ID'
                }
                value={query()}
                onInput={(e) => setQuery(e.currentTarget.value)}
                autocomplete="off"
                spellcheck={false}
              />
              <kbd class="kbd">Esc</kbd>
            </div>
            <ul class="search-results" id="search-palette-list" role="listbox" aria-label="Results" ref={listRef}>
              <For each={results()}>
                {(r, i) => (
                  <li
                    id={optionId(i())}
                    data-index={i()}
                    role="option"
                    aria-selected={active() === i()}
                    class="search-result"
                    classList={{ active: active() === i() }}
                    data-kind={r.entry.kind}
                    onMouseMove={() => active() !== i() && setActive(i())}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => choose(r.entry)}
                  >
                    <span class={`search-kind kind-${r.entry.kind}`}>{KIND_LABELS[r.entry.kind]}</span>
                    <span class="search-text">
                      <span class="search-title">{r.entry.title}</span>
                      <Show when={r.entry.subtitle}>
                        <span class="search-sub">{r.entry.subtitle}</span>
                      </Show>
                    </span>
                  </li>
                )}
              </For>
            </ul>
            <Show when={results().length === 0}>
              <p class="search-empty" role="status">
                Nothing matches “{query().trim()}”.
                <Show when={keys.phase() === 'loading' || tenants.loading() || providers.loading()}> Still reading the lists…</Show>
              </p>
            </Show>
            <footer class="search-foot">
              <span><kbd class="kbd">↑</kbd> <kbd class="kbd">↓</kbd> move</span>
              <span><kbd class="kbd">Enter</kbd> open</span>
              <span><kbd class="kbd">Esc</kbd> close</span>
            </footer>
          </div>
        </div>
      </Portal>
    </Show>
  );
}

/** Whether another dialog or drawer is open: the shortcut then leaves it alone. */
export function otherModalOpen(): boolean {
  return Array.from(document.querySelectorAll('[aria-modal="true"]')).some((el) => !el.classList.contains('search-palette'));
}
