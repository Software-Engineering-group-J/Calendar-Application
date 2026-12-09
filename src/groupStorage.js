import { useEffect, useState } from 'react';
import { getGroupSchedule, getSharedGroupEvents, saveGroupSchedule } from './api.js';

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

export function groupCalendarEvents(data) {
  if (!data) return [];
  return data.events.map((event) => ({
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

export function useGroupSchedule(accountId) {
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

  const current = result?.accountId === accountId ? result : null;

  async function save(updated, saveEventId) {
    try {
      const data = await saveGroupSchedule({ ...updated, saveEventId });
      setResult((latest) => latest?.accountId === accountId ? { accountId, data } : latest);
    } catch (error) {
      if (error.status === 409) {
        const data = await getGroupSchedule();
        setResult((latest) => latest?.accountId === accountId ? { accountId, data } : latest);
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
        if (active) setResult({ accountId, events });
      } catch (error) {
        if (active) setResult((previous) => ({
          accountId, error: error.message, events: previous?.accountId === accountId ? previous.events : [],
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
  return result?.accountId === accountId ? result : null;
}

export function sharedGroupCalendarEvents(events = []) {
  return events.map((event) => ({
    id: `shared-group:${event.organizerId}:${event.id}`,
    title: `Group: ${event.title}`,
    start: event.start,
    end: event.end,
    backgroundColor: '#7c3aed',
    borderColor: '#7c3aed',
    extendedProps: { groupSchedule: true, busy: event.busy, participants: event.participantNames },
  }));
}
