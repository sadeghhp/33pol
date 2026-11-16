import { Show } from 'solid-js';

export interface SwitchProps {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** Accessible name; also shown beside the switch unless `hideLabel`. */
  label: string;
  /** One line under the label saying what "on" means. */
  hint?: string;
  hideLabel?: boolean;
  disabled?: boolean;
  id?: string;
}

/** An on/off setting that takes effect as a whole, such as "Enforce limits". */
export function Switch(props: SwitchProps) {
  return (
    <label class="switch-row" classList={{ 'is-disabled': !!props.disabled }}>
      <button
        type="button"
        role="switch"
        id={props.id}
        class="switch"
        classList={{ on: props.checked }}
        aria-checked={props.checked}
        aria-label={props.hideLabel ? props.label : undefined}
        disabled={props.disabled}
        onClick={() => props.onChange(!props.checked)}
      />
      <Show when={!props.hideLabel}>
        <span class="switch-text">
          <span class="switch-label">{props.label}</span>
          <Show when={props.hint}>
            <span class="switch-hint">{props.hint}</span>
          </Show>
        </span>
      </Show>
    </label>
  );
}
