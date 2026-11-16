/** @vitest-environment jsdom */
import { createSignal } from 'solid-js';
import { fireEvent, render, screen } from '@solidjs/testing-library';
import { describe, expect, it, vi } from 'vitest';
import { Chip, Segmented, StatTile, Switch } from './index';

describe('Chip', () => {
  it('Chip_defaultsToNeutralTone', () => {
    render(() => <Chip>idle</Chip>);
    const chip = screen.getByText('idle');
    expect(chip.className).toContain('chip');
    expect(chip.className).toContain('chip-neutral');
    expect(chip.querySelector('.chip-dot')).toBeNull();
  });

  it('Chip_showsToneDotAndMono', () => {
    render(() => (
      <Chip tone="ok" dot mono title="state">
        Streaming
      </Chip>
    ));
    const chip = screen.getByTitle('state');
    expect(chip.className).toContain('chip-ok');
    expect(chip.className).toContain('chip-mono');
    expect(chip.querySelector('.chip-dot')).not.toBeNull();
    expect(chip.textContent).toBe('Streaming');
  });
});

describe('Segmented', () => {
  const options = [
    { value: '5m', label: '5m' },
    { value: '15m', label: '15m' },
    { value: '1h', label: '1h' },
  ] as const;

  it('Segmented_marksTheChosenOptionAndReportsChanges', () => {
    const onChange = vi.fn();
    render(() => {
      const [v, setV] = createSignal<string>('15m');
      return (
        <Segmented
          label="Time window"
          options={[...options]}
          value={v()}
          onChange={(next) => {
            onChange(next);
            setV(next);
          }}
        />
      );
    });
    expect(screen.getByRole('group', { name: 'Time window' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '15m' }).getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByRole('button', { name: '1h' }));
    expect(onChange).toHaveBeenCalledWith('1h');
    expect(screen.getByRole('button', { name: '1h' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: '15m' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('Segmented_doesNotReportTheOptionAlreadyChosen', () => {
    const onChange = vi.fn();
    render(() => <Segmented label="W" options={[...options]} value="5m" onChange={onChange} />);
    fireEvent.click(screen.getByRole('button', { name: '5m' }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it('Segmented_iconOnlyKeepsAnAccessibleName', () => {
    render(() => (
      <Segmented
        label="Theme"
        iconOnly
        options={[{ value: 'light', label: 'Light', icon: <svg /> }, { value: 'dark', label: 'Dark', icon: <svg /> }]}
        value="light"
        onChange={() => {}}
      />
    ));
    const dark = screen.getByRole('button', { name: 'Dark' });
    expect(dark.getAttribute('title')).toBe('Dark');
    expect(dark.textContent).toBe('');
  });
});

describe('Switch', () => {
  it('Switch_togglesThroughOnChange', () => {
    render(() => {
      const [on, setOn] = createSignal(false);
      return <Switch label="Enforce limits" hint="Off means count only" checked={on()} onChange={setOn} />;
    });
    const sw = screen.getByRole('switch', { name: /Enforce limits/ });
    expect(sw.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(sw);
    expect(sw.getAttribute('aria-checked')).toBe('true');
    expect(sw.className).toContain('on');
    expect(screen.getByText('Off means count only')).toBeTruthy();
  });

  it('Switch_hiddenLabelStillNamesIt', () => {
    render(() => <Switch label="Standby" hideLabel checked onChange={() => {}} />);
    expect(screen.getByRole('switch', { name: 'Standby' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByText('Standby')).toBeNull();
  });

  it('Switch_disabledDoesNotChange', () => {
    const onChange = vi.fn();
    render(() => <Switch label="Adaptive" disabled checked={false} onChange={onChange} />);
    fireEvent.click(screen.getByRole('switch', { name: /Adaptive/ }));
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe('StatTile', () => {
  it('StatTile_showsLabelValueAndTrend', () => {
    const { container } = render(() => <StatTile label="Requests / min" value="1,204" trend="+12%" trendTone="ok" />);
    expect(screen.getByText('Requests / min')).toBeTruthy();
    expect(screen.getByText('1,204').className).toBe('stat-tile-value');
    expect(screen.getByText('+12%').className).toContain('tone-ok');
    expect(container.querySelector('button')).toBeNull();
  });

  it('StatTile_withOnClickIsAButton', () => {
    const onClick = vi.fn();
    render(() => <StatTile label="Errors" value="3" onClick={onClick} />);
    fireEvent.click(screen.getByRole('button', { name: /Errors/ }));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});
