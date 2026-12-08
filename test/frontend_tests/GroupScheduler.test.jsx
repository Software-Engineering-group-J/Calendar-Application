// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import GroupScheduler from '../../src/GroupScheduler.jsx';
import { useGroupSchedule } from '../../src/groupStorage.js';

let schedule;
let failSave;
function Scheduler() {
  return <GroupScheduler {...useGroupSchedule('owner')} />;
}

beforeEach(() => {
  localStorage.clear();
  schedule = { participants: [], events: [], revision: 0 };
  failSave = false;
  vi.stubGlobal('fetch', vi.fn(async (_url, options) => {
    if (options.method === 'PUT') {
      if (failSave) throw new Error('Could not save');
      schedule = JSON.parse(options.body);
      schedule.revision += 1;
    }
    return { ok: true, status: 200, json: async () => schedule };
  }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function add(name) {
  await screen.findByLabelText('Participant name');
  fireEvent.change(screen.getByLabelText('Participant name'), { target: { value: name } });
  fireEvent.click(screen.getByRole('button', { name: 'Add participant' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Add participant' })).toBeEnabled());
}

function fill(title, start, end, names) {
  fireEvent.change(screen.getByLabelText('Event title'), { target: { value: title } });
  fireEvent.change(screen.getByLabelText('Start time'), { target: { value: start } });
  fireEvent.change(screen.getByLabelText('End time'), { target: { value: end } });
  const participants = screen.getByRole('group', { name: 'Participants for this event' });
  for (const name of names) fireEvent.click(within(participants).getByLabelText(name));
}

test('blocks a conflict in the third calendar, saves a compatible group, and restores it on reload', async () => {
  const view = render(<Scheduler />);
  for (const name of ['Alex', 'Sam', 'Jordan']) await add(name);
  fill('Jordan class', '2026-10-21T10:00', '2026-10-21T11:00', ['Jordan']);
  fireEvent.click(screen.getByRole('button', { name: 'Save busy event' }));
  await screen.findByRole('button', { name: 'Edit Jordan class' });
  fill('Group study', '2026-10-21T10:30', '2026-10-21T11:30', ['Alex', 'Sam', 'Jordan']);
  fireEvent.click(screen.getByRole('button', { name: 'Save group event' }));
  expect(screen.getByRole('alert')).toHaveTextContent('Time conflict for: Jordan');
  expect(screen.queryByRole('button', { name: 'Edit Group study' })).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Start time'), { target: { value: '2026-10-21T11:00' } });
  fireEvent.change(screen.getByLabelText('End time'), { target: { value: '2026-10-21T12:00' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save group event' }));
  expect(await screen.findByRole('status')).toHaveTextContent('All selected participants are available');
  expect(screen.getByText('Participants: Alex, Sam, Jordan')).toBeInTheDocument();
  view.unmount();
  render(<Scheduler />);
  fireEvent.click(await screen.findByRole('button', { name: 'Edit Group study' }));
  expect(screen.getByLabelText('Alex')).toBeChecked();
  expect(screen.getByLabelText('Sam')).toBeChecked();
  expect(screen.getByLabelText('Jordan')).toBeChecked();
  fireEvent.click(screen.getByRole('button', { name: 'Save group event' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Delete Group study' })).toBeEnabled());
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Delete Group study' }));
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Edit Group study' })).not.toBeInTheDocument());
});

test('rejects duplicate participants and reports a failed API save', async () => {
  render(<Scheduler />);
  await add('Alex');
  await add('alex');
  expect(screen.getByRole('alert')).toHaveTextContent('already exists');
  failSave = true;
  await add('Sam');
  expect(screen.getByRole('alert')).toHaveTextContent('Could not save');
  expect(screen.queryByRole('button', { name: 'Remove participant Sam' })).not.toBeInTheDocument();
});

test('blocks overlapping personal busy events but allows a free event and preserves its setting', async () => {
  render(<Scheduler />);
  await add('Alex');
  fill('Class', '2026-10-21T10:00', '2026-10-21T11:00', ['Alex']);
  fireEvent.click(screen.getByRole('button', { name: 'Save busy event' }));
  await screen.findByRole('button', { name: 'Edit Class' });
  fill('Optional workshop', '2026-10-21T10:30', '2026-10-21T12:00', ['Alex']);
  fireEvent.click(screen.getByRole('button', { name: 'Save busy event' }));
  expect(screen.getByRole('alert')).toHaveTextContent('Time conflict for: Alex');
  fireEvent.change(screen.getByLabelText('Show as'), { target: { value: 'free' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save free event' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Free event saved');
  fireEvent.click(screen.getByRole('button', { name: 'Edit Optional workshop' }));
  expect(screen.getByLabelText('Show as')).toHaveValue('free');
  fireEvent.change(screen.getByLabelText('Show as'), { target: { value: 'busy' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save busy event' }));
  expect(screen.getByRole('alert')).toHaveTextContent('Time conflict for: Alex');
});
