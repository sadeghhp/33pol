import type { JSX } from 'solid-js';
import { Show } from 'solid-js';
import type { Tone } from './Chip';

export interface StatTileProps {
  label: string;
  value: JSX.Element;
  /** A line under the value, e.g. "+12% on the last hour". */
  trend?: JSX.Element;
  /** Colours the trend line; the value itself stays in the text colour. */
  trendTone?: Tone;
  /** A sparkline or bar under the trend. */
  children?: JSX.Element;
  /** Makes the whole tile a button, e.g. to open the page behind the number. */
  onClick?: () => void;
  class?: string;
  /** What the number counts, on hover. */
  title?: string;
}

/** One number with its name: a vital on Home, a figure on a tenant's summary. */
export function StatTile(props: StatTileProps) {
  const body = () => (
    <>
      <span class="stat-tile-label">{props.label}</span>
      <span class="stat-tile-value">{props.value}</span>
      <Show when={props.trend}>
        <span class={`stat-tile-trend tone-${props.trendTone ?? 'neutral'}`}>{props.trend}</span>
      </Show>
      {props.children}
    </>
  );
  return (
    <Show
      when={props.onClick}
      fallback={<div class={`stat-tile ${props.class ?? ''}`.trim()} title={props.title}>{body()}</div>}
    >
      <button type="button" class={`stat-tile is-actionable ${props.class ?? ''}`.trim()} title={props.title} onClick={() => props.onClick?.()}>
        {body()}
      </button>
    </Show>
  );
}
