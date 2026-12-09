from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import AwareDatetime, BaseModel, Field, model_validator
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


class GroupEvent(BaseModel):
    id: str = Field(min_length=1)
    title: str = Field(min_length=1, max_length=200)
    start: AwareDatetime
    end: AwareDatetime
    participantIds: list[str] = Field(min_length=1)
    busy: bool = True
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


@router.get("/members")
def search_members(q: str = Query(min_length=2, max_length=100), session: Session = Depends(get_event_session)):
    query = q.strip().lower()
    if len(query) < 2:
        return []
    matches = session.exec(
        select(Account.id, Account.name)
        .where(Account.email_verified.is_(True), func.lower(Account.name).startswith(query, autoescape=True))
        .order_by(func.lower(Account.name), Account.id)
        .limit(10)
    )
    return [{"id": account_id, "name": name} for account_id, name in matches]


@router.get("/shared", response_model=list[SharedEvent])
def read_shared_events(session: Session = Depends(get_event_session)):
    memberships = session.exec(
        select(GroupEventMember, GroupScheduleRecord)
        .join(GroupScheduleRecord, GroupScheduleRecord.account_id == GroupEventMember.organizer_id)
        .where(GroupEventMember.account_id == session.info["account_id"])
    ).all()
    schedules = {}
    shared = []
    for member, record in memberships:
        if record.account_id not in schedules:
            schedules[record.account_id] = (
                {event["id"]: event for event in record.schedule["events"]},
                {participant["id"]: participant["name"] for participant in record.schedule["participants"]},
            )
        events, names = schedules[record.account_id]
        event = events[member.event_id]
        shared.append(SharedEvent(
            **event, organizerId=member.organizer_id,
            participantNames=[names[participant_id] for participant_id in event["participantIds"]],
        ))
    return sorted(shared, key=lambda event: (event.start, event.organizerId, event.id))


@router.get("", response_model=VersionedSchedule)
def read_schedule(session: Session = Depends(get_event_session)):
    record = session.get(GroupScheduleRecord, session.info["account_id"])
    if record is None:
        return VersionedSchedule(revision=0)
    return VersionedSchedule(revision=record.revision, **record.schedule)


@router.put("", response_model=VersionedSchedule)
def save_schedule(data: ScheduleUpdate, session: Session = Depends(get_event_session)):
    account_id = session.info["account_id"]
    previous = read_schedule(session)
    if previous.revision != data.revision:
        raise HTTPException(409, "The schedule changed in another session. Review the latest schedule and try again.")
    legacy_import = data.importLegacy and data.revision == 0 and previous.revision == 0
    previous_participants = {participant.id: participant for participant in previous.participants}
    previous_events = {event.id: event for event in previous.events}
    linked_ids = {participant.accountId for participant in data.participants if participant.accountId}
    if legacy_import and linked_ids:
        raise HTTPException(422, "Link imported participants after importing the schedule.")
    accounts = {}
    if linked_ids:
        accounts = dict(session.exec(select(Account.id, Account.name).where(
            Account.id.in_(linked_ids), Account.email_verified.is_(True),
        )).all())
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
