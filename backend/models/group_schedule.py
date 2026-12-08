from sqlalchemy import JSON, Column
from sqlmodel import Field, SQLModel


class GroupScheduleRecord(SQLModel, table=True):
    __tablename__ = "group_schedules"

    account_id: str = Field(primary_key=True, foreign_key="accounts.id")
    revision: int
    schedule: dict = Field(sa_column=Column(JSON, nullable=False))
