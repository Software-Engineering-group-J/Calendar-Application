import { describe, expect, it } from 'vitest';
import { generateStudySchedule } from '../src/studySchedule.js';

const now = Date.parse('2026-12-03T09:00:00Z');
const assignment = {
  id: 'assignment-1',
  title: 'Read chapter',
  start: '2026-12-03T14:00:00Z',
  end: '2026-12-03T14:01:00Z',
  extendedProps: { category: 'assignment', deadline: '2026-12-03T14:00:00Z' },
};

describe('CWE-20 schedule generation input validation', () => {
  it.each([
    [null, now, 0],
    [[], '1760000000000', 0],
    [[], NaN, 0],
    [[], now, -1],
    [[], now, 1.5],
  ])('rejects invalid schedule arguments', (events, time, version) => {
    expect(generateStudySchedule(events, time, version)).toMatchObject({
      sessions: [], unscheduled: [], error: expect.any(String),
    });
  });

  it.each([
    null,
    { ...assignment, id: 42 },
    { ...assignment, title: ' ' },
    { ...assignment, extendedProps: null },
    { ...assignment, extendedProps: { ...assignment.extendedProps, priority: 'constructor' } },
    { ...assignment, extendedProps: { ...assignment.extendedProps, completed: 'false' } },
    { ...assignment, extendedProps: { ...assignment.extendedProps, deadline: '2026-02-30T14:00:00Z' } },
    { ...assignment, extendedProps: { ...assignment.extendedProps, deadline: '2026-12-03T14:00:00' } },
  ])('rejects malformed calendar records', (event) => {
    expect(generateStudySchedule([event], now)).toHaveProperty('error');
  });

  it('rejects duplicate IDs and reversed busy intervals before planning', () => {
    expect(generateStudySchedule([assignment, assignment], now)).toHaveProperty('error');
    const busy = { start: '2026-12-03T10:00:00Z', end: '2026-12-03T09:00:00Z', extendedProps: {} };
    expect(generateStudySchedule([assignment, busy], now)).toMatchObject({
      sessions: [], unscheduled: [], error: expect.any(String),
    });
  });

  it('accepts timezone offsets and defaults omitted priority to medium', () => {
    const busy = { start: '2026-12-03T03:00:00-06:00', end: '2026-12-03T04:00:00-06:00', extendedProps: {} };
    const result = generateStudySchedule([assignment, busy], now);
    expect(result).not.toHaveProperty('error');
    expect(result.sessions).toMatchObject([{
      id: assignment.id, priority: 'medium', start: Date.parse('2026-12-03T10:00:00Z'),
    }]);
  });
});
