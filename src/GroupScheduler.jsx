import { useState } from 'react';
import { compareCalendars, isCalendarAvailable } from './groupEvents.js';
import './GroupScheduler.css';
import { isGroupEventParticipant } from './groupStorage.js';
import GroupParticipantPicker from './GroupParticipantPicker.jsx';

function blankForm() {
  return { title: '', description: '', start: '', end: '', participantIds: [], busy: true };
}

function eventForm(event) {
  if (!event) return blankForm();
  function localTime(value) {
    const date = new Date(value);
    return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }
  return {
    ...event, description: event.description ?? '', busy: event.busy !== false,
    start: localTime(event.start), end: localTime(event.end),
  };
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

export default function GroupScheduler({ data, error: loadError, save, remove, event, onClose, onViewEvent, accountId }) {
  const editingId = event?.id;
  const [saving, setSaving] = useState(false);
  const [pendingParticipants, setPendingParticipants] = useState([]);
  const [form, setForm] = useState(() => eventForm(event));
  const [savedEvent, setSavedEvent] = useState(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  async function persist(operation) {
    setSaving(true);
    try {
      await operation();
      setError('');
      return true;
    } catch (error) {
      setError(error.message || 'Could not save the group schedule.');
      return false;
    } finally {
      setSaving(false);
    }
  }

  if (!data) return (
    <section className="group-scheduler">
      <p role={loadError ? 'alert' : 'status'}>{loadError || 'Loading group schedule…'}</p>
      {loadError && <a href="#group-scheduling">Back to Group scheduling</a>}
    </section>
  );

  const pendingIds = new Set(pendingParticipants.map((participant) => participant.id));
  const participants = [
    ...data.participants.filter((participant) => !pendingIds.has(participant.id)),
    ...pendingParticipants,
  ];

  const selected = form.participantIds.map((id) => participants.find((participant) => participant.id === id))
    .filter(Boolean);

  function addParticipant(account) {
    const existing = participants.find((participant) => participant.accountId === account.id);
    const legacy = participants.find((participant) =>
      !participant.accountId && participant.name.trim().toLowerCase() === account.name.toLowerCase());
    const participant = existing ?? { id: legacy?.id ?? account.id, name: account.name, accountId: account.id };
    if (!existing) setPendingParticipants((previous) => [...previous, participant]);
    if (!form.participantIds.includes(participant.id)) {
      setForm((previous) => ({ ...previous, participantIds: [...previous.participantIds, participant.id] }));
    }
    setError('');
    setMessage('');
  }

  function removeParticipant(id) {
    setForm((previous) => ({
      ...previous, participantIds: previous.participantIds.filter((participantId) => participantId !== id),
    }));
    setPendingParticipants((previous) => previous.filter((participant) => participant.id !== id));
    setMessage('');
    setError('');
  }

  function resetForm() {
    setForm(blankForm());
    setPendingParticipants([]);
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
    const candidate = {
      id: editingId || crypto.randomUUID(),
      title: form.title.trim(),
      description: form.description.trim(),
      start: start.toISOString(),
      end: end.toISOString(),
      participantIds: form.participantIds,
      busy: form.busy,
    };
    const users = selected.map((p) => ({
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
    const events = editingId
      ? data.events.map((event) => event.id === editingId ? candidate : event)
      : [...data.events, candidate];
    if (await persist(() => save({ ...data, participants: savedParticipants, events }, candidate.id))) {
      if (editingId) {
        onClose(candidate);
        return;
      }
      resetForm();
      if (isGroupEventParticipant(candidate, savedParticipants, accountId)) setSavedEvent(candidate);
      setMessage(!candidate.busy ? 'Free event saved. This event does not block availability.'
        : users.length >= 2 ? 'Group event saved. All selected participants are available.' : 'Busy event saved.');
    }
  }

  async function deleteEvent() {
    const scope = event.shared ? 'for everyone' : 'from the schedule';
    if (!window.confirm(`Delete "${event.title}" ${scope}?`)) return;
    const operation = remove ?? (() => save({ ...data, events: data.events.filter((item) => item.id !== editingId) }));
    if (await persist(operation)) onClose();
  }

  return (
    <section className="group-scheduler" aria-labelledby="group-heading">
      <h2 id="group-heading">{editingId ? 'Edit group schedule event' : 'Group scheduling'}</h2>
      {(error || loadError) && <p role="alert" className="group-error">{error || loadError}</p>}
      {message && <p role="status" className="group-success">{message}</p>}
      {savedEvent && onViewEvent && <button type="button" className="group-secondary" onClick={() => onViewEvent(savedEvent)}
        aria-label={`View ${savedEvent.title} on calendar`}>View on calendar</button>}
      <form onSubmit={saveEvent}>
        <label htmlFor="group-title">Event title</label>
        <input id="group-title" value={form.title} maxLength={200} required onChange={(e) => setForm({ ...form, title: e.target.value })} />
        <label htmlFor="group-description">Description</label>
        <textarea id="group-description" rows={3} placeholder="Event details..." maxLength={1000} value={form.description}
          onChange={(e) => setForm({ ...form, description: e.target.value })} />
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
        <GroupParticipantPicker selected={selected} disabled={saving}
          onAdd={addParticipant} onRemove={removeParticipant} />
        <div className="group-actions">
          <button type="submit" disabled={saving || !form.participantIds.length}>
            {editingId ? 'Save Changes' : form.participantIds.length >= 2 ? 'Save group event' : form.busy ? 'Save busy event' : 'Save free event'}
          </button>
          {editingId && <>
            <button type="button" className="group-secondary" disabled={saving} onClick={() => onClose()}>Cancel</button>
            <button type="button" className="group-danger" disabled={saving} onClick={deleteEvent}>Delete</button>
          </>}
        </div>
      </form>
    </section>
  );
}
