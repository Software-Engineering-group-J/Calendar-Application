import { useEffect, useState } from 'react';
import {
  deleteSharedGroupEvent, getGroupSchedule, getSharedGroupEvent, getSharedGroupEvents, saveGroupSchedule, updateSharedGroupEvent,
} from './api.js';

export const GROUP_STORAGE_KEY = 'studysync-group-scheduling-v1';

export function groupStorageKey(accountId) {
  return accountId ? `${GROUP_STORAGE_KEY}:${accountId}` : GROUP_STORAGE_KEY;
}

export function loadGroupSchedule(accountId) {
  try {
    const saved = JSON.parse(localStorage.getItem(groupStorageKey(accountId)));
    if (saved && Array.isArray(saved.participants) && Array.isArray(saved.events) &&
      saved.participants.every((p) => typeof p.id === 'string' && typeof p.name === 'string') &&
      saved.events.every((e) => typeof e.id === 'string' && typeof e.title === 'string' &&
        Array.isArray(e.participantIds) && Number.isFinite(Date.parse(e.start)) &&
        Date.parse(e.end) > Date.parse(e.start))) return saved;
  } catch { /* Invalid or unavailable storage starts a fresh schedule. */ }
  return { participants: [], events: [] };
}

export function isGroupEventParticipant(event, participants, accountId) {
  return !!accountId && participants.some((participant) =>
    participant.accountId === accountId && event.participantIds.includes(participant.id));
}

export function groupCalendarEvents(data, accountId) {
  if (!data) return [];
  return data.events.filter((event) => isGroupEventParticipant(event, data.participants, accountId)).map((event) => ({
    id: `group-schedule:${event.id}`,
    title: `${event.participantIds.length >= 2 ? 'Group' : event.busy === false ? 'Free' : 'Busy'}: ${event.title}`,
    start: event.start,
    end: event.end,
    backgroundColor: '#7c3aed',
    borderColor: '#7c3aed',
    extendedProps: {
      groupSchedule: true,
      groupEventId: event.id,
      busy: event.busy !== false,
      participants: event.participantIds.map((id) => data.participants.find((p) => p.id === id)?.name || 'Unknown'),
    },
  }));
}

async function loadSavedSchedule(accountId) {
  const saved = await getGroupSchedule();
  if (saved.revision !== 0) return saved;

  const previous = loadGroupSchedule(accountId);
  if (!previous.participants.length && !previous.events.length) return saved;

  try {
    return await saveGroupSchedule({ ...previous, revision: 0, importLegacy: true });
  } catch (error) {
    if (error.status === 409) return getGroupSchedule();
    throw error;
  }
}

export function useGroupSchedule(accountId, refreshCalendar = false) {
  const [result, setResult] = useState(null);

  useEffect(() => {
    if (!accountId) return;
    let active = true;
    loadSavedSchedule(accountId).then(
      (data) => { if (active) setResult({ accountId, data }); },
      (error) => { if (active) setResult({ accountId, error: error.message }); },
    );
    return () => { active = false; };
  }, [accountId]);

  useEffect(() => {
    if (!accountId || !refreshCalendar) return;
    let active = true;
    let loading = false;
    async function refresh() {
      if (loading) return;
      loading = true;
      try {
        const data = await getGroupSchedule();
        if (active) {
          setResult((latest) => latest?.accountId === accountId && data.revision > latest.data?.revision
            ? { accountId, data } : latest);
        }
      } catch {
        // Keep the last loaded schedule while a background refresh is unavailable.
      } finally {
        loading = false;
      }
    }

    window.addEventListener('focus', refresh);
    const timer = window.setInterval(refresh, 15000);
    return () => {
      active = false;
      window.removeEventListener('focus', refresh);
      window.clearInterval(timer);
    };
  }, [accountId, refreshCalendar]);

  const current = result?.accountId === accountId ? result : null;

  async function save(updated, saveEventId) {
    try {
      const data = await saveGroupSchedule({ ...updated, saveEventId });
      setResult((latest) => latest?.accountId === accountId ? { accountId, data } : latest);
    } catch (error) {
      if (error.status === 409) {
        const data = await getGroupSchedule();
        setResult((latest) => latest?.accountId === accountId ? { accountId, data, error: error.message } : latest);
      }
      throw error;
    }
  }

  return { data: current?.data, error: current?.error, save };
}

export function useSharedGroupEvents(accountId, page) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!accountId) return;
    let active = true;
    let loading = false;
    async function refresh() {
      if (loading) return;
      loading = true;
      try {
        const events = await getSharedGroupEvents();
        if (active) setResult({ accountId, page, events });
      } catch (error) {
        if (active) setResult((previous) => ({
          accountId, page, error: error.message,
          events: previous?.accountId === accountId && previous.page === page ? previous.events : [],
        }));
      } finally {
        loading = false;
      }
    }

    refresh();
    window.addEventListener('focus', refresh);
    const timer = window.setInterval(refresh, 15000);
    return () => {
      active = false;
      window.removeEventListener('focus', refresh);
      window.clearInterval(timer);
    };
  }, [accountId, page]);
  return result?.accountId === accountId && result?.page === page ? result : null;
}

export function useSharedGroupEditor(accountId, organizerId, eventId) {
  const [result, setResult] = useState(null);
  useEffect(() => {
    if (!accountId || !organizerId || !eventId) return;
    let active = true;
    getSharedGroupEvent(organizerId, eventId).then(
      ({ event, participants, revision }) => {
        if (active) setResult({ event, data: { events: [event], participants, revision } });
      },
      (error) => { if (active) setResult({ error: error.message }); },
    );
    return () => { active = false; };
  }, [accountId, organizerId, eventId]);

  async function save(updated) {
    const { title, description, start, end, busy, participantIds } = updated.events[0];
    const accountIds = participantIds.map((id) => updated.participants.find((participant) => participant.id === id)?.accountId);
    await updateSharedGroupEvent(organizerId, eventId, {
      revision: updated.revision, title, description, start, end, busy, accountIds,
    });
  }

  function remove() {
    return deleteSharedGroupEvent(organizerId, eventId, result.data.revision);
  }

  return { ...result, save, remove };
}

export function sharedGroupCalendarEvents(events = []) {
  return events.map((event) => ({
    id: `shared-group:${event.organizerId}:${event.id}`,
    title: `Group: ${event.title}`,
    start: event.start,
    end: event.end,
    backgroundColor: '#7c3aed',
    borderColor: '#7c3aed',
    extendedProps: {
      groupSchedule: true,
      groupEventId: event.id,
      groupOrganizerId: event.organizerId,
      busy: event.busy,
      description: event.description,
      participants: event.participantNames,
    },
  }));
}
