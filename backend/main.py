from __future__ import annotations
from backend.cwe20_event_validation import validate_calendar_event


from datetime import datetime, timedelta, timezone
from enum import Enum
from typing import Optional

from fastapi import Depends, FastAPI, HTTPException, Query, Request, status
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from backend.auth import get_event_session, router as auth_router
from backend.cwe770_notification_rate_limit import router as notification_router
from backend.group_schedule import router as group_schedule_router
from pydantic import BaseModel, Field, ValidationError
from contextlib import asynccontextmanager
from backend.models.event import EventRecord
from backend.database import create_tables
from sqlmodel import Session, select
# for canvas
if __package__:
    from .canvasConnection import canvasConnection
else:
    from canvasConnection import canvasConnection

# for type hinting
from canvasapi.assignment import Assignment
from canvasapi.calendar_event import CalendarEvent
from canvasapi.quiz import Quiz
from canvasapi.new_quiz import NewQuiz

# ============================================================
# STUDYSYNC API CONFIGURATION
# ============================================================

@asynccontextmanager
async def lifespan(app: FastAPI):
    create_tables()
    yield

app = FastAPI(
    title="StudySync API",
    description=(
        "Backend API for the StudySync academic planner. "
        "Manage calendar events, priorities, categories, "
        "study sessions, and scheduling conflicts."
    ),
    version="1.0.0",
    lifespan=lifespan,
)


app.include_router(auth_router)
app.include_router(group_schedule_router)
app.include_router(notification_router)


@app.exception_handler(RequestValidationError)
async def validation_error(request: Request, exc: RequestValidationError):
    if request.url.path.startswith("/api/auth/") or request.url.path == "/api/events/pullFromCanvas":
        return JSONResponse({"detail": "Check the submitted fields and try again."}, status_code=422)
    return await request_validation_exception_handler(request, exc)


@app.middleware("http")
async def prevent_api_caching(request: Request, call_next):
    response = await call_next(request)
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


# ============================================================
# EVENT CATEGORIES AND PRIORITIES
# ============================================================

class Priority(str, Enum):
    low = "low"
    medium = "medium"
    high = "high"
    urgent = "urgent"


class Category(str, Enum):
    study = "study"
    assignment = "assignment"
    exam = "exam"
    course = "course"
    meeting = "meeting"
    personal = "personal"
    other = "other"


class EventStatus(str, Enum):
    pending = "pending"
    in_progress = "in_progress"
    completed = "completed"
    cancelled = "cancelled"


# ============================================================
# PYDANTIC DATA MODELS
# ============================================================

class EventInput(BaseModel):
    title: str = Field(..., min_length=1, max_length=200)
    description: str = ""

    start: datetime
    end: datetime

    priority: Priority = Priority.medium
    category: Category = Category.other
    status: EventStatus = EventStatus.pending

    location: Optional[str] = None
    course: Optional[str] = None
    color: Optional[str] = None

    completed: bool = False


class Event(EventInput):
    id: str


class EventUpdate(BaseModel):
    title: Optional[str] = None
    description: Optional[str] = None

    start: Optional[datetime] = None
    end: Optional[datetime] = None

    priority: Optional[Priority] = None
    category: Optional[Category] = None
    status: Optional[EventStatus] = None

    location: Optional[str] = None
    course: Optional[str] = None
    color: Optional[str] = None

    completed: Optional[bool] = None

class apiKeyMessage(BaseModel):
    key: str = Field(min_length=1, max_length=512)

# ============================================================
# DATABASE STORAGE
# ============================================================

def account_events(session: Session):
    return select(EventRecord).where(EventRecord.account_id == session.info.get("account_id"))

# ============================================================
# TIMEOPS HELPER FUNCTIONS
# ============================================================

def validate_event_times(start: datetime, end: datetime):
    if (start.tzinfo is None) != (end.tzinfo is None):
        raise HTTPException(
            status_code=422,
            detail="Start and end must both include timezones or both omit them.",
        )

    if end <= start:
        raise HTTPException(
            status_code=422,
            detail="Event end time must be after start time.",
        )


def event_duration_hours(event: Event) -> float:
    duration = event.end - event.start
    return duration.total_seconds() / 3600


def event_overlaps(first: Event, second: Event) -> bool:
    return (
        normalized_utc(first.start) < normalized_utc(second.end)
        and normalized_utc(second.start) < normalized_utc(first.end)
    )


def get_event_or_404(event_id: str, session: Session) -> EventRecord:
    event = session.get(EventRecord, event_id)

    if event is None or event.account_id != session.info.get("account_id"):
        raise HTTPException(
            status_code=404,
            detail="Event not found.",
        )

    return event


def normalized_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)

    return value.astimezone(timezone.utc)


def database_values(event: EventInput) -> dict:
    values = event.model_dump()
    # Store UTC in SQLite, whose datetime columns do not retain offsets.
    values['start'] = normalized_utc(event.start).replace(tzinfo=None)
    values['end'] = normalized_utc(event.end).replace(tzinfo=None)
    return values

# ============================================================
# CANVAS HELPER METHODS
# ============================================================

def calendar_event_to_event_input( canvas_event: CalendarEvent ) -> EventInput:
    '''Converts Canvas calendar events to the EventInput data model.
    Sensible defaults for event status, priority, and category are set and labelled (since there is no true analog for them.)
    NOTE: This method makes no effort to handle events that exist in the past.'''
    workflow_state = getattr(
        canvas_event,
        "workflow_state",
        "deleted"
    )

    match workflow_state: #Workflow_state exists, else getattr would have raised an error
        case "active":
            event_status = EventStatus.pending
        case "locked": #Assume that locked = event date has passed
            event_status = EventStatus.completed
        case _: #Same as case "deleted"
            event_status = EventStatus.cancelled

    return EventInput(
        title=canvas_event.title,
        description=getattr(
            canvas_event,
            "description",
            "",
        ) or "No description provided.",
        start=canvas_event.start_at_date, #start_at is string format, canvasapi stores datetime as start_at_date
        end=canvas_event.end_at_date,
        priority=Priority.medium, #Default
        category=Category.other, #Default
        status=event_status,
        location=getattr(
            canvas_event,
            "location_name",
            None,
        ),
        course=getattr(
            canvas_event,
            "context_name",
            None,
        ),
        completed = (workflow_state == "locked"), #This is the same assumption we made above
    )

def assignment_or_quiz_to_event_input(canvasapiobject: Assignment|Quiz|NewQuiz) -> EventInput:
    '''Converts Assignment, Quiz, and NewQuiz objects to EventInputs using reasonable defaults.
    NOTE: This conversion is one way and takes advantage of overlapping fields.
    It does not meaningfully represent the differences between these classes.'''

    #Sanity check: TEMPORARILY DISABLED FOR USE W/ DUMMY CLASS
    #if type(canvasapiobject) not in [Assignment, Quiz, NewQuiz]:
    #    raise TypeError(f"assignment_or_quiz_to_event_input: Type '{type(canvasapiobject)}' is not Assignment, Quiz, or NewQuiz")

    #Grab the desired event interval
    start = (
        getattr(canvasapiobject, "unlock_at_date", None)
        or getattr(canvasapiobject, "due_at_date", None)
        or getattr(canvasapiobject, "lock_at_date", None)
        or getattr(canvasapiobject, "created_at_date", None)
    )

    if start is None:
        raise ValueError(
            "Assignment cannot be converted because it has no unlock_at, due_at, or lock_at value."
        )

    end = (
        getattr(canvasapiobject, "due_at_date", None)
        or getattr(canvasapiobject, "lock_at_date", None)
        or start
    )

    if end < start:
        raise ValueError("assignment_or_quiz_to_event_input: End time is before start time!")

    if end is start: #normalize as one second interval when start and end are the same
        end = start + timedelta(seconds = 1)

    #Match specific values based on the type of canvasapiobject
    #Values that vary: title, description, priority, category
    if type(canvasapiobject) is Assignment:
        event_title = canvasapiobject.name
        event_description = getattr(canvasapiobject, "description", "") or ""
        event_priority = Priority.medium
        event_category = Category.assignment

    elif type(canvasapiobject) is Quiz:
        event_title = canvasapiobject.title
        event_description = getattr(canvasapiobject, "description", "") or ""
        event_priority = Priority.high
        event_category = Category.exam

    else: #Assumed type is newQuiz
        event_title = canvasapiobject.title
        event_description = getattr(canvasapiobject, "instructions", "") or ""
        event_priority = Priority.high
        event_category = Category.exam

    course_id = getattr(canvasapiobject, "course_id", None)


    return EventInput(
        title=event_title,
        description=event_description, #dynamic
        start=start,
        end=end,
        priority=event_priority, #dynamic default
        category=event_category, #dynamic default
        status=EventStatus.pending, #default
        location=None, #default
        course=str(course_id) if course_id is not None else None,
        completed=False,
    )

# ============================================================
# HOME AND HEALTH CHECK
# ============================================================

@app.get("/")
def home():
    return {
        "application": "StudySync",
        "message": "StudySync backend is running!",
        "version": "1.0.0",
        "documentation": "/docs",
    }


@app.get("/api/health")
def health_check():
    return {
        "status": "healthy",
        "service": "StudySync API",
    }


# ============================================================
# GET ALL EVENTS WITH FILTERING
# ============================================================

@app.get("/api/events")
def get_events(
    category: Optional[Category] = None,
    priority: Optional[Priority] = None,
    status_filter: Optional[EventStatus] = Query(
        default=None,
        alias="status",
    ),
    completed: Optional[bool] = None,
    search: Optional[str] = None,
    session: Session = Depends(get_event_session),
):
    result = session.exec(account_events(session)).all()

    if category is not None:
        result = [
            event for event in result
            if event.category == category
        ]

    if priority is not None:
        result = [
            event for event in result
            if event.priority == priority
        ]

    if status_filter is not None:
        result = [
            event for event in result
            if event.status == status_filter
        ]

    if completed is not None:
        result = [
            event for event in result
            if event.completed == completed
        ]

    if search:
        keyword = search.lower()

        result = [
            event for event in result
            if (
                keyword in event.title.lower()
                or keyword in event.description.lower()
                or keyword in (event.course or "").lower()
            )
        ]

    result.sort(key=lambda event: normalized_utc(event.start))

    return {
        "total": len(result),
        "events": result,
    }


# ============================================================
# UPCOMING EVENTS
# ============================================================

@app.get("/api/events/upcoming")
def get_upcoming_events(
    days: int = Query(default=7, ge=1, le=365),
    session: Session = Depends(get_event_session),
):
    now = datetime.now(timezone.utc)
    cutoff = now + timedelta(days=days)

    upcoming = [
        event
        for event in session.exec(account_events(session)).all()
        if (
            now <= normalized_utc(event.start) <= cutoff
            and not event.completed
            and event.status != EventStatus.cancelled
        )
    ]

    upcoming.sort(
        key=lambda event: normalized_utc(event.start)
    )

    return {
        "days": days,
        "total": len(upcoming),
        "events": upcoming,
    }


# ============================================================
# SCHEDULING CONFLICT DETECTION
# ============================================================

@app.get("/api/events/conflicts")
def get_event_conflicts(session: Session = Depends(get_event_session)):
    event_list = [
        event
        for event in session.exec(account_events(session)).all()
        if event.status != EventStatus.cancelled
    ]

    conflicts = []

    for i in range(len(event_list)):
        for j in range(i + 1, len(event_list)):
            first = event_list[i]
            second = event_list[j]

            if event_overlaps(first, second):
                conflicts.append({
                    "first_event": first,
                    "second_event": second,
                    "message": (
                        f"'{first.title}' overlaps "
                        f"with '{second.title}'."
                    ),
                })

    return {
        "total_conflicts": len(conflicts),
        "conflicts": conflicts,
    }


# ============================================================
# STUDY TIME STATISTICS
# ============================================================

@app.get("/api/stats/study-time")
def get_study_time(
    days: int = Query(default=7, ge=1, le=365),
    session: Session = Depends(get_event_session),
):
    now = datetime.now(timezone.utc)
    window_start = now - timedelta(days=days)

    study_events = [
        event
        for event in session.exec(account_events(session)).all()
        if (
            event.category == Category.study
            and event.status != EventStatus.cancelled
            and normalized_utc(event.end) >= window_start
            and normalized_utc(event.start) <= now
        )
    ]

    total_hours = 0.0
    completed_hours = 0.0
    by_course = {}

    for event in study_events:
        # Count only the portion within the requested window.
        start = max(normalized_utc(event.start), window_start)
        end = min(normalized_utc(event.end), now)

        hours = max(
            0.0,
            (end - start).total_seconds() / 3600,
        )

        total_hours += hours

        if event.completed:
            completed_hours += hours

        course_name = event.course or "Unassigned"

        by_course[course_name] = (
            by_course.get(course_name, 0.0) + hours
        )

    return {
        "period_days": days,
        "study_sessions": len(study_events),
        "scheduled_study_hours": round(total_hours, 2),
        "completed_study_hours": round(completed_hours, 2),
        "hours_by_course": {
            course: round(hours, 2)
            for course, hours in by_course.items()
        },
    }


# ============================================================
# GENERAL CALENDAR STATISTICS
# ============================================================

@app.get("/api/stats/overview")
def get_statistics(session: Session = Depends(get_event_session)):
    event_list = session.exec(account_events(session)).all()

    by_category = {
        category.value: sum(
            event.category == category
            for event in event_list
        )
        for category in Category
    }

    by_priority = {
        priority.value: sum(
            event.priority == priority
            for event in event_list
        )
        for priority in Priority
    }

    completed_events = sum(
        event.completed for event in event_list
    )

    total_events = len(event_list)

    completion_rate = (
        completed_events / total_events * 100
        if total_events > 0
        else 0
    )

    return {
        "total_events": total_events,
        "completed_events": completed_events,
        "pending_events": total_events - completed_events,
        "completion_rate": round(completion_rate, 2),
        "events_by_category": by_category,
        "events_by_priority": by_priority,
    }


# ============================================================
# GET A SINGLE EVENT
# ============================================================

@app.get("/api/events/{event_id}", response_model=Event)
def get_event(event_id: str, session: Session = Depends(get_event_session)):
    return get_event_or_404(event_id, session)



# ============================================================
# CREATE A NEW EVENT
# ============================================================

@app.post(
    "/api/events",
    response_model=Event,
    status_code=status.HTTP_201_CREATED,
)
def create_event(
    event_data: EventInput,
    session: Session = Depends(get_event_session),
):
    # CWE-20: Improper Input Validation
    validate_calendar_event(
        event_data.title,
        event_data.description,
    )

    validate_event_times(event_data.start, event_data.end)

    new_event = EventRecord(account_id=session.info.get("account_id"), **database_values(event_data))

    session.add(new_event)
    session.commit()
    session.refresh(new_event)

    return new_event



# ============================================================
# UPDATE AN EXISTING EVENT
# ============================================================

@app.put("/api/events/{event_id}", response_model=Event)
def update_event(
    event_id: str,
    event_data: EventInput,
    session: Session = Depends(get_event_session),
):
    updated_event = get_event_or_404(event_id, session)

    validate_calendar_event(event_data.title, event_data.description)
    validate_event_times(
        event_data.start,
        event_data.end,
    )

    for field, value in database_values(event_data).items():
        setattr(updated_event, field, value)
    session.add(updated_event)
    session.commit()
    session.refresh(updated_event)

    return updated_event


# ============================================================
# PARTIALLY UPDATE AN EVENT
# ============================================================

@app.patch("/api/events/{event_id}", response_model=Event)
def patch_event(
    event_id: str,
    event_data: EventUpdate,
    session: Session = Depends(get_event_session),
):
    existing = get_event_or_404(event_id, session)

    changes = event_data.model_dump(
        exclude_unset=True
    )

    updated_data = existing.model_dump()
    updated_data.update(changes)

    try:
        updated_event = Event(**updated_data)
    except ValidationError:
        raise HTTPException(status_code=422, detail="Invalid event fields.")

    validate_calendar_event(updated_event.title, updated_event.description)
    validate_event_times(
        updated_event.start,
        updated_event.end,
    )

    for field, value in database_values(updated_event).items():
        if field != 'id':
            setattr(existing, field, value)
    session.add(existing)
    session.commit()
    session.refresh(existing)
    return existing


# ============================================================
# MARK EVENT AS COMPLETED
# ============================================================

@app.patch(
    "/api/events/{event_id}/complete",
    response_model=Event,
)
def complete_event(event_id: str, session: Session = Depends(get_event_session)):
    event = get_event_or_404(event_id, session)

    event.completed = True
    event.status = EventStatus.completed

    session.add(event)
    session.commit()
    session.refresh(event)

    return event


# ============================================================
# DELETE AN EVENT
# ============================================================

@app.delete("/api/events/{event_id}")
def delete_event(event_id: str, session: Session = Depends(get_event_session)):
    event = get_event_or_404(event_id, session)
    session.delete(event)
    session.commit()

    return {
        "message": "Event deleted successfully.",
        "id": event_id,
    }

# ============================================================
# Handle events from Canvas
# ============================================================
@app.post("/api/events/pullFromCanvas")
def pullFromCanvas(
    CANVAS_API_KEY: apiKeyMessage,
    session: Session = Depends(get_event_session),
):

    '''Creates a new canvasConnection object from an API key, then reads and adds all assignments and quizzes as events.'''

    CANVAS_API_KEY = CANVAS_API_KEY.key

    workingConnection = canvasConnection(CANVAS_API_KEY)
    convertedEvents: list(EventInput) = [] #Storage for converted Assignments/Quizzes

    #Try to load a bajillion courses, since this was written before I learned PaginatedList is (technically) iterable
    workingConnection.loadCourses(untilFound = 1000)
    workingConnection.loadCalendarEvents()


    #Collect the three Canvas object types into their own lists
    workingCourses = workingConnection.getLoadedCourses().keys()

    assignmentsToAddList = []
    quizzesToAddList = []
    calendarEventsToAddList = workingConnection.getCalendarEvents()

    for courseID in workingCourses:
        courseContents = workingConnection.getContentsOfCourse(courseID)
        assignmentsToAddList += courseContents["assignments"]
        quizzesToAddList += courseContents["quizzes"]

    #Iterate through lists, converting and combining into a unified EventInput list
    #Right now, we are avoiding elements that don't have any date
    for assignment in assignmentsToAddList:
        try:
            convertedEvents.append( assignment_or_quiz_to_event_input(assignment) )
        except ValueError as e:
            pass
    for quiz in quizzesToAddList:
        try:
            convertedEvents.append( assignment_or_quiz_to_event_input(quiz) )
        except ValueError as e:
            pass
    for calendarEvent in calendarEventsToAddList:
        try:
            convertedEvents.append( calendar_event_to_event_input(calendarEvent) )
        except ValueError as e:
            pass

    # Commit the whole import together so failures do not leave a partial batch.
    records = [
        EventRecord(account_id=session.info.get("account_id"), **database_values(event))
        for event in convertedEvents
    ]
    try:
        session.add_all(records)
        session.commit()
    except Exception:
        session.rollback()
        raise


    return {"message": "Events pulled from Canvas."}
