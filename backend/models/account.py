from uuid import uuid4

from sqlmodel import Field, SQLModel


class Account(SQLModel, table=True):
    __tablename__ = "accounts"

    id: str = Field(default_factory=lambda: str(uuid4()), primary_key=True)
    name: str
    email: str = Field(unique=True)
    password_hash: str
    email_verified: bool = False


class AccountSession(SQLModel, table=True):
    __tablename__ = "account_sessions"

    token_hash: str = Field(primary_key=True)
    account_id: str = Field(foreign_key="accounts.id")
    expires_at: int = Field(index=True)


class AccountEmailToken(SQLModel, table=True):
    __tablename__ = "account_email_tokens"

    token_hash: str = Field(primary_key=True)
    account_id: str = Field(foreign_key="accounts.id", index=True)
    purpose: str
    expires_at: int = Field(index=True)
