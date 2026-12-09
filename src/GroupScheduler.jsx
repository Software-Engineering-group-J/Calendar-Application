import { useEffect, useState } from 'react';
import { compareCalendars, isCalendarAvailable } from './groupEvents.js';
import './GroupScheduler.css';
import { searchScheduleMembers } from './api.js';

function blankForm() {
  return { title: '', start: '', end: '', participantIds: [], busy: true };
}

function eventForm(event) {
  if (!event) return blankForm();
  function localTime(value) {
    const date = new Date(value);
    return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }
  return { ...event, busy: event.busy !== false, start: localTime(event.start), end: localTime(event.end) };
}

const hours = Array.from({ length: 12 }, (_, index) => index + 1);
const minutes = Array.from({ length: 60 }, (_, index) => String(index).padStart(2, '0'));

function EventTime({ label, value, onChange, defaultHour }) {
  const [date, time] = value.split('T');
  const [hour, minute] = time ? time.split(':') : [defaultHour, '00'];
  const hour24 = Number(hour);
  const period = hour24 >= 12 ? 'PM' : 'AM';
  const hour12 = hour24 % 12 || 12;

  function update(nextDate, nextHour, nextMinute, nextPeriod) {
    const nextHour24 = Number(nextHour) % 12 + (nextPeriod === 'PM' ? 12 : 0);
    onChange(`${nextDate}T${String(nextHour24).padStart(2, '0')}:${nextMinute}`);
  }

  return (
    <fieldset className="group-time">
      <legend>{label} time</legend>
      <input type="date" aria-label={`${label} date`} value={date} required
        onChange={(e) => update(e.target.value, hour12, minute, period)} />
      <div className="group-clock">
        <select aria-label={`${label} hour`} value={hour12}
          onChange={(e) => update(date, e.target.value, minute, period)}>
          {hours.map((option) => <option key={option}>{option}</option>)}
        </select>
        <span aria-hidden="true">:</span>
        <select aria-label={`${label} minute`} value={minute}
          onChange={(e) => update(date, hour12, e.target.value, period)}>
          {minutes.map((option) => <option key={option}>{option}</option>)}
        </select>
        <select aria-label={`${label} AM or PM`} value={period}
          onChange={(e) => update(date, hour12, minute, e.target.value)}>
          <option>AM</option>
          <option>PM</option>
        </select>
      </div>
    </fieldset>
  );
}

export default function GroupScheduler({ data, error: loadError, save, event, onClose, onViewEvent }) {
  const editingId = event?.id;
  const [saving, setSaving] = useState(false);
  const [name, setName] = useState('');
  const [member, setMember] = useState(null);
  const [search, setSearch] = useState(null);
  const [pendingParticipants, setPendingParticipants] = useState([]);
  const [form, setForm] = useState(() => eventForm(event));
  const [savedEvent, setSavedEvent] = useState(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const query = name.trim();
  useEffect(() => {
    if (member || query.length < 2) return;
    let active = true;
    const timer = window.setTimeout(async () => {
      try {
        const matches = await searchScheduleMembers(query);
        if (active) setSearch({ query, matches });
      } catch (err) {
        if (active) setSearch({ query, error: err.message });
      }
    }, 200);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [query, member]);

  async function persist(updated, saveEventId) {
    setSaving(true);
    try {
      await save(updated, saveEventId);
      setError('');
      return true;
    } catch (error) {
      setError(error.message || 'Could not save the group schedule.');
      return false;
    } finally {
      setSaving(false);
    }
  }

  if (!data) return <p role={loadError ? 'alert' : 'status'}>{loadError || 'Loading group schedule…'}</p>;

  const pendingIds = new Set(pendingParticipants.map((participant) => participant.id));
  const participants = [
    ...data.participants.filter((participant) => !pendingIds.has(participant.id)),
    ...pendingParticipants,
  ];

  async function addParticipant(e) {
    e.preventDefault();
    setMessage('');
    if (!member) {
      setError('Choose a StudySync account from the suggestions.');
      return;
    }
    if (participants.some((participant) => participant.accountId === member.id)) {
      setError('That participant already exists.');
      return;
    }
    const legacy = participants.find((participant) =>
      !participant.accountId && participant.name.trim().toLowerCase() === member.name.toLowerCase());
    const linked = { id: legacy?.id ?? member.id, name: member.name, accountId: member.id };
    if (editingId) {
      setPendingParticipants((previous) => [...previous, linked]);
      setForm((previous) => ({
        ...previous,
        participantIds: previous.participantIds.includes(linked.id)
          ? previous.participantIds : [...previous.participantIds, linked.id],
      }));
      setError('');
    } else {
      const updated = legacy
        ? participants.map((participant) => participant.id === legacy.id ? linked : participant)
        : [...participants, linked];
      if (!(await persist({ ...data, participants: updated }))) return;
      setMessage(`${member.name} ${legacy ? 'linked' : 'added'}.`);
    }
    setName('');
    setMember(null);
    setSearch(null);
  }

  function toggleParticipant(id) {
    setMessage('');
    setForm((previous) => ({ ...previous, participantIds: previous.participantIds.includes(id)
      ? previous.participantIds.filter((value) => value !== id) : [...previous.participantIds, id] }));
  }

  function resetForm() {
    setForm(blankForm());
    setSavedEvent(null);
  }

  async function saveEvent(e) {
    e.preventDefault();
    setMessage('');
    setError('');
    setSavedEvent(null);
    if (!form.title.trim() || !form.participantIds.length) {
      setError('Enter a title and select at least one participant.'); return;
    }
    const start = new Date(form.start);
    const end = new Date(form.end);
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime()) || end <= start) {
      setError('Choose valid times with the end after the start.'); return;
    }
    const candidate = { id: editingId || crypto.randomUUID(), title: form.title.trim(),
      start: start.toISOString(), end: end.toISOString(), participantIds: form.participantIds, busy: form.busy };
    const users = participants.filter((p) => form.participantIds.includes(p.id)).map((p) => ({
      ...p, events: data.events.filter((event) => event.id !== editingId && event.participantIds.includes(p.id)),
    }));
    if (users.length !== form.participantIds.length || users.some((user) => !user.accountId)) {
      setError('Choose verified StudySync accounts for everyone in the event.');
      return;
    }
    const compatible = users.length >= 2
      ? compareCalendars({ event: candidate, users })
      : isCalendarAvailable(candidate, users[0].events);
    if (!compatible) {
      const conflicts = users.filter((user) => !isCalendarAvailable(candidate, user.events));
      setError(`Time conflict for: ${conflicts.map((p) => p.name).join(', ')}. Choose another time.`);
      return;
    }
    const addedParticipants = pendingParticipants.filter((participant) => form.participantIds.includes(participant.id));
    const addedIds = new Set(addedParticipants.map((participant) => participant.id));
    const savedParticipants = [
      ...data.participants.filter((participant) => !addedIds.has(participant.id)),
      ...addedParticipants,
    ];
    if (await persist({ ...data, participants: savedParticipants, events: editingId
      ? data.events.map((event) => event.id === editingId ? candidate : event)
      : [...data.events, candidate] }, candidate.id)) {
      if (editingId) {
        onClose();
        return;
      }
      resetForm();
      setSavedEvent(candidate);
      setMessage(!candidate.busy ? 'Free event saved. This event does not block availability.'
        : users.length >= 2 ? 'Group event saved. All selected participants are available.' : 'Busy event saved.');
    }
  }

  async function deleteEvent() {
    if (!window.confirm(`Delete "${event.title}" from the schedule?`)) return;
    if (await persist({ ...data, events: data.events.filter((item) => item.id !== editingId) })) onClose();
  }

  async function removeParticipant(participant) {
    if (data.events.some((event) => event.participantIds.includes(participant.id))) {
      setError('Remove this participant from their events before removing them.'); return;
    }
    if (await persist({ ...data, participants: data.participants.filter((p) => p.id !== participant.id) })) {
      setForm((previous) => ({ ...previous, participantIds: previous.participantIds.filter((id) => id !== participant.id) }));
      setMessage(`${participant.name} removed.`);
    }
  }

  const participantSearch = (
    <form onSubmit={addParticipant}>
      <label htmlFor="participant-name">Participant name</label>
      <p>Type at least two characters of a StudySync username and select an account.</p>
      <input id="participant-name" value={name} maxLength={100} autoComplete="off" onChange={(e) => {
        setName(e.target.value);
        setMember(null);
        setSearch(null);
      }} required />
      {!member && query.length >= 2 && (
        <div aria-label="StudySync account suggestions">
          {search?.query !== query ? <p>Searching…</p> : search.error ? <p role="alert">{search.error}</p> :
            search.matches.length === 0 ? <p>No matching accounts.</p> : (
              <ul className="group-suggestions">{search.matches.map((match) => (
                <li key={match.id}>
                  <button type="button" className="group-secondary" onClick={() => {
                    setMember(match);
                    setName(match.name);
                    setError('');
                  }}>{match.name}</button>
                </li>
              ))}</ul>
            )}
        </div>
      )}
      <button type="submit" disabled={saving || !member}>{editingId ? 'Add to event' : 'Add participant'}</button>
    </form>
  );

  return (
    <section className={`group-scheduler${editingId ? ' group-editor' : ''}`} aria-labelledby="group-heading">
      <h2 id="group-heading">{editingId ? 'Edit group schedule event' : 'Group scheduling'}</h2>
      {error && <p role="alert" className="group-error">{error}</p>}
      {message && <p role="status" className="group-success">{message}</p>}
      {savedEvent && onViewEvent && <button type="button" className="group-secondary" onClick={() => onViewEvent(savedEvent)}
        aria-label={`View ${savedEvent.title} on calendar`}>View on calendar</button>}
      <div className="group-columns">
        {!editingId && <div className="group-roster">
          <h3>Participants</h3>
          {participantSearch}
          <ul className="group-roster-list">{data.participants.map((p) => <li key={p.id}><span>{p.name}{!p.accountId && ' (unlinked)'}</span>
            <button type="button" className="group-secondary" disabled={saving} onClick={() => removeParticipant(p)} aria-label={`Remove participant ${p.name}`}>Remove</button>
          </li>)}</ul>
        </div>}
        <div>
          {editingId ? (
            <details className="group-edit-search">
              <summary>Find and add a participant</summary>
              {participantSearch}
            </details>
          ) : <h3>Schedule an event</h3>}
          <form onSubmit={saveEvent}>
            <label htmlFor="group-title">Event title</label>
            <input id="group-title" value={form.title} maxLength={200} required onChange={(e) => setForm({ ...form, title: e.target.value })} />
            <div className="group-times">
              <EventTime label="Start" value={form.start} defaultHour="09"
                onChange={(start) => setForm((previous) => ({ ...previous, start }))} />
              <EventTime label="End" value={form.end} defaultHour="10"
                onChange={(end) => setForm((previous) => ({ ...previous, end }))} />
            </div>
            <label htmlFor="event-availability">Show as</label>
            <select id="event-availability" value={form.busy ? 'busy' : 'free'} onChange={(e) => setForm({ ...form, busy: e.target.value === 'busy' })}>
              <option value="busy">Busy — block availability</option>
              <option value="free">Free — allow overlapping events</option>
            </select>
            <fieldset className="group-attendees">
              <legend>Participants for this event</legend>
              {participants.length > 0 ? (
                <div className="group-attendee-list">
                  {participants.map((participant) => (
                    <label className="group-attendee" key={participant.id}>
                      <input type="checkbox" checked={form.participantIds.includes(participant.id)}
                        disabled={!participant.accountId && !form.participantIds.includes(participant.id)}
                        onChange={() => toggleParticipant(participant.id)} />
                      <span className="group-avatar" aria-hidden="true">{participant.name.trim().slice(0, 1).toUpperCase()}</span>
                      <span className="group-attendee-name">{participant.name}</span>
                      {!participant.accountId && <span className="group-unlinked">Unlinked</span>}
                    </label>
                  ))}
                </div>
              ) : <p>Add participants to select who should attend.</p>}
            </fieldset>
            <div className="group-actions">
              <button type="submit" disabled={saving || !form.participantIds.length}>
                {editingId ? 'Save Changes' : form.participantIds.length >= 2 ? 'Save group event' : form.busy ? 'Save busy event' : 'Save free event'}
              </button>
              {editingId && <>
                <button type="button" className="group-secondary" disabled={saving} onClick={onClose}>Cancel</button>
                <button type="button" className="group-danger" disabled={saving} onClick={deleteEvent}>Delete</button>
              </>}
            </div>
          </form>
        </div>
      </div>
    </section>
  );
}
