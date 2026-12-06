import { expect, it } from 'vitest';
import { generateStudySchedule } from '../../src/studySchedule.js';

const now = Date.parse('2026-12-03T09:00:00Z');

function task(id, deadline, priority = 'medium', category = 'assignment') {
  return {
    id, title: id, start: deadline,
    end: new Date(Date.parse(deadline) + 60_000).toISOString(),
    extendedProps: { category, priority, deadline },
  };
}

it('uses both priority and deadline while fitting sessions into calendar gaps', () => {
  const busy = {
    start: '2026-12-03T09:00:00Z', end: '2026-12-03T11:00:00Z', extendedProps: {},
  };
  const free = {
    start: '2026-12-03T11:00:00Z', end: '2026-12-03T15:00:00Z', extendedProps: { busy: false },
  };
  const { sessions, unscheduled } = generateStudySchedule([
    busy, free,
    task('later-low', '2026-12-03T16:00:00Z', 'low'),
    task('later-urgent', '2026-12-03T17:00:00Z', 'urgent', 'exam'),
    task('earlier-low', '2026-12-03T14:00:00Z', 'low'),
    task('no-time', '2026-12-03T11:15:00Z'),
    task('overdue', '2026-12-03T08:00:00Z'),
  ], now);

  expect(sessions.map(({ id, start, end }) => [id, new Date(start).getUTCHours(), (end - start) / 60_000]))
    .toEqual([['later-urgent', 11, 60], ['earlier-low', 12, 30], ['later-low', 12, 30]]);
  expect(unscheduled.map(({ id, reason }) => [id, reason])).toEqual([
    ['overdue', 'Overdue'], ['no-time', 'No available slot before the deadline'],
  ]);
});

it('cycles through feasible swaps without moving a session past its deadline', () => {
  const events = [
    task('due-soon', '2026-12-03T09:30:00Z'),
    task('assignment', '2026-12-03T14:00:00Z'),
    task('exam', '2026-12-03T15:00:00Z', 'medium', 'exam'),
    task('later-assignment', '2026-12-03T16:00:00Z'),
  ];
  const orders = [
    ['due-soon', 'assignment', 'exam', 'later-assignment'],
    ['due-soon', 'exam', 'assignment', 'later-assignment'],
    ['due-soon', 'assignment', 'later-assignment', 'exam'],
  ];

  for (let version = 0; version <= orders.length; version += 1) {
    const { sessions, unscheduled } = generateStudySchedule(events, now, version);
    expect(sessions.map(({ id }) => id)).toEqual(orders[version % orders.length]);
    expect(unscheduled).toEqual([]);
    for (const [index, session] of sessions.entries()) {
      expect(session.end - session.start).toBe(session.duration * 60_000);
      expect(session.end).toBeLessThanOrEqual(session.deadline);
      if (index > 0) expect(session.start).toBeGreaterThanOrEqual(sessions[index - 1].end);
    }
  }
});
