# StudySync

[![Frontend CI/CD Pipeline](https://github.com/Supazz/Calendar-Application/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/Supazz/Calendar-Application/actions/workflows/ci.yml)

## Project status — December 6, 2026

StudySync is a calendar application with a React frontend connected to a Python FastAPI backend.

[Open StudySync](https://main.d24s67ki04sunq.amplifyapp.com/)

- The frontend provides a calendar with month, week, and day views, navigation, and event creation, editing, and deletion.
- Users sign in with verified accounts and can reset their password by email. Calendar records, courses, and completion status are stored per account.
- Users can organize assignments and exams by course, deadline, and priority, or import assignments, quizzes, and calendar events from OU Canvas.
- The **Study schedule** tab uses deadlines and priorities to suggest sessions in calendar gaps. Users can refresh to cycle through feasible alternatives and mark work complete to update the timeline.
- **Group scheduling** checks manually entered participant availability. Its participants and events are saved in the current browser per account.
- The backend validates and serves events, and includes endpoints for filtering, upcoming events, scheduling conflicts, and event statistics.
- The backend stores API events and imported Canvas events in SQLite at `backend/studysync.db`. Events survive backend restarts. Each local checkout has its own database, ignored by Git.
- GitHub Actions runs frontend linting, build, and tests on pushes and pull requests. After a successful run on `main`, it waits for the matching AWS Amplify frontend deployment and reports whether it is healthy.

## Technology

- **Frontend:** React, Vite, JavaScript, FullCalendar
- **Backend:** Python, FastAPI, Pydantic, Uvicorn
- **Hosting and automation:** AWS Amplify for the frontend; GitHub Actions for CI and production deployment verification

## Prerequisites and Installation

Before starting, install **Node.js 22 or newer** (which includes npm) and **Python 3.10 or newer**. Get Node.js from [nodejs.org](https://nodejs.org/) and Python from [python.org](https://www.python.org/).

### 1. Clone the repository

```bash
git clone https://github.com/Supazz/Calendar-Application.git
cd Calendar-Application
```

### 2. Install backend dependencies 

From the repository root, create and activate a virtual environment and install the pinned backend dependencies. 

The virtual environment keeps project packages separate from other Python projects on the machine. 

Ensure the Python virtual environment (.venv) is activated in the terminal by verifying that (.venv) appears at the beginning of the terminal prompt. The Python virtual environment is not required to be activated to install the frontend dependencies.

**macOS/Linux**

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r backend/requirements.txt
```

**Windows PowerShell**

```powershell
py -m venv .venv
.venv\Scripts\Activate.ps1
python -m pip install -r backend/requirements.txt
```

If PowerShell blocks activation with an error such as `running scripts is disabled on this system`, run the following command in the same terminal before activating the environment:

```powershell
Set-ExecutionPolicy -Scope Process -ExecutionPolicy Bypass
.\.venv\Scripts\Activate.ps1
```

This only changes the execution policy for the current PowerShell session, so it does not affect your machine-wide settings. To exit the virtual environment later, run:

```bash
deactivate
```

### 3. Install frontend dependencies

```bash
npm ci
```
This installs the frontend dependencies specified by the project's lockfile.


## Run the application locally

Run the backend and frontend in two separate terminals, both opened in the repository root (Calendar-Application).

Vite proxies browser requests from `/api` to `http://127.0.0.1:8000`. Open the app at the Vite URL.

Before starting the backend, activate the Python virtual environment (.venv) in the backend terminal and verify that (.venv) appears at the beginning of the terminal prompt. The frontend terminal does not require the Python virtual environment to be activated.

To activate the environment:

**macOS/Linux**

```bash
source .venv/bin/activate
```

**Windows PowerShell**

```powershell
.venv\Scripts\Activate.ps1
```

### SQLite storage

Backend startup creates missing tables and adds the optional `color` column to
older event tables automatically. Existing events are preserved, with no color
until one is assigned. This upgrade is safe to run repeatedly. Back up an
existing database before upgrading. Stop the backend before making a file copy
of `backend/studysync.db`. Later schema changes require their own migrations.

Accounts, sessions, and account ownership are added automatically. Existing
calendar rows created before accounts are left unassigned. For a database
with one known owner, a database administrator can back it up and assign
verified legacy rows using the `events.account_id` and `accounts.id` columns.

Group scheduling saves each account's participants and events in SQLite and
loads them through the API.

Under **Group scheduling**, search for a verified StudySync username and
select a suggestion to add that account. Select **×** beside a name to remove
it from the event. Busy and free entries for one
participant stay in the organizer's planning schedule. A saved group event
appears on the selected participants' calendars. Any participant can edit or
delete the shared event. Deleting it removes it for everyone. If the
organizer isn't a participant, they can manage the event
from **Manage events you organized without attending** in Group scheduling.
Changes appear on participants' calendars when they refresh.

Existing unlinked participants and events stay in the owner's schedule.
Selecting a matching account links that participant. Save the group event
again after linking its participants to share it.

### 1. Start the backend (Terminal 1)

With the virtual environment activated, run the command for your shell.
The cookie setting enables HTTP for loopback development.

```powershell
$env:STUDYSYNC_SECURE_COOKIE = '0'
python -m uvicorn backend.main:app --reload --host 127.0.0.1 --port 8000
```

```bash
STUDYSYNC_SECURE_COOKIE=0 python -m uvicorn backend.main:app --reload --host 127.0.0.1 --port 8000
```
The API is available at http://127.0.0.1:8000. Interactive API documentation is at http://127.0.0.1:8000/docs. 

Keep this terminal running while using the app.

### 2. Start the frontend (Terminal 2)

In a second terminal, from the repository root:

```bash
npm run dev
```

Open the local URL printed by Vite, usually `http://localhost:5173`. The backend allows the default Vite local origins on ports 5173–5175.

To stop either server, press `Ctrl+C` in its terminal. SQLite accounts, sessions, and events survive backend restarts.

### Account email setup

Set these environment variables on the backend before starting it. Use a mail
provider that supports SMTP with STARTTLS.

| Variable | Value |
| --- | --- |
| `STUDYSYNC_PUBLIC_ORIGIN` | Frontend origin users open, such as `http://localhost:5173` locally or your HTTPS production origin |
| `STUDYSYNC_SMTP_HOST` | SMTP server hostname |
| `STUDYSYNC_SMTP_PORT` | STARTTLS port, defaults to `587` |
| `STUDYSYNC_SMTP_FROM` | Sender address authorized by your mail provider |
| `STUDYSYNC_SMTP_USERNAME` and `STUDYSYNC_SMTP_PASSWORD` | Provider credentials. Set both for an authenticated server and keep them in backend environment secrets. |

New and existing accounts need to verify their email before accessing the
planner. Users can choose **Resend verification email** on the account creation
form. The verification link asks for the account password and expires after 24
hours. **Forgot password?** sends a link valid for 30 minutes. Completing a
password reset verifies the address and signs that account out on all devices.
If email delivery fails, check the backend log and request another link.

## Study schedule

Open **Study schedule** after adding assignments or exams and recording busy
times on the calendar. The timeline plans unfinished work due within seven
days and reserves 30 minutes per assignment and 60 minutes per exam. Sessions
fit around calendar commitments and finish by their deadlines. Overdue work and
items that cannot fit appear under **Unscheduled items**.

**Refresh schedule** recalculates from the current time and cycles through
feasible swaps between sessions with the same priority. **Mark complete**
saves completion through the API and regenerates the timeline. The generator
validates calendar inputs before allocating time and displays an error if it
encounters invalid records or duplicate IDs.

## Development commands

### Frontend tests

These tests use Node.js/npm and do **not** require Python, a running backend, or a Python virtual environment. From the repository root, install the locked JavaScript dependencies (once per checkout), then run the Vitest suite:

```bash
npm run test:run
```
If you have not installed the frontend dependencies yet, run npm ci first.

`npm test` runs the same one-shot test suite. `npm run test:watch` keeps Vitest running and watches for changes. GitHub Actions runs `npm run test:run`.

Run `npm run test:run -- test/CWE20schedulegeneration.test.js` to run the
schedule input validation tests on their own.

### Backend Tests

These tests use Python and do **not** require Node.js/npm or a running backend server.

From the repository root, create and activate the virtual environment as described in Prerequisites and Installation and ensure the backend dependencies are installed.

To activate the environment:

**macOS/Linux**

```bash
source .venv/bin/activate
```

**Windows PowerShell**

```powershell
.venv\Scripts\Activate.ps1
```

With the virtual environment activated, run unit tests as follows:

**Windows (PowerShell)**

```powershell
python -m unittest discover -s test/backend_tests -p "test_*.py"
```

**macOS/Linux**

```bash
python -m unittest discover -s test/backend_tests -p "test_*.py"
```

When finished, deactivate the virtual environment:

```bash
deactivate
```

### Frontend quality checks

These optional checks also use Node.js/npm:

```bash
npm run lint
npm run build
```

## CI/CD and production hosting

The workflow is [`.github/workflows/ci.yml`](.github/workflows/ci.yml). On pushes and pull requests, it installs Node.js dependencies, runs linting, builds the frontend, and runs the frontend tests. On `main`, it also verifies the production deployment status in AWS Amplify.

AWS and deployment values are configured as GitHub Actions **variables** for the `production` environment: `AWS_ROLE_ARN`, `AWS_REGION`, `AMPLIFY_APP_ID`, and `PRODUCTION_URL`. The IAM role must trust the GitHub OIDC provider and allow the Amplify deployment action to update the app.

AWS Amplify hosts the frontend. Production routes `/api/*` to a separate
FastAPI backend on EC2 through the frontend's HTTPS origin. Keep Secure cookies
enabled and leave `VITE_API_URL` unset in this same-origin setup.

## Current limitations and next steps

- Maintain backups for the hosted SQLite database. Authentication throttling is per backend process.
- Canvas import uses an OU Canvas access token and adds records when requested. Repeating an import can create duplicates.

## Development workflow

The project uses Scrum and feature branches. Changes should be tested, pushed to GitHub, and reviewed in a pull request before merging into `main`.

## Backlog

Our backlog is tracked in GitHub Issues so the team can add, prioritize, and assign work as new features and tasks are identified. The current backlog includes planned enhancements, sprint items, and open engineering tasks for future development.

View the active backlog, sprint tracking, and kanban board here:

- [GitHub Issues](https://github.com/Software-Engineering-group-J/Calendar-Application/issues)
- [Sprint 2 milestone / backlog](https://github.com/Software-Engineering-group-J/Calendar-Application/milestone/2)
- [Kanban board](https://github.com/orgs/Software-Engineering-group-J/projects/1/views/1)

## Group scheduling demo

Each event has a **Show as: Busy / Free** setting, independent of participant
count. Busy is the default (including older saved events). Overlapping busy
events are rejected for both personal and group events. Free events may overlap
and do not block later bookings. The setting applies to the entire event and
all its participants; to represent partial attendance, record only the actual
busy interval as a separate event. Editing preserves this setting.

Open **Group scheduling** from the main navigation, or go directly to
`/#group-scheduling`. The default **Calendar** page shows the API-backed Team
Schedule. Browser back/forward works between Calendar, Study schedule, and
Group scheduling.

The **Group scheduling** page stores participant availability in SQLite.
Search for verified StudySync usernames when selecting participants. Sign in
to the same account to load your schedule from another browser.

1. Create a busy entry for Jordan from 10–11 AM with Jordan as the only
   selected participant.
2. Propose a group event from 10:30–11:30 AM with Alex, Sam, and Jordan
   selected. The app rejects the overlap and names Jordan.
3. Move the group event to 11 AM–noon and save it. Back-to-back events can
   share an end and start time.
4. Refresh the page. The saved group event appears in purple on the selected
   participants' calendars. Select it to edit or delete it in Group scheduling.

A single-participant planning entry appears on the organizer's calendar if
the organizer is selected. Shared group events appear on selected
participants' calendars.

`src/groupEvents.js` exports `compareCalendars(schedule)`, used by the
scheduling form and compatibility tests. Run `npm test` to check availability
rules, account search, and the calendar workflow. The application needs a
reachable backend to load and save schedules.

## Team

- Diego Arauz
- Carlos Garcia
- Andrew Nguyen
- Jon Pack
- Zachary Pursell
