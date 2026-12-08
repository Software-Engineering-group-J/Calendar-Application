from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException
from pydantic import AwareDatetime, BaseModel, Field, model_validator
from sqlalchemy.dialects.sqlite import insert
from sqlmodel import Session, update

from backend.auth import get_event_session
from backend.models.group_schedule import GroupScheduleRecord

router = APIRouter(prefix="/api/group-schedule")


class Participant(BaseModel):
    id: str = Field(min_length=1)
    name: str = Field(min_length=1, max_length=100)


class GroupEvent(BaseModel):
    id: str = Field(min_length=1)
    title: str = Field(min_length=1, max_length=200)
    start: AwareDatetime
    end: AwareDatetime
    participantIds: list[str] = Field(min_length=1)
    busy: bool = True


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


@router.get("", response_model=VersionedSchedule)
def read_schedule(session: Session = Depends(get_event_session)):
    record = session.get(GroupScheduleRecord, session.info["account_id"])
    if record is None:
        return VersionedSchedule(revision=0)
    return VersionedSchedule(revision=record.revision, **record.schedule)


@router.put("", response_model=VersionedSchedule)
def save_schedule(data: VersionedSchedule, session: Session = Depends(get_event_session)):
    account_id = session.info["account_id"]
    schedule = data.model_dump(mode="json", exclude={"revision"})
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
    session.commit()
    return VersionedSchedule(revision=revision, **schedule)
