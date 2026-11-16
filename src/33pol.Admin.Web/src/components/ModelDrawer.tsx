import { For, Show } from 'solid-js';
import { Button, Drawer, Field, Select } from './primitives';
import { hasSeveralBackends, type ModelEditDraft } from '../domain/routingModels';
import {
  useRoutingModelsStore,
  saveModel,
  closeModelDrawer,
  stageModelDraft,
} from '../stores/routingModels';

export interface ModelDrawerProps {
  onSaved?: () => void;
  /**
   * When set, an edit of an existing model goes to the change tray through this instead of being
   * saved at once. Adding a model still saves at once.
   */
  stageEdit?: (draft: ModelEditDraft) => void;
}

export function ModelDrawer(props: ModelDrawerProps) {
  const store = useRoutingModelsStore();

  const updateDraft = (patch: Partial<ModelEditDraft>) => {
    store.setDraft({ ...store.draft(), ...patch });
  };
  const staging = () => !!props.stageEdit && store.draft()._existing;
  const save = () => {
    if (staging()) stageModelDraft(props.stageEdit!);
    else void saveModel(props.onSaved);
  };

  return (
    <Drawer
      open={store.drawerOpen()}
      title={store.draft()._existing ? 'Edit model' : 'Add model'}
      onClose={() => closeModelDrawer()}
    >
      <Show when={store.fieldError()}>
        <p class="hint error-text">{store.fieldError()}</p>
      </Show>
      <Field label="Model id">
        <input
          type="text"
          value={store.draft().id}
          disabled={store.draft()._existing}
          onInput={(e) => updateDraft({ id: e.currentTarget.value })}
          placeholder="provider/model-name"
        />
      </Field>
      <Show
        when={!hasSeveralBackends(store.draft())}
        fallback={
          <Field
            label="Backends"
            hint="This model is served by several backends. Their URL, context length and credential are changed one backend at a time, through the admin API; stop, start and test them in the model's details."
          >
            <ul class="backend-list">
              <For each={store.draft()._backends}>
                {(b) => (
                  <li>
                    <code>{b.name}</code>
                    <code title={b.url}>{b.url}</code>
                    <span>
                      {b.maxContextLength > 0 ? `${b.maxContextLength.toLocaleString()} tokens` : 'no context limit set'}
                      {b.state.toLowerCase() === 'stopped' ? ' · stopped' : ''}
                    </span>
                  </li>
                )}
              </For>
            </ul>
          </Field>
        }
      >
        <Field label="Upstream URL">
          <input
            type="url"
            value={store.draft().url}
            onInput={(e) => updateDraft({ url: e.currentTarget.value })}
            placeholder="http://host.docker.internal:8080"
          />
        </Field>
      </Show>
      <Field label="Model type">
        <Select
          value={store.draft().modelType}
          onChange={(v) => updateDraft({ modelType: v })}
          options={store.modelTypes().map((t) => ({ value: t.value, label: t.label }))}
        />
      </Field>
      <Field label="Aliases">
        <input
          type="text"
          value={store.draft().aliasesText}
          onInput={(e) => updateDraft({ aliasesText: e.currentTarget.value })}
          placeholder="alias1, alias2"
        />
      </Field>
      <Show when={!hasSeveralBackends(store.draft())}>
        <Field label="Max context">
          <input
            type="number"
            min={1}
            value={String(store.draft().maxContextLength)}
            onInput={(e) => updateDraft({ maxContextLength: Number(e.currentTarget.value) || 8192 })}
          />
        </Field>
      </Show>
      <label class="checkbox-row">
        <input
          type="checkbox"
          checked={store.draft().publicAccess}
          onChange={(e) => updateDraft({ publicAccess: e.currentTarget.checked })}
        />
        Public access (visible in /v1/models)
      </label>
      <Show when={!hasSeveralBackends(store.draft())}>
        <Field label="Upstream API key">
          <input
            type="password"
            value={store.draft().apiKey}
            onInput={(e) => updateDraft({ apiKey: e.currentTarget.value })}
            placeholder={store.draft().hasUpstreamCredential ? 'Leave blank to keep existing' : 'Optional'}
          />
        </Field>
        <Show when={store.draft().hasUpstreamCredential}>
          <label class="checkbox-row">
            <input
              type="checkbox"
              checked={store.draft().clearApiKey}
              onChange={(e) => updateDraft({ clearApiKey: e.currentTarget.checked })}
            />
            Remove stored credential
          </label>
        </Show>
      </Show>
      <Field label="Input price / 1M tokens">
        <input
          type="number"
          min={0}
          step="0.01"
          value={String(store.draft().inputPricePerMillion)}
          onInput={(e) => updateDraft({ inputPricePerMillion: e.currentTarget.value })}
        />
      </Field>
      <Field label="Output price / 1M tokens">
        <input
          type="number"
          min={0}
          step="0.01"
          value={String(store.draft().outputPricePerMillion)}
          onInput={(e) => updateDraft({ outputPricePerMillion: e.currentTarget.value })}
        />
      </Field>
      <div class="drawer-actions">
        <Button variant="secondary" onClick={() => closeModelDrawer()}>Cancel</Button>
        <Button
          variant="primary"
          disabled={store.saving()}
          onClick={save}
        >
          {store.saving() ? 'Saving…' : staging() ? 'Stage the edit' : 'Save'}
        </Button>
      </div>
    </Drawer>
  );
}
