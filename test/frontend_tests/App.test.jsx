// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import App from '../../src/App.jsx';
import AccountGate from '../../src/context/AuthContext.jsx';

vi.mock('@fullcalendar/react', () => ({
  default: ({ events = [], dateClick, eventClick, initialDate }) => (
    <div aria-label="Calendar" data-initial-date={initialDate}>
      <button
        type="button"
        onClick={() => dateClick({ date: new Date('2026-04-15T10:00:00') })}
      >
        Choose date
      </button>
      {events.map((event) => (
        <button
          key={event.id}
          type="button"
          onClick={() =>
            eventClick({
              event: {
                ...event,
                start: new Date(event.start),
                end: new Date(event.end),
              },
            })
          }
        >
          {event.title}
        </button>
      ))}
    </div>
  ),
}));

vi.mock('@fullcalendar/daygrid', () => ({
  default: {},
}));

vi.mock('@fullcalendar/timegrid', () => ({
  default: {},
}));

vi.mock('@fullcalendar/interaction', () => ({
  default: {},
}));



function jsonResponse(data, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => data,
  };
}

function serverEvent(overrides = {}) {
  return {
    id: 'server-event-1',
    title: 'Study session',
    description: 'Original details',
    start: '2026-04-15T10:00:00.000Z',
    end: '2026-04-15T11:00:00.000Z',
    priority: 'medium',
    category: 'other',
    status: 'pending',
    completed: false,
    ...overrides,
  };
}

async function waitForInitialLoad() {
  await waitFor(() => {
    expect(screen.queryByText('Loading events...')).not.toBeInTheDocument();
  });
}

function getDateTimeInputs() {
  const modal = screen.getByRole('heading', { name: /^(Add New Event|Edit Event)$/ }).parentElement;
  return modal.querySelectorAll('input[type="datetime-local"]');
}

function fillEventForm({ title, description = '', start, end }) {
  fireEvent.change(screen.getByLabelText('Event Title'), {
    target: { value: title },
  });
  fireEvent.change(screen.getByPlaceholderText('Event details...'), {
    target: { value: description },
  });
  const [startInput, endInput] = getDateTimeInputs();
  fireEvent.change(startInput, { target: { value: start } });
  fireEvent.change(endInput, { target: { value: end } });
}

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ events: [] })));
  vi.spyOn(window, 'alert').mockImplementation(() => {});
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});

it.each([true, false])('shows Canvas import progress until the request finishes (success: %s)', async (success) => {
  let finishImport;
  const pending = new Promise((resolve) => { finishImport = resolve; });
  fetch.mockImplementation(async (url) => (
    url === '/api/events/pullFromCanvas' ? pending : jsonResponse({ events: [] })
  ));
  render(<App />);
  await waitForInitialLoad();

  fireEvent.click(screen.getByRole('button', { name: 'Import Canvas' }));
  fireEvent.change(screen.getByLabelText('Canvas API key'), { target: { value: 'test-key' } });
  fireEvent.click(screen.getByRole('button', { name: 'Pull' }));
  const message = 'Importing from Canvas. This may take a few moments.';
  expect(screen.getByRole('status')).toHaveTextContent(message);
  expect(screen.getByRole('button', { name: 'Importing…' })).toBeDisabled();

  finishImport(success ? jsonResponse({}) : jsonResponse({ detail: 'Canvas unavailable' }, 502));
  await waitFor(() => expect(screen.queryByText(message)).not.toBeInTheDocument());
  if (success) {
    expect(screen.queryByLabelText('Canvas API key')).not.toBeInTheDocument();
  } else {
    expect(await screen.findByRole('alert')).toHaveTextContent('Canvas unavailable');
    expect(screen.getByRole('button', { name: 'Pull' })).toBeEnabled();
  }
});

it('keeps unlinked events from the database off the personal calendar', async () => {
  const schedule = {
    revision: 1,
    participants: [{ id: 'alex', name: 'Alex' }, { id: 'sam', name: 'Sam' }],
    events: [{ id: 'saved-1', title: 'Group review', start: '2026-10-21T10:00:00Z',
      end: '2026-10-21T11:00:00Z', participantIds: ['alex', 'sam'] }],
  };
  fetch.mockImplementation(async (url) => {
    if (url === '/api/group-schedule/shared') return jsonResponse([]);
    if (url === '/api/group-schedule') return jsonResponse(schedule);
    return jsonResponse({ events: [] });
  });
  const originalUrl = window.location.href;
  try {
    render(<App account={{ id: 'owner', name: 'Alex' }} />);
    await waitForInitialLoad();
    expect(screen.queryByRole('button', { name: 'Group: Group review' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('link', { name: 'Group scheduling' }));
    fireEvent.click(await screen.findByText('Manage events you organized without attending'));
    expect(screen.getByRole('link', { name: 'Group review' })).toHaveAttribute('href', '#group-scheduling?event=saved-1');
    expect(fetch).toHaveBeenCalledWith('/api/group-schedule', expect.objectContaining({ method: 'GET' }));
  } finally {
    window.history.replaceState(null, '', originalUrl);
  }
});

it('creates a group schedule event and opens its editor on Group scheduling from the calendar', async () => {
  const originalUrl = window.location.href;
  window.history.replaceState(null, '', '#group-scheduling');
  const owner = { id: 'owner', name: 'Alex' };
  let schedule = { revision: 0, participants: [{ ...owner, accountId: owner.id }], events: [] };
  fetch.mockImplementation(async (url, options) => {
    if (url === '/api/group-schedule/shared') return jsonResponse([]);
    if (url.startsWith('/api/group-schedule/members?')) {
      const username = new URL(url, window.location.origin).searchParams.get('q');
      return jsonResponse([owner, { id: 'guest', name: 'Sam' }].filter((account) => account.name.startsWith(username)));
    }
    if (url === '/api/group-schedule') {
      if (options.method === 'PUT') {
        schedule = { ...JSON.parse(options.body), revision: schedule.revision + 1 };
      }
      return jsonResponse(schedule);
    }
    return jsonResponse({ events: [] });
  });
  try {
    const view = render(<App account={owner} />);
    await screen.findByLabelText('Event title');
    fireEvent.change(screen.getByLabelText('Event title'), { target: { value: 'Solo study' } });
    fireEvent.change(screen.getByLabelText('Description'), { target: { value: 'Review chapter 3.' } });
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2027-02-15' } });
    fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2027-02-15' } });
    fireEvent.change(screen.getByLabelText('Start minute'), { target: { value: '25' } });
    fireEvent.change(screen.getByRole('combobox', { name: 'Participants for this event' }), { target: { value: 'Al' } });
    fireEvent.click(await screen.findByRole('option', { name: 'Alex' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save busy event' }));
    fireEvent.click(await screen.findByRole('button', { name: 'View Solo study on calendar' }));
    const created = await screen.findByRole('button', { name: 'Busy: Solo study' });
    expect(screen.getByLabelText('Calendar')).toHaveAttribute('data-initial-date', schedule.events[0].start);
    fireEvent.click(created);
    async function findEditor() {
      return screen.findByRole('region', { name: 'Edit group schedule event' });
    }
    let editor = await findEditor();
    expect(window.location.hash).toBe(`#group-scheduling?event=${schedule.events[0].id}`);
    expect(screen.getByRole('link', { name: 'Group scheduling' })).toHaveAttribute('aria-current', 'page');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    view.unmount();
    render(<App account={owner} />);
    editor = await findEditor();
    expect(within(editor).getByRole('button', { name: 'Remove Alex from event' })).toBeInTheDocument();
    expect(within(editor).getByLabelText('Start minute')).toHaveValue('25');
    expect(within(editor).getByLabelText('Description')).toHaveValue('Review chapter 3.');

    async function addGuest() {
      fireEvent.change(within(editor).getByRole('combobox', { name: 'Participants for this event' }), { target: { value: 'Sa' } });
      fireEvent.click(await within(editor).findByRole('option', { name: 'Sam' }));
      expect(within(editor).getByRole('button', { name: 'Remove Sam from event' })).toBeInTheDocument();
    }

    await addGuest();
    fireEvent.click(within(editor).getByRole('button', { name: 'Cancel' }));
    expect(schedule.participants.map((participant) => participant.id)).toEqual(['owner']);

    fireEvent.click(await screen.findByRole('button', { name: 'Busy: Solo study' }));
    editor = await findEditor();
    await addGuest();
    fireEvent.change(within(editor).getByLabelText('Event title'), { target: { value: 'Updated study' } });
    fireEvent.change(within(editor).getByLabelText('Description'), { target: { value: 'Review chapters 3 and 4.' } });
    fireEvent.click(within(editor).getByRole('button', { name: 'Save Changes' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Group: Updated study' }));
    expect(schedule.events[0]).toMatchObject({
      participantIds: ['owner', 'guest'], description: 'Review chapters 3 and 4.',
    });
    editor = await findEditor();
    fireEvent.click(within(editor).getByRole('button', { name: 'Remove Sam from event' }));
    fireEvent.click(within(editor).getByRole('button', { name: 'Save Changes' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Busy: Updated study' }));
    expect(schedule.events[0].participantIds).toEqual(['owner']);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    editor = await findEditor();
    fireEvent.click(within(editor).getByRole('button', { name: 'Delete' }));
    await screen.findByLabelText('Calendar');
    expect(screen.queryByRole('button', { name: 'Busy: Updated study' })).not.toBeInTheDocument();
  } finally {
    window.history.replaceState(null, '', originalUrl);
  }
});

it('lets a participant delete a shared event after removing its organizer', async () => {
  const originalUrl = window.location.href;
  const attendees = [
    { id: 'local-guest', name: 'Sam', accountId: 'guest' },
    { id: 'local-alex', name: 'Alex', accountId: 'organizer' },
  ];
  let event = {
    id: 'group-1', title: 'Shared review', description: 'Bring your notes.', busy: true, shared: true,
    start: '2026-10-21T10:00:00Z', end: '2026-10-21T11:00:00Z', participantIds: ['local-guest', 'local-alex'],
  };
  let attended = attendees;
  const hidden = { ...event, id: 'hidden', title: 'Someone else’s group' };
  let sent;
  let revision = 3;
  fetch.mockImplementation(async (url, options) => {
    if (url === '/api/group-schedule/shared') {
      return jsonResponse(attended.some((participant) => participant.accountId === 'guest') ? [{
        ...event, organizerId: 'organizer', participantNames: attended.map((participant) => participant.name),
      }] : []);
    }
    if (url.startsWith('/api/group-schedule/shared/event?')) {
      if (options.method === 'PUT') {
        sent = JSON.parse(options.body);
        revision += 1;
        attended = attendees.filter((participant) => sent.accountIds.includes(participant.accountId));
        event = { ...event, title: sent.title, participantIds: attended.map((participant) => participant.id) };
        return jsonResponse(null, 204);
      }
      if (options.method === 'DELETE') {
        attended = [];
        return jsonResponse(null, 204);
      }
      return jsonResponse({ revision, event, participants: attended });
    }
    if (url === '/api/group-schedule') {
      return jsonResponse({ revision: 1, participants: [
        { id: 'local-guest', name: 'Someone', accountId: 'someone' }, attendees[1],
      ], events: [hidden] });
    }
    return jsonResponse({ events: [] });
  });
  try {
    render(<App account={{ id: 'guest', name: 'Sam' }} />);
    const calendarEntry = await screen.findByRole('button', { name: 'Group: Shared review' });
    expect(screen.queryByRole('button', { name: 'Group: Someone else’s group' })).not.toBeInTheDocument();
    fireEvent.click(calendarEntry);
    const editor = await screen.findByRole('region', { name: 'Edit group schedule event' });
    expect(within(editor).getByLabelText('Description')).toHaveValue('Bring your notes.');
    fireEvent.change(within(editor).getByLabelText('Event title'), { target: { value: 'Solo review' } });
    fireEvent.click(within(editor).getByRole('button', { name: 'Remove Alex from event' }));
    fireEvent.click(within(editor).getByRole('button', { name: 'Save Changes' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Group: Solo review' }));
    expect(sent).toMatchObject({ revision: 3, accountIds: ['guest'], title: 'Solo review' });
    const updatedEditor = await screen.findByRole('region', { name: 'Edit group schedule event' });
    expect(within(updatedEditor).queryByRole('button', { name: 'Remove Alex from event' })).not.toBeInTheDocument();

    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(within(updatedEditor).getByRole('button', { name: 'Delete' }));
    await screen.findByLabelText('Calendar');
    expect(confirm).toHaveBeenCalledWith('Delete "Solo review" for everyone?');
    expect(fetch).toHaveBeenCalledWith('/api/group-schedule/shared/event?organizerId=organizer&eventId=group-1&revision=4',
      expect.objectContaining({ method: 'DELETE' }));
    expect(screen.queryByRole('button', { name: 'Group: Solo review' })).not.toBeInTheDocument();
  } finally {
    window.history.replaceState(null, '', originalUrl);
  }
});

it('saves completion and updates the study timeline', async () => {
  const originalUrl = window.location.href;
  window.history.replaceState(null, '', '#study-schedule');
  const assignment = serverEvent({
    title: 'Finish homework',
    category: 'assignment',
    start: new Date(Date.now() + 86_340_000).toISOString(),
    end: new Date(Date.now() + 86_400_000).toISOString(),
  });
  fetch.mockResolvedValueOnce(jsonResponse({ events: [assignment] }))
    .mockResolvedValueOnce(jsonResponse({ ...assignment, completed: true, status: 'completed' }));

  try {
    render(<App />);
    const timeline = await screen.findByRole('list', { name: 'Study sessions' });
    expect(timeline).toHaveTextContent('Finish homework');
    fireEvent.click(screen.getByRole('button', { name: 'Mark Finish homework complete' }));
    expect(await screen.findByText('No unfinished assignments or exams due in the next 7 days.')).toBeInTheDocument();
    expect(fetch).toHaveBeenLastCalledWith('/api/events/server-event-1/complete', expect.objectContaining({
      method: 'PATCH', credentials: 'include',
    }));
  } finally {
    window.history.replaceState(null, '', originalUrl);
  }
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('StudySync calendar', () => {
  it('loads events from the backend and opens and cancels the add-event form', async () => {
    render(<App />);
    await waitForInitialLoad();

    expect(fetch).toHaveBeenCalledWith('/api/events', expect.objectContaining({ credentials: 'include' }));
    fireEvent.click(screen.getByRole('button', { name: /add event/i }));
    expect(screen.getByRole('heading', { name: 'Add New Event' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('heading', { name: 'Add New Event' })).not.toBeInTheDocument();
  });

  it('creates an event through the backend and displays its response', async () => {
    const createdEvent = serverEvent({
      id: 'created-event',
      title: 'Biology review',
      description: 'Chapter 4',
    });
    fetch
      .mockResolvedValueOnce(jsonResponse({ events: [] }))
      .mockResolvedValueOnce(jsonResponse(createdEvent, 201));
    render(<App />);
    await waitForInitialLoad();

    fireEvent.click(screen.getByRole('button', { name: /add event/i }));
    fillEventForm({
      title: 'Biology review',
      description: 'Chapter 4',
      start: '2026-04-15T10:00',
      end: '2026-04-15T11:00',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Event' }));

    expect(await screen.findByRole('button', { name: 'Biology review' })).toBeInTheDocument();
    expect(fetch.mock.calls[1][0]).toBe('/api/events');
    expect(fetch.mock.calls[1][1].method).toBe('POST');
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({
      title: 'Biology review',
      description: 'Chapter 4',
      start: new Date('2026-04-15T10:00').toISOString(),
      end: new Date('2026-04-15T11:00').toISOString(),
      category: 'other',
      priority: 'medium',
      course: null,
      color: null,
    });
  });

  it.each([
    [200, 'Study reminder preview'],
    [404, 'Event saved. The notification service is unavailable.'],
    [429, 'Event saved. The notification rate limit was reached.'],
  ])('reports the notification API result after creation (HTTP %s)', async (status, message) => {
    let finishNotification;
    const pending = new Promise((resolve) => { finishNotification = resolve; });
    fetch.mockImplementation(async (url, options) => {
      if (url === '/api/events' && options.method === 'POST') {
        return jsonResponse(serverEvent(JSON.parse(options.body)), 201);
      }
      if (url === '/api/notifications/generate') return pending;
      return jsonResponse({ events: [] });
    });

    render(<App />);
    await waitForInitialLoad();
    fireEvent.click(screen.getByRole('button', { name: /add event/i }));
    fillEventForm({
      title: 'Study reminder',
      start: '2026-04-15T10:00',
      end: '2026-04-15T11:00',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Event' }));

    const savedEvent = await screen.findByRole('button', { name: 'Study reminder' });
    expect(screen.queryByRole('button', { name: 'Dismiss notification' })).not.toBeInTheDocument();

    finishNotification(jsonResponse(status === 200 ? { preview: message } : { detail: 'Notification request failed' }, status));
    if (status === 200) {
      expect(await screen.findByRole('status')).toHaveTextContent(message);
    } else {
      expect(await screen.findByRole('alert')).toHaveTextContent(message);
      expect(screen.queryByRole('button', { name: 'Dismiss notification' })).not.toBeInTheDocument();
    }
    expect(savedEvent).toBeInTheDocument();
  });

  it('prefills a new event with the date selected on the calendar', async () => {
    render(<App />);
    await waitForInitialLoad();
    fireEvent.click(screen.getByRole('button', { name: 'Choose date' }));

    const [startInput, endInput] = getDateTimeInputs();
    expect(startInput.value).toBe('2026-04-15T10:00');
    expect(endInput.value).toBe('2026-04-15T11:00');
  });

  it('rejects an event whose end is not after its start', async () => {
    render(<App />);
    await waitForInitialLoad();
    fireEvent.click(screen.getByRole('button', { name: /add event/i }));
    fillEventForm({
      title: 'Invalid event',
      start: '2026-04-15T11:00',
      end: '2026-04-15T10:00',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Event' }));

    expect(window.alert).toHaveBeenCalledWith('The end date must be after the start date.');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('heading', { name: 'Add New Event' })).toBeInTheDocument();
  });

  it('updates and deletes an event through the backend', async () => {
    const existingEvent = serverEvent();
    const updatedEvent = serverEvent({
      title: 'Updated study session',
      description: 'Revised details',
      start: '2026-04-15T12:00:00.000Z',
      end: '2026-04-15T13:00:00.000Z',
    });
    fetch
      .mockResolvedValueOnce(jsonResponse({ events: [existingEvent] }))
      .mockResolvedValueOnce(jsonResponse(updatedEvent))
      .mockResolvedValueOnce(jsonResponse({ message: 'Event deleted successfully.' }));
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'Study session' }));
    expect(screen.getByRole('heading', { name: 'Edit Event' })).toBeInTheDocument();
    fillEventForm({
      title: 'Updated study session',
      description: 'Revised details',
      start: '2026-04-15T12:00',
      end: '2026-04-15T13:00',
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save Changes' }));

    expect(await screen.findByRole('button', { name: 'Updated study session' })).toBeInTheDocument();
    expect(fetch.mock.calls[1][0]).toBe('/api/events/server-event-1');
    expect(fetch.mock.calls[1][1].method).toBe('PUT');

    fireEvent.click(screen.getByRole('button', { name: 'Updated study session' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(window.confirm).toHaveBeenCalled();
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
    expect(fetch.mock.calls[2][0]).toBe('/api/events/server-event-1');
    expect(fetch.mock.calls[2][1].method).toBe('DELETE');
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Updated study session' })).not.toBeInTheDocument();
    });
  });
});

it('opens the calendar only after signing in, then returns to sign-in on logout', async () => {
  fetch.mockImplementation(async (url) => {
    if (url === '/api/auth/me') return jsonResponse({ detail: 'Sign in to continue.' }, 401);
    if (url === '/api/auth/login') return jsonResponse({ id: 'account-1', name: 'Alex', email: 'alex@example.com' });
    if (url === '/api/auth/logout') return jsonResponse(null, 204);
    if (url === '/api/group-schedule/shared') return jsonResponse([]);
    if (url === '/api/group-schedule') return jsonResponse({ revision: 0, events: [], participants: [] });
    return jsonResponse({ events: [] });
  });
  render(<AccountGate />);

  const signIn = await screen.findByRole('button', { name: 'Sign in' });
  expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'alex@example.com' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'example test password' } });
  fireEvent.click(signIn);

  const logout = await screen.findByRole('button', { name: 'Sign out' });
  expect(fetch.mock.calls[1]).toEqual(['/api/auth/login', expect.objectContaining({
    method: 'POST',
    credentials: 'include',
    headers: expect.objectContaining({ 'X-StudySync-Request': '1' }),
  })]);
  fireEvent.click(logout);
  expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument();
  expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
});
