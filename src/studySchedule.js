const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
// Higher priorities move forward in the queue while the actual deadline stays a hard cutoff.
const PRIORITY_LEAD_HOURS = { low: 0, medium: 6, high: 12, urgent: 24 };
const CATEGORIES = ['study', 'assignment', 'exam', 'course', 'meeting', 'personal', 'other'];
const STATUSES = ['pending', 'in_progress', 'completed', 'cancelled'];
const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?(?:Z|[+-]\d{2}:\d{2})$/;

function parseTimestamp(value) {
  if (typeof value !== 'string' || !ISO_TIMESTAMP.test(value)) return NaN;
  const day = value.slice(0, 10);
  const midnight = new Date(`${day}T00:00:00Z`);
  // Date.parse can normalize impossible dates such as February 30.
  if (!Number.isFinite(midnight.getTime()) || midnight.toISOString().slice(0, 10) !== day) return NaN;
  return Date.parse(value);
}

export function generateStudySchedule(events, now, version = 0) {
  if (!Array.isArray(events) || !Number.isSafeInteger(now) || !Number.isSafeInteger(version)
    || version < 0 || !Number.isFinite(new Date(now).getTime())
    || !Number.isFinite(new Date(Math.ceil(now / MINUTE) * MINUTE + 7 * DAY).getTime())) {
    return { sessions: [], unscheduled: [], error: 'Study schedule could not be generated. Refresh and try again.' };
  }
  const start = Math.ceil(now / MINUTE) * MINUTE;
  const end = start + 7 * DAY;

  const tasks = [];
  const busy = [];
  const ids = new Set();
  const invalidEvent = { sessions: [], unscheduled: [], error: 'Study schedule could not be generated. Check your calendar for invalid or duplicate entries.' };
  for (const event of events) {
    const props = event?.extendedProps;
    if (!props || typeof props !== 'object' || Array.isArray(props)) return invalidEvent;

    const { id, title } = event;
    const { category = 'other', status = 'pending', priority = 'medium', completed = false, busy: blocksTime = true } = props;
    if (!CATEGORIES.includes(category) || !STATUSES.includes(status) || typeof priority !== 'string'
      || !Object.hasOwn(PRIORITY_LEAD_HOURS, priority) || typeof completed !== 'boolean'
      || typeof blocksTime !== 'boolean') return invalidEvent;

    const isTask = category === 'assignment' || category === 'exam';
    if ((isTask || id !== undefined) && (typeof id !== 'string' || !id.trim() || ids.has(id))) return invalidEvent;
    if (isTask && (typeof title !== 'string' || !title.trim())) return invalidEvent;
    if (id !== undefined) ids.add(id);
    if (completed || status === 'completed' || status === 'cancelled' || !blocksTime) continue;

    const eventStart = parseTimestamp(event.start);
    const eventEnd = parseTimestamp(event.end);
    if (!Number.isFinite(eventStart) || !Number.isFinite(eventEnd) || eventEnd <= eventStart) return invalidEvent;
    if (eventEnd > start && eventStart < end) busy.push({ start: eventStart, end: eventEnd });

    if (isTask) {
      const deadline = parseTimestamp(props.deadline);
      if (!Number.isFinite(deadline)) return invalidEvent;
      if (deadline > end) continue;
      tasks.push({
        id, title, priority, deadline,
        type: category,
        duration: category === 'exam' ? 60 : 30,
        target: deadline - PRIORITY_LEAD_HOURS[priority] * 60 * MINUTE,
      });
    }
  }
  tasks.sort((a, b) => a.target - b.target || a.deadline - b.deadline || a.id.localeCompare(b.id));
  busy.sort((a, b) => a.start - b.start);
  const free = [];
  let cursor = start;
  for (const interval of busy) {
    if (interval.start > cursor) free.push({ start: cursor, end: interval.start });
    cursor = Math.max(cursor, interval.end);
  }
  if (cursor < end) free.push({ start: cursor, end });

  const sessions = [];
  const unscheduled = [];
  const gapEnds = new Map();
  for (const task of tasks) {
    const duration = task.duration * MINUTE;
    const gap = free.find((interval) => interval.start + duration <= Math.min(interval.end, task.deadline));
    if (gap) {
      sessions.push({ ...task, start: gap.start, end: gap.start + duration });
      gapEnds.set(task.id, gap.end);
      gap.start += duration;
    } else {
      unscheduled.push({ ...task, reason: task.deadline <= now ? 'Overdue' : 'No available slot before the deadline' });
    }
  }

  sessions.sort((a, b) => a.start - b.start);
  if (version > 0) {
    // Each alternative exchanges two same-priority sessions while keeping every task scheduled.
    const swaps = [];
    const previousByPriority = new Map();
    for (const [laterIndex, later] of sessions.entries()) {
      const earlierIndex = previousByPriority.get(later.priority);
      previousByPriority.set(later.priority, laterIndex);
      if (earlierIndex === undefined) continue;

      const earlier = sessions[earlierIndex];
      const contiguous = laterIndex === earlierIndex + 1 && earlier.end === later.start;
      const newLaterEnd = earlier.start + later.duration * MINUTE;
      const newEarlierStart = contiguous ? newLaterEnd : later.start;
      const newEarlierEnd = newEarlierStart + earlier.duration * MINUTE;
      const earlierSlotEnd = contiguous ? later.end : Math.min(
        gapEnds.get(earlier.id), sessions[earlierIndex + 1].start,
      );
      const laterSlotEnd = Math.min(gapEnds.get(later.id), sessions[laterIndex + 1]?.start ?? Infinity);

      if (newLaterEnd <= Math.min(earlierSlotEnd, later.deadline)
        && newEarlierEnd <= Math.min(laterSlotEnd, earlier.deadline)) {
        swaps.push({
          earlierIndex, laterIndex,
          first: { ...later, start: earlier.start, end: newLaterEnd },
          second: { ...earlier, start: newEarlierStart, end: newEarlierEnd },
        });
      }
    }

    const swap = swaps[(version % (swaps.length + 1)) - 1];
    if (swap) {
      sessions[swap.earlierIndex] = swap.first;
      sessions[swap.laterIndex] = swap.second;
    }
  }

  return { sessions, unscheduled };
}
