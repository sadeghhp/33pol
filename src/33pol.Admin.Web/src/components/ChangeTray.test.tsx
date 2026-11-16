/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from '@solidjs/testing-library';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetChanges, useChangesStore } from '../stores/changes';
import { ChangeTray } from './ChangeTray';
import { ChangeTrayButton } from './ChangeTrayButton';

describe('ChangeTray', () => {
  const changes = useChangesStore();
  beforeEach(() => resetChanges());
  afterEach(() => {
    cleanup();
    resetChanges();
  });

  const stage = (id: string, apply: () => Promise<void> = async () => {}) =>
    changes.stage({ id, area: 'Area', title: `Title ${id}`, effect: `Effect ${id}.`, before: `old ${id}`, after: `new ${id}`, apply });

  it('buttonShowsTheCountAndOpensTheTray', () => {
    render(() => (
      <>
        <ChangeTrayButton />
        <ChangeTray />
      </>
    ));
    expect(screen.queryByText(/to review/)).toBeNull();
    stage('a');
    stage('b');
    fireEvent.click(screen.getByRole('button', { name: '2 changes to review' }));
    expect(changes.trayOpen()).toBe(true);
    expect(screen.getByText('Title a')).toBeTruthy();
    expect(screen.getByText('old b')).toBeTruthy();
    expect(screen.getByText('new b')).toBeTruthy();
  });

  it('reportsWhichChangesWentThroughAfterAFailure', async () => {
    stage('a');
    stage('b', async () => { throw new Error('nope'); });
    stage('c');
    changes.openTray();
    render(() => <ChangeTray />);
    fireEvent.click(screen.getByRole('button', { name: 'Save all (3)' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('nope'));
    expect(screen.getByRole('status').textContent).toContain('1 of 3 changes saved');
    expect(screen.queryByText('Title a')).toBeNull();
    expect(screen.getByText('Title c')).toBeTruthy();
  });

  it('closesAfterEverythingSaves', async () => {
    stage('a');
    changes.openTray();
    render(() => <ChangeTray />);
    fireEvent.click(screen.getByRole('button', { name: 'Save all (1)' }));
    await waitFor(() => expect(changes.trayOpen()).toBe(false));
  });

  it('discardAllEmptiesTheTray', () => {
    stage('a');
    stage('b');
    changes.openTray();
    render(() => <ChangeTray />);
    fireEvent.click(screen.getByRole('button', { name: 'Discard all' }));
    expect(changes.count()).toBe(0);
    expect(screen.getByText(/Nothing is staged/)).toBeTruthy();
  });
});
