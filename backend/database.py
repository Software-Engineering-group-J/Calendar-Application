from itertools import count
from pathlib import Path

from sqlalchemy import inspect, text
from sqlmodel import Session, create_engine

from backend.models.account import Account, AccountEmailToken, AccountSession
from backend.models.event import EventRecord
from backend.models.group_schedule import GroupEventMember, GroupScheduleRecord


database_path = Path(__file__).resolve().parent / "studysync.db"
engine = create_engine(
    f"sqlite:///{database_path}",
    connect_args={"check_same_thread": False},
)


def ensure_unique_usernames(connection):
    if "ux_accounts_username" in {index[1] for index in connection.exec_driver_sql("PRAGMA index_list(accounts)")}:
        return

    # Keep the first account for each username and assign unused suffixes to later accounts.
    duplicates = connection.execute(text("""
        SELECT id, name FROM (
            SELECT id, name, rowid,
                   ROW_NUMBER() OVER (PARTITION BY lower(trim(name)) ORDER BY rowid) AS position
            FROM accounts
        ) WHERE position > 1 ORDER BY rowid
    """)).all()
    username_exists = text("SELECT 1 FROM accounts WHERE lower(trim(name)) = lower(trim(:name))")
    update_name = text("UPDATE accounts SET name = :name WHERE id = :id")
    for account_id, name in duplicates:
        for number in count(2):
            suffix = f"-{number}"
            candidate = name.strip()[:100 - len(suffix)].rstrip() + suffix
            if connection.execute(username_exists, {"name": candidate}).first() is None:
                connection.execute(update_name, {"name": candidate, "id": account_id})
                break

    connection.exec_driver_sql("CREATE UNIQUE INDEX ux_accounts_username ON accounts (lower(trim(name)))")


def create_tables():
    with engine.begin() as connection:
        # Serialize startup schema changes when multiple workers start together.
        connection.exec_driver_sql("BEGIN IMMEDIATE")
        EventRecord.metadata.create_all(
            connection, tables=[Account.__table__, AccountSession.__table__,
                                AccountEmailToken.__table__, EventRecord.__table__, GroupScheduleRecord.__table__,
                                GroupEventMember.__table__]
        )
        account_columns = {column["name"] for column in inspect(connection).get_columns("accounts")}
        if "email_verified" not in account_columns:
            connection.exec_driver_sql("ALTER TABLE accounts ADD COLUMN email_verified BOOLEAN NOT NULL DEFAULT 0")
        ensure_unique_usernames(connection)
        columns = {column["name"] for column in inspect(connection).get_columns("events")}
        if "color" not in columns:
            connection.exec_driver_sql("ALTER TABLE events ADD COLUMN color VARCHAR")
        if "account_id" not in columns:
            connection.exec_driver_sql(
                "ALTER TABLE events ADD COLUMN account_id VARCHAR REFERENCES accounts(id)"
            )
        connection.exec_driver_sql("CREATE INDEX IF NOT EXISTS ix_events_account_id ON events (account_id)")


def get_session():
    with Session(engine) as session:
        yield session
