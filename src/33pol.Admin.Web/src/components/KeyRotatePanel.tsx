import { For, Show, createEffect, createSignal, on } from 'solid-js';
import { Button, Field } from './primitives';
import { formatTime } from '../domain/format';
import {
  EMPTY_TARGET_DRAFT,
  draftFromTarget,
  loadSecretStoreStatus,
  loadSecretTarget,
  removeSecretTarget,
  rotateKey,
  saveSecretTarget,
  type RotationResult,
  type SecretStoreStatus,
  type SecretTarget,
  type SecretTargetDraft,
} from '../stores/keyRotation';
import { verifyConnection } from '../stores/auth';
import { isSignedInKey } from '../stores/session';

/**
 * Rotates one key: shows where its value lives in Infisical, lets an operator set that, and
 * replaces the key with a successor whose value is written there. The old key keeps working for
 * the grace window so callers can pick up the new value from Infisical. Shown inside the key
 * drawer; while a new secret is on screen and not yet acknowledged, `onLock(true)` keeps the drawer
 * from closing.
 */
export function KeyRotatePanel(props: { row: Record<string, unknown> | null; onClose: () => void; onLock?: (locked: boolean) => void }) {
  const [status, setStatus] = createSignal<SecretStoreStatus | null>(null);
  const [target, setTarget] = createSignal<SecretTarget | null>(null);
  const [draft, setDraft] = createSignal<SecretTargetDraft>({ ...EMPTY_TARGET_DRAFT });
  const [grace, setGrace] = createSignal('24');
  const [skipStore, setSkipStore] = createSignal(false);
  const [busy, setBusy] = createSignal(false);
  const [result, setResult] = createSignal<RotationResult | null>(null);
  const [secretAck, setSecretAck] = createSignal(false);
  // Set after rotating the key the console is signed in with: whether it now signs in with the new one.
  const [switched, setSwitched] = createSignal<boolean | null>(null);

  const keyId = () => String(props.row?.id ?? '');
  const prefix = () => String(props.row?.keyPrefix ?? '');

  createEffect(
    on(keyId, async (id) => {
      setResult(null);
      setSwitched(null);
      setSecretAck(false);
      setSkipStore(false);
      setTarget(null);
      setDraft({ ...EMPTY_TARGET_DRAFT });
      if (!id) return;
      const [s, t] = await Promise.all([loadSecretStoreStatus(), loadSecretTarget(id)]);
      setStatus(s);
      setGrace(String(s?.defaultGraceHours ?? 24));
      setTarget(t);
      setDraft(draftFromTarget(t));
    }),
  );

  const graceHours = () => Number(grace());
  const graceValid = () => grace().trim() !== '' && Number.isFinite(graceHours()) && graceHours() >= 0;
  // The gateway refuses this one (`self_action`): the key would revoke itself mid-request.
  const selfNoGrace = () => graceValid() && graceHours() === 0 && isSignedInKey(keyId());
  const willPush = () => !!target() && !skipStore() && status()?.configured === true;
  const mustAck = () => !!result()?.newKeySecret && !secretAck();
  createEffect(() => props.onLock?.(mustAck()));

  const close = () => {
    if (mustAck()) return;
    props.onClose();
  };

  const save = async () => {
    setBusy(true);
    try {
      const saved = await saveSecretTarget(keyId(), draft());
      setTarget(saved);
      if (saved) setDraft(draftFromTarget(saved));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    try {
      await removeSecretTarget(keyId());
      setTarget(null);
      setDraft({ ...EMPTY_TARGET_DRAFT });
    } finally {
      setBusy(false);
    }
  };

  const rotate = async () => {
    if (!graceValid()) return;
    setBusy(true);
    try {
      const mine = isSignedInKey(keyId());
      const r = await rotateKey(keyId(), { graceHours: graceHours(), skipSecretStore: skipStore() });
      setResult(r);
      // The console was signed in with the old key, which stops working now or after the grace
      // window: sign it in with the successor, so rotating your own key never locks you out.
      // Without the value on screen (written to Infisical only) the console cannot switch, and says so.
      if (mine && r) {
        setSwitched(r.newKeySecret ? await verifyConnection(r.newKeySecret).catch(() => false) : false);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div class="kd-rotate">
      <Show
        when={!result()}
        fallback={
          <div class="rotate-result">
            <p class="notice" classList={{ warn: !result()!.secretStoreUpdated }} role="status">
              <strong>Rotated.</strong> New key <code>{result()!.newKeyPrefix}</code>.{' '}
              <Show when={result()!.secretStoreUpdated} fallback={<>The new value was <strong>not</strong> written to Infisical.</>}>
                Written to Infisical at <code>{result()!.secretLocation}</code> and read back.
              </Show>
            </p>
            <p>
              Old key <code>{result()!.oldKeyPrefix}</code>{' '}
              {result()!.oldKeyRevoked ? 'was revoked now.' : <>keeps working until {formatTime(result()!.oldKeyValidUntil)}.</>}
            </p>
            <Show when={switched() !== null}>
              <p class="notice" classList={{ warn: switched() === false }} role="status">
                {switched()
                  ? 'This console was signed in with the old key; it now signs in with the new one.'
                  : 'This console is still signed in with the old key. Sign in with the new key (Change key in the top bar) before the old one stops working.'}
              </p>
            </Show>
            <p class="field-hint">
              Copied to the new key: {result()!.copied.modelGrants} model grant(s), {result()!.copied.providerSettings} provider
              setting(s), {result()!.copied.rateLimitRules} rate-limit rule(s).
            </p>
            <Show when={result()!.warnings.length > 0}>
              <ul class="notice warn">
                <For each={result()!.warnings}>{(w) => <li>{w}</li>}</For>
              </ul>
            </Show>
            <Show when={result()!.newKeySecret}>
              <p class="notice warn"><strong>Copy now — this secret is shown only once.</strong></p>
              <code class="secret-display">{result()!.newKeySecret}</code>
              <Button onClick={() => navigator.clipboard?.writeText(result()!.newKeySecret ?? '')}>Copy secret</Button>
              <label class="checkbox-label">
                <input type="checkbox" checked={secretAck()} onChange={(e) => setSecretAck(e.currentTarget.checked)} />
                I have saved this secret
              </label>
            </Show>
            <Button onClick={close} disabled={mustAck()}>Done</Button>
          </div>
        }
      >
        <p class="hint">Key: <code>{prefix()}</code>{props.row?.label ? <> — {String(props.row.label)}</> : null}</p>

        <h3 class="rotate-title">Infisical secret</h3>
        <Show
          when={status()?.configured}
          fallback={
            <p class="notice warn" role="status">
              Infisical is not configured on this gateway (<code>Gateway:Infisical</code>). Rotation will show you the new
              value once instead of writing it.
            </p>
          }
        >
          <p class="field-hint">
            {status()?.siteUrl}
            <Show when={target()?.lastPushedAt}> · last written {formatTime(target()!.lastPushedAt!)} ({target()!.lastPushedKeyPrefix})</Show>
          </p>
          <Field label="Project id" hint={status()?.defaultProjectId ? `Blank uses ${status()!.defaultProjectId}` : undefined}>
            <input value={draft().projectId} onInput={(e) => setDraft((d) => ({ ...d, projectId: e.currentTarget.value }))} placeholder={status()?.defaultProjectId ?? ''} />
          </Field>
          <Field label="Environment" hint={status()?.defaultEnvironment ? `Blank uses ${status()!.defaultEnvironment}` : undefined}>
            <input value={draft().environment} onInput={(e) => setDraft((d) => ({ ...d, environment: e.currentTarget.value }))} placeholder={status()?.defaultEnvironment ?? 'prod'} />
          </Field>
          <Field label="Folder path">
            <input value={draft().secretPath} onInput={(e) => setDraft((d) => ({ ...d, secretPath: e.currentTarget.value }))} placeholder="/" />
          </Field>
          <Field label="Secret name">
            <input value={draft().secretName} onInput={(e) => setDraft((d) => ({ ...d, secretName: e.currentTarget.value }))} placeholder="e.g. GATEWAY_API_KEY" />
          </Field>
          <div class="modal-actions">
            <Show when={target()}>
              <Button variant="secondary" onClick={remove} disabled={busy()}>Remove target</Button>
            </Show>
            <Button variant="secondary" onClick={save} disabled={busy() || !draft().secretName.trim()}>Save target</Button>
          </div>
        </Show>

        <h3 class="rotate-title">Rotate</h3>
        <Field label="Grace window (hours)" hint="How long the old key keeps working. 0 revokes it now — use that for a leaked key.">
          <input type="number" min="0" step="1" value={grace()} onInput={(e) => setGrace(e.currentTarget.value)} />
        </Field>
        <Show when={target() && status()?.configured}>
          <label class="checkbox-label">
            <input type="checkbox" checked={skipStore()} onChange={(e) => setSkipStore(e.currentTarget.checked)} />
            Don't write to Infisical; show me the new value instead
          </label>
        </Show>
        <p class="field-hint">
          <Show when={willPush()} fallback="The new value will be shown once. Put it where your callers read it.">
            The new value goes to Infisical only; callers pick it up on their next sync or restart.
          </Show>{' '}
          Model grants, provider access and per-key rate limits are copied to the new key.
        </p>
        <Show when={graceValid() && graceHours() === 0 && !selfNoGrace()}>
          <p class="notice warn" role="status">The old key stops working immediately. Callers fail until they have the new value.</p>
        </Show>
        <Show when={selfNoGrace()}>
          <p class="notice warn" role="status">
            This console is signed in with this key, and the gateway does not rotate a key with no grace window from
            itself. Give it a grace window (the console then signs in with the new key), or use another admin key.
          </p>
        </Show>
        <Show when={isSignedInKey(keyId()) && !selfNoGrace()}>
          <p class="hint">This console is signed in with this key; after the rotation it signs in with the new one.</p>
        </Show>
        <Button
          variant={graceHours() === 0 ? 'danger' : 'primary'}
          onClick={rotate}
          disabled={busy() || !graceValid() || selfNoGrace()}
        >
          Rotate key
        </Button>
      </Show>
    </div>
  );
}
