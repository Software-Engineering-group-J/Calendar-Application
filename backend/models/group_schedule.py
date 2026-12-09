from sqlalchemy import JSON, Column
from sqlmodel import Field, SQLModel


class GroupScheduleRecord(SQLModel, table=True):
    __tablename__ = "group_schedules"

    account_id: str = Field(primary_key=True, foreign_key="accounts.id")
    revision: int
    schedule: dict = Field(sa_column=Column(JSON, nullable=False))


class GroupEventMember(SQLModel, table=True):
    __tablename__ = "group_event_members"

    organizer_id: str = Field(foreign_key="group_schedules.account_id", primary_key=True)
    event_id: str = Field(primary_key=True)
    account_id: str = Field(foreign_key="accounts.id", primary_key=True, index=True)
