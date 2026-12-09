const API_URL = import.meta.env.VITE_API_URL ?? '';
export const SESSION_EXPIRED = 'studysync-session-expired';

// Core fetch wrapper that attaches session cookies and CSRF protection headers
async function request(path, { method = 'GET', data, accountRequired = true } = {}) {
  const headers = {};
  // Include custom header on state-changing requests to satisfy backend CORS/CSRF check
  if (method !== 'GET') headers['X-StudySync-Request'] = '1';
  if (data !== undefined) headers['Content-Type'] = 'application/json';

  const response = await fetch(`${API_URL}/api/${path}`, {
    method,
    credentials: 'include', // Sends HttpOnly session cookie
    headers,
    body: data === undefined ? undefined : JSON.stringify(data),
  });

  // Notify AuthContext if the user's session cookie expired
  if (response.status === 401 && accountRequired) {
    window.dispatchEvent(new Event(SESSION_EXPIRED));
  }
  if (response.status === 204) return null;

  const payload = await response.json().catch(() => null);
  if (!response.ok || payload === null) {
    const error = new Error(typeof payload?.detail === 'string'
      ? payload.detail : `StudySync request failed (${response.status}).`);
    error.status = response.status;
    throw error;
  }
  return payload;
}

export async function getAccount() {
  try {
    return await request('auth/me', { accountRequired: false });
  } catch (err) {
    if (err.status === 401) return null;
    throw err;
  }
}

export function authenticate(mode, credentials) {
  return request(`auth/${mode}`, { method: 'POST', data: credentials, accountRequired: false });
}

export function signOut() {
  return request('auth/logout', { method: 'POST', accountRequired: false });
}

export async function getEvents() {
  const data = await request('events');
  return data.events ?? [];
}

export function createEvent(event) {
  return request('events', { method: 'POST', data: event });
}

export function updateEvent(id, event) {
  return request(`events/${encodeURIComponent(id)}`, { method: 'PUT', data: event });
}

export function completeEvent(id) {
  return request(`events/${encodeURIComponent(id)}/complete`, { method: 'PATCH' });
}

export function deleteEvent(id) {
  return request(`events/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function pullCanvas(apiKey) {
  return request('events/pullFromCanvas', { method: 'POST', data: { key: apiKey } });
}

export function getGroupSchedule() {
  return request('group-schedule');
}

export function saveGroupSchedule(schedule) {
  return request('group-schedule', { method: 'PUT', data: schedule });
}

export function searchScheduleMembers(query) {
  return request(`group-schedule/members?q=${encodeURIComponent(query)}`);
}

export async function getSharedGroupEvents() {
  const events = await request('group-schedule/shared');
  if (!Array.isArray(events)) throw new Error('Invalid shared group events response.');
  return events;
}

function sharedGroupEventPath(organizerId, eventId) {
  return `group-schedule/shared/event?${new URLSearchParams({ organizerId, eventId })}`;
}

export function getSharedGroupEvent(organizerId, eventId) {
  return request(sharedGroupEventPath(organizerId, eventId));
}

export function updateSharedGroupEvent(organizerId, eventId, data) {
  return request(sharedGroupEventPath(organizerId, eventId), { method: 'PUT', data });
}

export function deleteSharedGroupEvent(organizerId, eventId, revision) {
  return request(`${sharedGroupEventPath(organizerId, eventId)}&revision=${revision}`, { method: 'DELETE' });
}

// NEW: Calls the FastAPI CWE-770 rate-limited notification endpoint
export function requestNotification(notificationData) {
  return request('notifications/generate', { method: 'POST', data: notificationData });
}