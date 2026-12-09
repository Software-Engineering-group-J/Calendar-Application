from datetime import datetime
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import AwareDatetime, BaseModel, Field, ValidationError, model_validator
from sqlalchemy import func
from sqlalchemy.dialects.sqlite import insert
from sqlmodel import Session, select, update

from backend.auth import get_event_session
from backend.models.account import Account
from backend.models.group_schedule import GroupEventMember, GroupScheduleRecord

router = APIRouter(prefix="/api/group-schedule")


class Participant(BaseModel):
    id: str = Field(min_length=1)
    name: str = Field(min_length=1, max_length=100)
    accountId: str | None = None


class GroupEventDetails(BaseModel):
    title: str = Field(min_length=1, max_length=200)
    description: str = Field(default="", max_length=1000)
    start: AwareDatetime
    end: AwareDatetime
    busy: bool = True


class GroupEvent(GroupEventDetails):
    id: str = Field(min_length=1)
    participantIds: list[str] = Field(min_length=1)
    shared: bool = False


class Schedule(BaseModel):
    participants: list[Participant] = Field(default_factory=list)
    events: list[GroupEvent] = Field(default_factory=list)

    @model_validator(mode="after")
    def validate_schedule(self):
        participant_ids = {participant.id for participant in self.participants}
        names = {participant.name.strip().lower() for participant in self.participants}
        if "" in names or len(names) != len(self.participants) or len(participant_ids) != len(self.participants):
            raise ValueError("Use a unique name and ID for each participant.")
        if len({event.id for event in self.events}) != len(self.events):
            raise ValueError("Each event must have a unique ID.")

        busy_until: dict[str, datetime] = {}
        for event in sorted(self.events, key=lambda event: event.start):
            selected = set(event.participantIds)
            if not event.title.strip() or event.end <= event.start:
                raise ValueError("Enter an event title and choose an end time after the start.")
            if not selected <= participant_ids or len(selected) != len(event.participantIds):
                raise ValueError("Select valid participants for each event.")
            if event.busy:
                for participant_id in selected:
                    if participant_id in busy_until and event.start < busy_until[participant_id]:
                        raise ValueError("A participant has overlapping busy events.")
                    busy_until[participant_id] = event.end
        return self


class VersionedSchedule(Schedule):
    revision: int = Field(ge=0)


class ScheduleUpdate(VersionedSchedule):
    importLegacy: bool = False
    saveEventId: str | None = None


class SharedEvent(GroupEvent):
    organizerId: str
    participantNames: list[str]


class SharedEventEditor(BaseModel):
    revision: int
    event: GroupEvent
    participants: list[Participant]


class SharedEventUpdate(GroupEventDetails):
    revision: int = Field(ge=0)
    accountIds: list[str] = Field(min_length=1)


@router.get("/members")
def search_members(q: str = Query(min_length=1, max_length=100), session: Session = Depends(get_event_session)):
    query = q.strip()
    if not query:
        return []
    matches = session.exec(
        select(Account.id, Account.name)
        .where(Account.email_verified.is_(True), func.instr(func.lower(Account.name), func.lower(query)) == 1)
        .order_by(func.lower(Account.name), Account.id)
        .limit(10)
    )
    return [{"id": account_id, "name": name} for account_id, name in matches]


@router.get("/shared", response_model=list[SharedEvent])
def read_shared_events(session: Session = Depends(get_event_session)):
    account_id = session.info["account_id"]
    memberships = session.exec(
        select(GroupEventMember, GroupScheduleRecord)
        .join(GroupScheduleRecord, GroupScheduleRecord.account_id == GroupEventMember.organizer_id)
        .where(GroupEventMember.account_id == account_id)
    ).all()
    schedules = {}
    shared = []
    for member, record in memberships:
        if record.account_id not in schedules:
            schedules[record.account_id] = (
                {event["id"]: event for event in record.schedule["events"]},
                {participant["id"]: participant for participant in record.schedule["participants"]},
            )
        events, participants = schedules[record.account_id]
        event = events.get(member.event_id)
        if not event or not event.get("shared") or not any(
            participants[participant_id].get("accountId") == account_id for participant_id in event["participantIds"]
        ):
            continue
        shared.append(SharedEvent(
            **event, organizerId=member.organizer_id,
            participantNames=[participants[participant_id]["name"] for participant_id in event["participantIds"]],
        ))
    return sorted(shared, key=lambda event: (event.start, event.organizerId, event.id))


def _read_schedule(account_id: str, session: Session) -> VersionedSchedule:
    record = session.get(GroupScheduleRecord, account_id)
    if record is None:
        return VersionedSchedule(revision=0)
    return VersionedSchedule(revision=record.revision, **record.schedule)


def _shared_event_for_member(organizer_id: str, event_id: str, session: Session):
    account_id = session.info["account_id"]
    if session.get(GroupEventMember, (organizer_id, event_id, account_id)) is None:
        raise HTTPException(404, "Shared group event not found.")
    schedule = _read_schedule(organizer_id, session)
    event = next((event for event in schedule.events if event.id == event_id and event.shared), None)
    if event is not None:
        participants = [participant for participant in schedule.participants if participant.id in event.participantIds]
        if any(participant.accountId == account_id for participant in participants):
            return schedule, event, participants
    raise HTTPException(404, "Shared group event not found.")


@router.get("/shared/event", response_model=SharedEventEditor)
def read_shared_event(
    organizer_id: str = Query(alias="organizerId", min_length=1),
    event_id: str = Query(alias="eventId", min_length=1),
    session: Session = Depends(get_event_session),
):
    schedule, event, participants = _shared_event_for_member(organizer_id, event_id, session)
    return SharedEventEditor(revision=schedule.revision, event=event, participants=participants)


@router.put("/shared/event", status_code=204)
def update_shared_event(
    data: SharedEventUpdate,
    organizer_id: str = Query(alias="organizerId", min_length=1),
    event_id: str = Query(alias="eventId", min_length=1),
    session: Session = Depends(get_event_session),
):
    schedule, event, _ = _shared_event_for_member(organizer_id, event_id, session)
    if schedule.revision != data.revision:
        raise HTTPException(409, "This group schedule changed. Reopen the event before trying again.")

    unique_ids = set(data.accountIds)
    accounts = _verified_accounts(unique_ids, session)
    if len(unique_ids) != len(data.accountIds) or accounts.keys() != unique_ids:
        raise HTTPException(422, "Choose distinct, verified StudySync accounts.")
    roster = {participant.accountId: participant for participant in schedule.participants if participant.accountId}
    participant_ids = []
    for account_id in data.accountIds:
        participant = roster.get(account_id)
        if participant is None:
            participant = next((
                item for item in schedule.participants if item.accountId is None
                and item.name.strip().lower() == accounts[account_id].lower()
            ), None)
            if participant is None:
                participant = Participant(id=str(uuid4()), name=accounts[account_id], accountId=account_id)
                schedule.participants.append(participant)
            else:
                participant.accountId = account_id
        participant_ids.append(participant.id)

    details = data.model_dump(exclude={"revision", "accountIds"})
    updated = event.model_copy(update={**details, "participantIds": participant_ids})
    try:
        payload = ScheduleUpdate(
            revision=data.revision, participants=schedule.participants, saveEventId=event_id,
            events=[updated if item.id == event_id else item for item in schedule.events],
        )
    except ValidationError as error:
        raise HTTPException(422, error.errors()[0]["msg"]) from error
    _save_schedule(payload, organizer_id, session)
    return Response(status_code=204)


@router.delete("/shared/event", status_code=204)
def delete_shared_event(
    organizer_id: str = Query(alias="organizerId", min_length=1),
    event_id: str = Query(alias="eventId", min_length=1),
    revision: int = Query(ge=0),
    session: Session = Depends(get_event_session),
):
    schedule, event, _ = _shared_event_for_member(organizer_id, event_id, session)
    if schedule.revision != revision:
        raise HTTPException(409, "This group schedule changed. Reopen the event before trying again.")
    _save_schedule(ScheduleUpdate(
        revision=revision,
        participants=schedule.participants,
        events=[item for item in schedule.events if item.id != event.id],
    ), organizer_id, session)
    return Response(status_code=204)


def _verified_accounts(account_ids: set[str], session: Session) -> dict[str, str]:
    if not account_ids:
        return {}
    return dict(session.exec(select(Account.id, Account.name).where(
        Account.id.in_(account_ids), Account.email_verified.is_(True),
    )).all())


@router.get("", response_model=VersionedSchedule)
def read_schedule(session: Session = Depends(get_event_session)):
    return _read_schedule(session.info["account_id"], session)


@router.put("", response_model=VersionedSchedule)
def save_schedule(data: ScheduleUpdate, session: Session = Depends(get_event_session)):
    return _save_schedule(data, session.info["account_id"], session)


def _save_schedule(data: ScheduleUpdate, account_id: str, session: Session) -> VersionedSchedule:
    previous = _read_schedule(account_id, session)
    if previous.revision != data.revision:
        raise HTTPException(409, "The schedule changed in another session. Review the latest schedule and try again.")
    legacy_import = data.importLegacy and data.revision == 0 and previous.revision == 0
    previous_participants = {participant.id: participant for participant in previous.participants}
    previous_events = {event.id: event for event in previous.events}
    linked_ids = {participant.accountId for participant in data.participants if participant.accountId}
    if legacy_import and linked_ids:
        raise HTTPException(422, "Link imported participants after importing the schedule.")
    accounts = _verified_accounts(linked_ids, session)
    participant_accounts = {}
    for participant in data.participants:
        if participant.accountId in accounts:
            participant.name = accounts[participant.accountId]
            participant_accounts[participant.id] = participant.accountId
        elif participant != previous_participants.get(participant.id) and not (legacy_import and participant.accountId is None):
            raise HTTPException(422, "Choose participants from verified StudySync accounts.")
    if len(set(participant_accounts.values())) != len(participant_accounts):
        raise HTTPException(422, "Add each StudySync account only once.")

    if len({participant.name.strip().lower() for participant in data.participants}) != len(data.participants):
        raise HTTPException(422, "Choose a distinct account for each participant.")

    memberships = set()
    for event in data.events:
        old_event = previous_events.get(event.id)
        event.shared = old_event.shared if old_event else False
        saving_event = event.id == data.saveEventId or event != old_event
        members = {participant_accounts.get(participant_id) for participant_id in event.participantIds}
        if None in members:
            if saving_event and not legacy_import:
                raise HTTPException(422, "Choose verified StudySync accounts for everyone in the event.")
            continue
        event.shared = event.shared or (len(event.participantIds) >= 2 and saving_event)
        if event.shared:
            memberships.update((event.id, member_id) for member_id in members if member_id != account_id)

    schedule = data.model_dump(mode="json", exclude={"revision", "importLegacy", "saveEventId"})
    revision = data.revision + 1

    if data.revision == 0:
        statement = insert(GroupScheduleRecord).values(
            account_id=account_id, revision=revision, schedule=schedule,
        ).on_conflict_do_nothing(index_elements=["account_id"])
    else:
        statement = update(GroupScheduleRecord).where(
            GroupScheduleRecord.account_id == account_id,
            GroupScheduleRecord.revision == data.revision,
        ).values(revision=revision, schedule=schedule)

    if session.execute(statement.returning(GroupScheduleRecord.revision)).scalar_one_or_none() is None:
        session.rollback()
        raise HTTPException(409, "The schedule changed in another session. Review the latest schedule and try again.")
    existing = session.exec(select(GroupEventMember).where(GroupEventMember.organizer_id == account_id)).all()
    for member in existing:
        if (member.event_id, member.account_id) not in memberships:
            session.delete(member)
    retained = {(member.event_id, member.account_id) for member in existing}
    session.add_all([
        GroupEventMember(organizer_id=account_id, event_id=event_id, account_id=member_id)
        for event_id, member_id in memberships - retained
    ])
    session.commit()
    return VersionedSchedule(revision=revision, **schedule)
