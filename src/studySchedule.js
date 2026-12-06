const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
// Higher priorities move forward in the queue while the actual deadline stays a hard cutoff.
const PRIORITY_LEAD_HOURS = { low: 0, medium: 6, high: 12, urgent: 24 };

export function generateStudySchedule(events, now, version = 0) {
  const start = Math.ceil(now / MINUTE) * MINUTE;
  const end = start + 7 * DAY;
  const active = events.filter(({ extendedProps }) =>
    !extendedProps.completed && !['completed', 'cancelled'].includes(extendedProps.status)
    && extendedProps.busy !== false
  );
  const tasks = active
    .filter(({ extendedProps }) => ['assignment', 'exam'].includes(extendedProps.category))
    .map(({ id, title, extendedProps }) => {
      const deadline = Date.parse(extendedProps.deadline);
      const priority = extendedProps.priority || 'medium';
      return {
        id, title, priority, deadline,
        type: extendedProps.category,
        duration: extendedProps.category === 'exam' ? 60 : 30,
        target: deadline - (PRIORITY_LEAD_HOURS[priority] ?? PRIORITY_LEAD_HOURS.medium) * 60 * MINUTE,
      };
    })
    .filter(({ deadline }) => Number.isFinite(deadline) && deadline <= end)
    .sort((a, b) => a.target - b.target || a.deadline - b.deadline || a.id.localeCompare(b.id));

  const busy = active
    .map((event) => ({ start: Date.parse(event.start), end: Date.parse(event.end) }))
    .filter((interval) => interval.end > start && interval.start < end && interval.end > interval.start)
    .sort((a, b) => a.start - b.start);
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
