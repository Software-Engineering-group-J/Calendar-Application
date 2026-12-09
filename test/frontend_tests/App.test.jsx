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
  localStorage.clear();
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(jsonResponse({ events: [] })));
  vi.spyOn(window, 'alert').mockImplementation(() => {});
  vi.spyOn(window, 'confirm').mockReturnValue(true);
});

it('imports a browser group schedule and shows it on the calendar', async () => {
  const schedule = {
    participants: [{ id: 'alex', name: 'Alex' }, { id: 'sam', name: 'Sam' }],
    events: [{ id: 'local-1', title: 'Group review', start: '2026-10-21T10:00:00Z',
      end: '2026-10-21T11:00:00Z', participantIds: ['alex', 'sam'] }],
  };
  localStorage.setItem('studysync-group-scheduling-v1:owner', JSON.stringify(schedule));
  fetch.mockImplementation(async (url, options) => {
    if (url === '/api/events') return jsonResponse({ events: [] });
    if (url === '/api/group-schedule/shared') return jsonResponse([]);
    if (options.method === 'GET') return jsonResponse({ revision: 0, participants: [], events: [] });
    return jsonResponse({ ...schedule, revision: 1 });
  });
  render(<App account={{ id: 'owner', name: 'Alex' }} />);
  expect(await screen.findByRole('button', { name: 'Group: Group review' })).toBeInTheDocument();
  expect(fetch).toHaveBeenCalledWith('/api/group-schedule', expect.objectContaining({
    method: 'PUT', body: JSON.stringify({ ...schedule, revision: 0, importLegacy: true }),
  }));
});

it('creates, edits, and deletes a self-only event from the scheduling and calendar views', async () => {
  const originalUrl = window.location.href;
  window.history.replaceState(null, '', '#group-scheduling');
  const owner = { id: 'owner', name: 'Alex' };
  let schedule = { revision: 0, participants: [{ ...owner, accountId: owner.id }], events: [] };
  fetch.mockImplementation(async (url, options) => {
    if (url === '/api/group-schedule/shared') return jsonResponse([]);
    if (url.startsWith('/api/group-schedule/members?')) return jsonResponse([{ id: 'guest', name: 'Sam' }]);
    if (url === '/api/group-schedule') {
      if (options.method === 'PUT') {
        schedule = { ...JSON.parse(options.body), revision: schedule.revision + 1 };
      }
      return jsonResponse(schedule);
    }
    return jsonResponse({ events: [] });
  });
  try {
    render(<App account={owner} />);
    await screen.findByLabelText('Event title');
    fireEvent.change(screen.getByLabelText('Event title'), { target: { value: 'Solo study' } });
    fireEvent.change(screen.getByLabelText('Start date'), { target: { value: '2027-02-15' } });
    fireEvent.change(screen.getByLabelText('End date'), { target: { value: '2027-02-15' } });
    fireEvent.change(screen.getByLabelText('Start minute'), { target: { value: '25' } });
    fireEvent.click(screen.getByRole('checkbox', { name: 'Alex' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save busy event' }));
    fireEvent.click(await screen.findByRole('button', { name: 'View Solo study on calendar' }));
    const created = await screen.findByRole('button', { name: 'Busy: Solo study' });
    expect(screen.getByLabelText('Calendar')).toHaveAttribute('data-initial-date', schedule.events[0].start);
    fireEvent.click(created);
    let dialog = screen.getByRole('dialog', { name: 'Edit group schedule event' });
    expect(within(dialog).getByRole('checkbox', { name: 'Alex' })).toBeChecked();
    expect(within(dialog).getByLabelText('Start minute')).toHaveValue('25');
    async function addGuest() {
      fireEvent.click(within(dialog).getByText('Find and add a participant'));
      fireEvent.change(within(dialog).getByLabelText('Participant name'), { target: { value: 'Sa' } });
      fireEvent.click(await within(dialog).findByRole('button', { name: 'Sam' }));
      fireEvent.click(within(dialog).getByRole('button', { name: 'Add to event' }));
      expect(within(dialog).getByRole('checkbox', { name: 'Sam' })).toBeChecked();
    }

    await addGuest();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(schedule.participants.map((participant) => participant.id)).toEqual(['owner']);

    fireEvent.click(screen.getByRole('button', { name: 'Busy: Solo study' }));
    dialog = screen.getByRole('dialog', { name: 'Edit group schedule event' });
    await addGuest();
    fireEvent.change(within(dialog).getByLabelText('Event title'), { target: { value: 'Updated study' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Save Changes' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Group: Updated study' }));
    expect(schedule.events[0].participantIds).toEqual(['owner', 'guest']);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('checkbox', { name: 'Alex' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Save Changes' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Busy: Updated study' }));
    expect(schedule.events[0].participantIds).toEqual(['guest']);
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Busy: Updated study' })).not.toBeInTheDocument());
  } finally {
    window.history.replaceState(null, '', originalUrl);
  }
});

it('shows events shared with the signed-in account on its calendar', async () => {
  fetch.mockImplementation(async (url) => {
    if (url === '/api/group-schedule/shared') return jsonResponse([{
      id: 'group-1', organizerId: 'organizer', title: 'Shared review', busy: true,
      start: '2026-10-21T10:00:00Z', end: '2026-10-21T11:00:00Z', participantNames: ['Alex', 'Sam'],
    }]);
    if (url === '/api/group-schedule') return jsonResponse({ revision: 0, participants: [], events: [] });
    return jsonResponse({ events: [] });
  });
  render(<App account={{ id: 'guest', name: 'Sam' }} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Group: Shared review' }));
  const dialog = screen.getByRole('dialog', { name: 'Group: Shared review' });
  expect(within(dialog).getByText('Participants: Alex, Sam')).toBeInTheDocument();
  expect(within(dialog).queryByRole('button', { name: 'Delete' })).not.toBeInTheDocument();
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
