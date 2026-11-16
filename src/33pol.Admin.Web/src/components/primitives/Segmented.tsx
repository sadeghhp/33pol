import type { JSX } from 'solid-js';
import { For } from 'solid-js';

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  /** Shown before the label; with `iconOnly` the label becomes the accessible name and tooltip. */
  icon?: JSX.Element;
}

export interface SegmentedProps<T extends string> {
  options: SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  /** Names the group for screen readers, e.g. "Time window". */
  label: string;
  iconOnly?: boolean;
  /** Greys every button out, e.g. while the data the choice applies to is missing. */
  disabled?: boolean;
  class?: string;
}

/** A row of mutually exclusive buttons: a time window, a view, a theme. */
export function Segmented<T extends string>(props: SegmentedProps<T>) {
  return (
    <div class={`segmented ${props.class ?? ''}`.trim()} role="group" aria-label={props.label}>
      <For each={props.options}>
        {(opt) => {
          const on = () => props.value === opt.value;
          return (
            <button
              type="button"
              class={on() ? 'on' : ''}
              aria-pressed={on()}
              disabled={props.disabled}
              aria-label={props.iconOnly ? opt.label : undefined}
              title={props.iconOnly ? opt.label : undefined}
              onClick={() => {
                if (!on()) props.onChange(opt.value);
              }}
            >
              {opt.icon}
              {props.iconOnly ? null : <span>{opt.label}</span>}
            </button>
          );
        }}
      </For>
    </div>
  );
}
