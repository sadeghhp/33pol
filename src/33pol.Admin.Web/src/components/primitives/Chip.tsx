import type { JSX } from 'solid-js';
import { Show, splitProps } from 'solid-js';

export type Tone = 'neutral' | 'accent' | 'ok' | 'warn' | 'bad' | 'info';

export interface ChipProps extends JSX.HTMLAttributes<HTMLSpanElement> {
  tone?: Tone;
  /** A small dot in the chip's colour before the text, for a state such as "Streaming". */
  dot?: boolean;
  /** Monospace text, for a key prefix or an ID. */
  mono?: boolean;
}

/** A short label on a soft background: a state, a count or a name. */
export function Chip(props: ChipProps) {
  const [local, rest] = splitProps(props, ['tone', 'dot', 'mono', 'class', 'children']);
  const cls = () =>
    ['chip', `chip-${local.tone ?? 'neutral'}`, local.mono ? 'chip-mono' : '', local.class ?? '']
      .filter(Boolean)
      .join(' ');
  return (
    <span class={cls()} {...rest}>
      <Show when={local.dot}>
        <span class="chip-dot" aria-hidden="true" />
      </Show>
      {local.children}
    </span>
  );
}

/** The chip tone for a log level: error and critical are bad, warning is warn, the rest neutral. */
export function levelTone(level: string | null | undefined): Tone {
  const l = String(level ?? '').toLowerCase();
  if (l === 'critical' || l === 'error' || l === 'fatal') return 'bad';
  if (l === 'warning' || l === 'warn') return 'warn';
  return 'neutral';
}
