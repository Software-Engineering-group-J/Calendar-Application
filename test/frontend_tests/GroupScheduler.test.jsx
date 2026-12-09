// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
  vi.stubGlobal('fetch', vi.fn(async (url, options) => {
    if (url.startsWith('/api/group-schedule/members?')) {
      const query = new URL(url, window.location.origin).searchParams.get('q').toLowerCase();
      const matches = ['Alex', 'Sam', 'Jordan'].filter((name) => name.toLowerCase().startsWith(query));
      return { ok: true, status: 200, json: async () => matches.map((name) => ({ id: name.toLowerCase(), name })) };
    }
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
  const picker = await screen.findByRole('combobox', { name: 'Participants for this event' });
  fireEvent.change(picker, { target: { value: name } });
  fireEvent.click(await screen.findByRole('option', { name: new RegExp(`^${name}$`, 'i') }));
}

function setTime(label, value) {
  const [date, time] = value.split('T');
  const [hour, minute] = time.split(':');
  fireEvent.change(screen.getByLabelText(`${label} date`), { target: { value: date } });
  fireEvent.change(screen.getByLabelText(`${label} hour`), { target: { value: String(Number(hour) % 12 || 12) } });
  fireEvent.change(screen.getByLabelText(`${label} minute`), { target: { value: minute } });
  fireEvent.change(screen.getByLabelText(`${label} AM or PM`), { target: { value: Number(hour) < 12 ? 'AM' : 'PM' } });
}

async function fill(title, start, end, names) {
  fireEvent.change(await screen.findByLabelText('Event title'), { target: { value: title } });
  setTime('Start', start);
  setTime('End', end);
  for (const name of names) await add(name);
}

test('blocks a conflict in the third calendar and saves a compatible group', async () => {
  render(<Scheduler />);
  await fill('Jordan class', '2026-10-21T10:00', '2026-10-21T11:00', ['Jordan']);
  fireEvent.click(screen.getByRole('button', { name: 'Save busy event' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Busy event saved');
  await fill('Group study', '2026-10-21T10:30', '2026-10-21T11:30', ['Alex', 'Sam', 'Jordan']);
  fireEvent.click(screen.getByRole('button', { name: 'Save group event' }));
  expect(screen.getByRole('alert')).toHaveTextContent('Time conflict for: Jordan');
  expect(schedule.events.map((event) => event.title)).toEqual(['Jordan class']);
  setTime('Start', '2026-10-21T11:00');
  setTime('End', '2026-10-21T12:00');
  fireEvent.click(screen.getByRole('button', { name: 'Save group event' }));
  expect(await screen.findByRole('status')).toHaveTextContent('All selected participants are available');
  expect(schedule.events[1]).toMatchObject({ title: 'Group study', participantIds: ['alex', 'sam', 'jordan'] });
  expect(screen.queryByRole('heading', { name: 'Saved schedule' })).not.toBeInTheDocument();
});

test('adds by keyboard, hides duplicates, and allows a removed account to be added again', async () => {
  render(<Scheduler />);
  const picker = await screen.findByRole('combobox', { name: 'Participants for this event' });
  fireEvent.change(picker, { target: { value: 'Al' } });
  await screen.findByRole('option', { name: 'Alex' });
  fireEvent.keyDown(picker, { key: 'ArrowDown' });
  fireEvent.keyDown(picker, { key: 'Enter' });
  expect(screen.getByRole('button', { name: 'Remove Alex from event' })).toBeInTheDocument();
  fireEvent.change(picker, { target: { value: 'Al' } });
  expect(await screen.findByText('Matching accounts are already added.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Remove Alex from event' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Alex' }));
  expect(screen.getByRole('button', { name: 'Remove Alex from event' })).toBeInTheDocument();
  expect(schedule.participants).toEqual([]);
});

test('keeps participant selections when saving fails', async () => {
  render(<Scheduler />);
  await screen.findByLabelText('Event title');
  await fill('Workshop', '2026-10-21T10:00', '2026-10-21T11:00', ['Sam']);
  failSave = true;
  fireEvent.click(screen.getByRole('button', { name: 'Save busy event' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Could not save');
  expect(screen.getByRole('button', { name: 'Remove Sam from event' })).toBeInTheDocument();
  expect(schedule.events).toEqual([]);
});

test('blocks overlapping personal busy events but allows a free event and preserves its setting', async () => {
  render(<Scheduler />);
  await screen.findByLabelText('Event title');
  await fill('Class', '2026-10-21T10:00', '2026-10-21T11:00', ['Alex']);
  fireEvent.click(screen.getByRole('button', { name: 'Save busy event' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Busy event saved');
  await fill('Optional workshop', '2026-10-21T10:30', '2026-10-21T12:00', ['Alex']);
  fireEvent.click(screen.getByRole('button', { name: 'Save busy event' }));
  expect(screen.getByRole('alert')).toHaveTextContent('Time conflict for: Alex');
  fireEvent.change(screen.getByLabelText('Show as'), { target: { value: 'free' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save free event' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Free event saved');
  expect(schedule.events[1]).toMatchObject({ title: 'Optional workshop', busy: false });
});
