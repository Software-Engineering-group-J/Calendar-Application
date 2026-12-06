import { useMemo, useState } from 'react';
import { generateStudySchedule } from './studySchedule.js';

const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

export default function StudySchedule({ events, localEvents, saving, onComplete }) {
  const [now, setNow] = useState(() => Date.now());
  const [version, setVersion] = useState(0);
  const { sessions, unscheduled, error } = useMemo(
    () => generateStudySchedule([...events, ...localEvents], now, version),
    [events, localEvents, now, version],
  );

  function renderItem(item) {
    return (
      <li key={item.id}>
        <div>
          {item.start !== undefined && (
            <p className="study-time">{dateTime.formatRange(item.start, item.end)}</p>
          )}
          <h3>{item.title}</h3>
          <p className="study-details">
            {item.type === 'exam' ? 'Exam prep' : 'Assignment'} · {item.priority} priority · Due{' '}
            <time dateTime={new Date(item.deadline).toISOString()}>{dateTime.format(item.deadline)}</time>
          </p>
          {item.reason && <p className="study-reason">{item.reason}</p>}
        </div>
        <button type="button" disabled={saving} onClick={async () => {
          if (await onComplete(item.id)) setNow(Date.now());
        }}
          aria-label={`Mark ${item.title} complete`}>
          Mark complete
        </button>
      </li>
    );
  }

  return (
    <>
      <p>Upcoming assignments and exams due within 7 days. The plan reserves 30 minutes for each assignment and 60 minutes for each exam.</p>
      <button type="button" onClick={() => {
        setNow(Date.now());
        setVersion((previous) => previous + 1);
      }}>Refresh schedule</button>
      {error ? <p role="alert">{error}</p> : sessions.length > 0 ? (
        <ol className="study-timeline" aria-label="Study sessions">{sessions.map(renderItem)}</ol>
      ) : (
        <p>{unscheduled.length ? 'No study sessions fit before their deadlines.' : 'No unfinished assignments or exams due in the next 7 days.'}</p>
      )}
      {unscheduled.length > 0 && (
        <>
          <h3>Unscheduled items</h3>
          <ul className="study-timeline">{unscheduled.map(renderItem)}</ul>
        </>
      )}
    </>
  );
}
