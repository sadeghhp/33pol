import { For, Show, createMemo, createSignal, onMount } from 'solid-js';
import { Button, Field, Select } from '../../components/primitives';
import { IconCheck, IconX } from '../../components/icons';
import type { AccessCheckResult } from '../../domain/keyGrants';
import { explainAccessCheck, type RefusalExplanation } from '../../domain/refusalCheck';
import { keyDisplayName, keyStatusOf } from '../../domain/tenantKeys';
import { apiClient } from '../../stores/auth';
import { activateKeysPage, tenantHeaders, useKeysStore } from '../../stores/keys';
import { useModelOptions } from '../../stores/modelOptions';
import { useProvidersStore } from '../../stores/providers';

/**
 * "Why was a request refused?" on Home (console redesign, phase 6): pick a key and a model, ask
 * the gateway (`GET /admin/api/access/check`), and read every check in words with a button to the
 * screen where it is changed. Nothing is changed from here.
 */
export function RefusalCheck(props: { navigate: (path: string) => void }) {
  const keys = useKeysStore();
  const models = useModelOptions();
  const providers = useProvidersStore();
  const [keyId, setKeyId] = createSignal('');
  const [model, setModel] = createSignal('');
  const [busy, setBusy] = createSignal(false);
  const [error, setError] = createSignal('');
  const [answer, setAnswer] = createSignal<RefusalExplanation | null>(null);

  onMount(() => {
    activateKeysPage();
    void models.load();
  });

  const keyOptions = createMemo(() => [
    { value: '', label: 'Pick a key' },
    ...keys
      .allRows()
      .filter((r) => keyStatusOf(r) !== 'archived')
      .map((r) => {
        const tenant = String(r.tenantSlug || r.tenantName || '');
        const status = keyStatusOf(r);
        return {
          value: String(r.id ?? ''),
          label: `${keyDisplayName(r)}${tenant ? ` · ${tenant}` : ''}${status !== 'active' ? ` (${status})` : ''}`,
        };
      })
      .sort((a, b) => a.label.localeCompare(b.label)),
  ]);
  const providerNames = createMemo(() =>
    Object.fromEntries(providers.providers().map((p) => [p.provider, p.displayName])),
  );

  const check = async () => {
    const row = keys.keyById(keyId());
    const name = model().trim();
    if (!row || !name) return;
    setBusy(true);
    setError('');
    setAnswer(null);
    try {
      const result = await apiClient.apiJson<AccessCheckResult>(
        `/admin/api/access/check?keyId=${encodeURIComponent(keyId())}&model=${encodeURIComponent(name)}`,
        { headers: tenantHeaders(row.tenantId) },
      );
      if (!result) throw new Error('The gateway gave no answer.');
      setAnswer(
        explainAccessCheck(
          result,
          { id: keyId(), tenantId: String(row.tenantId ?? ''), name: keyDisplayName(row), status: keyStatusOf(row) },
          name,
          providerNames(),
        ),
      );
    } catch (e) {
      setError((e as { message?: string })?.message || 'The gateway did not answer the check.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <section class="card home-refusal" aria-labelledby="home-refusal-title">
      <header class="home-card-head">
        <div>
          <span class="eyebrow">Access</span>
          <h3 id="home-refusal-title">Why was a request refused?</h3>
        </div>
      </header>
      <form
        class="home-refusal-form"
        onSubmit={(e) => {
          e.preventDefault();
          void check();
        }}
      >
        <Field label="Key" for="home-refusal-key">
          <Select id="home-refusal-key" options={keyOptions()} value={keyId()} onChange={setKeyId} aria-label="Key" />
        </Field>
        <Field label="Model" for="home-refusal-model">
          <input
            id="home-refusal-model"
            list="home-refusal-models"
            placeholder="model id"
            aria-label="Model"
            value={model()}
            onInput={(e) => setModel(e.currentTarget.value)}
          />
          <datalist id="home-refusal-models">
            <For each={models.modelIds()}>{(id) => <option value={id} />}</For>
          </datalist>
        </Field>
        <Button type="submit" disabled={busy() || !keyId() || !model().trim()}>
          {busy() ? 'Checking…' : 'Check'}
        </Button>
      </form>
      <Show when={error()}>
        <p class="notice error" role="alert">{error()}</p>
      </Show>
      <Show when={answer()}>
        {(a) => (
          <div class="home-refusal-answer" classList={{ 'is-allowed': a().allowed, 'is-refused': !a().allowed }}>
            <p class="home-refusal-headline" role="status">{a().headline}</p>
            <ol class="home-refusal-steps">
              <For each={a().steps}>
                {(step) => (
                  <li class={`home-refusal-step is-${step.state}`}>
                    <span class="icon" aria-hidden="true">
                      {step.state === 'pass' ? <IconCheck /> : step.state === 'fail' ? <IconX /> : '·'}
                    </span>
                    <div class="home-refusal-step-body">
                      <span>{step.label}</span>
                      <span class="muted">
                        {step.state === 'pass' ? 'Passed' : step.state === 'fail' ? step.why || 'Refused here' : 'Not reached'}
                      </span>
                    </div>
                    <Button
                      variant={step.state === 'fail' ? 'primary' : 'ghost'}
                      size="sm"
                      onClick={() => props.navigate(step.fix.path)}
                    >
                      {step.fix.label}
                    </Button>
                  </li>
                )}
              </For>
            </ol>
          </div>
        )}
      </Show>
    </section>
  );
}
