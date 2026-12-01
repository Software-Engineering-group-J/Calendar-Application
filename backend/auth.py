import hashlib
import hmac
import os
import re
import secrets
import time
from email.errors import MessageDefect, MessageError
from email.headerregistry import Address
from string import digits, punctuation
from threading import Lock
from typing import Annotated

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Request, Response
from pydantic import BaseModel, Field, SecretStr, StringConstraints
from sqlalchemy import delete, func
from sqlalchemy.exc import IntegrityError
from sqlmodel import Session, select

from backend import database
from backend.account_mail import AccountMailer
from backend.database import get_session
from backend.models.account import Account, AccountEmailToken, AccountSession

SECURE_COOKIE = os.getenv("STUDYSYNC_SECURE_COOKIE", "1") != "0"
COOKIE = "__Host-studysync_session" if SECURE_COOKIE else "studysync_session"
SESSION_SECONDS = 7 * 24 * 60 * 60
ATTEMPT_WINDOW = 60
VERIFY_EMAIL = "verify-email"
RESET_PASSWORD = "reset-password"
EMAIL_TOKEN_SECONDS = {VERIFY_EMAIL: 24 * 60 * 60, RESET_PASSWORD: 30 * 60}
attempts: dict[str, int] = {}
window_started = time.monotonic()
attempt_lock = Lock()


def require_app_header(request: Request):
    # Cross-origin browser requests with this header require a successful CORS preflight.
    if request.headers.get("X-StudySync-Request") != "1":
        raise HTTPException(403, "Missing StudySync request header.")


router = APIRouter(prefix="/api/auth")
Database = Annotated[Session, Depends(get_session)]
AppRequest = Annotated[None, Depends(require_app_header)]


class EmailInput(BaseModel):
    email: Annotated[str, StringConstraints(strip_whitespace=True, to_lower=True, max_length=254)]


class Credentials(EmailInput):
    password: SecretStr = Field(min_length=1, max_length=128)


class Registration(Credentials):
    name: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=100)]


class EmailLinkInput(BaseModel):
    token: Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_-]{43}$")]
    password: SecretStr = Field(min_length=1, max_length=128)


class PublicAccount(BaseModel):
    id: str
    name: str
    email: str


def limit_attempts(request: Request):
    # Bound password hashing and memory use per process, including traffic from many IPs.
    global window_started
    client = request.client.host if request.client else "unknown"
    with attempt_lock:
        now = time.monotonic()
        if now - window_started >= ATTEMPT_WINDOW:
            attempts.clear()
            window_started = now
        count = attempts.get(client, 0)
        if count >= 12 or sum(attempts.values()) >= 120:
            raise HTTPException(429, "Too many attempts. Try again shortly.", headers={"Retry-After": "60"})
        attempts[client] = count + 1


def password_digest(password: SecretStr, salt: bytes) -> str:
    return hashlib.pbkdf2_hmac(
        "sha256", password.get_secret_value().encode(), salt, 600_000
    ).hex()


def token_digest(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def make_password_hash(password: SecretStr) -> str:
    value = password.get_secret_value()
    if (len(value) < 9 or not any(character in digits for character in value)
            or not any(character in punctuation for character in value)):
        raise HTTPException(422, "Use at least 9 characters, including a digit and a special character.")
    salt = secrets.token_bytes(16)
    return f"{salt.hex()}:{password_digest(password, salt)}"


def password_matches(password: SecretStr, account: Account | None) -> bool:
    stored_hash = account.password_hash if account else f"{'0' * 32}:{'0' * 64}"
    salt, expected = stored_hash.split(":")
    return hmac.compare_digest(password_digest(password, bytes.fromhex(salt)), expected) and account is not None


def create_email_token(account_id: str, purpose: str, session: Session) -> str:
    token = secrets.token_urlsafe(32)
    now = int(time.time())
    session.exec(delete(AccountEmailToken).where(AccountEmailToken.expires_at <= now))
    session.add(AccountEmailToken(token_hash=token_digest(token), account_id=account_id,
                                  purpose=purpose, expires_at=now + EMAIL_TOKEN_SECONDS[purpose]))
    return token


def consume_email_link(token: str, purpose: str, session: Session) -> Account:
    account_id = session.execute(
        delete(AccountEmailToken).where(AccountEmailToken.token_hash == token_digest(token),
                                        AccountEmailToken.purpose == purpose,
                                        AccountEmailToken.expires_at > int(time.time()))
        .returning(AccountEmailToken.account_id)
    ).scalar_one_or_none()
    account = session.get(Account, account_id) if account_id else None
    if account is None:
        raise HTTPException(400, "This link is invalid or expired. Request a new link.")
    return account


def revoke_cookie_session(request: Request, session: Session):
    token = request.cookies.get(COOKIE)
    if token:
        session.exec(delete(AccountSession).where(AccountSession.token_hash == token_digest(token)))


def start_session(account: Account, request: Request, response: Response, session: Session):
    token = secrets.token_urlsafe(32)
    now = int(time.time())
    revoke_cookie_session(request, session)
    session.exec(delete(AccountSession).where(AccountSession.expires_at <= now))
    # Recheck under the write lock in case a password reset completed during hashing.
    current_hash = session.exec(select(Account.password_hash).where(Account.id == account.id)).first()
    if current_hash != account.password_hash:
        raise HTTPException(401, "Your password changed. Sign in again.")
    session.add(AccountSession(token_hash=token_digest(token), account_id=account.id,
                               expires_at=now + SESSION_SECONDS))
    session.commit()
    response.set_cookie(COOKIE, token, max_age=SESSION_SECONDS, httponly=True,
                        secure=SECURE_COOKIE, samesite="lax")


def current_account(request: Request, session: Database) -> Account:
    token = request.cookies.get(COOKIE)
    if token:
        account = session.exec(
            select(Account).join(AccountSession)
            .where(AccountSession.token_hash == token_digest(token),
                   AccountSession.expires_at > int(time.time()), Account.email_verified.is_(True))
        ).first()
        if account is not None:
            return account
    raise HTTPException(401, "Sign in to continue.")


def get_event_session(request: Request, session: Database,
                      account: Annotated[Account, Depends(current_account)]) -> Session:
    if request.method not in {"GET", "HEAD", "OPTIONS"}:
        require_app_header(request)
    session.info["account_id"] = account.id
    return session


@router.post("/register", status_code=201)
def register(data: Registration, request: Request, background_tasks: BackgroundTasks, session: Database,
             app_request: AppRequest):
    limit_attempts(request)
    try:
        if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", data.email):
            raise ValueError
        Address(addr_spec=data.email)
    except (ValueError, MessageError, MessageDefect):
        raise HTTPException(422, "Enter a valid email address.") from None
    account = Account(name=data.name, email=data.email, password_hash=make_password_hash(data.password))
    session.add(account)
    try:
        session.flush()
    except IntegrityError:
        session.rollback()
        if session.exec(select(Account.id).where(Account.email == data.email)).first() is not None:
            raise HTTPException(409, "An account already exists with this email.")
        username = func.lower(func.trim(Account.name))
        if session.exec(select(Account.id).where(username == func.lower(data.name))).first() is not None:
            raise HTTPException(409, "An account already exists with this username.")
        raise
    mailer = AccountMailer.from_environment()
    token = create_email_token(account.id, VERIFY_EMAIL, session)
    session.commit()
    background_tasks.add_task(mailer.send, data.email, VERIFY_EMAIL, token)
    return {"message": "Check your email for a verification link before signing in."}


def send_requested_link(email: str, purpose: str, mailer: AccountMailer):
    # Defer the lookup as well as delivery so the HTTP response is the same for any address.
    with Session(database.engine) as session:
        account = session.exec(select(Account).where(Account.email == email)).first()
        if account is None or (purpose == VERIFY_EMAIL and account.email_verified):
            return
        token = create_email_token(account.id, purpose, session)
        session.commit()
    mailer.send(email, purpose, token)


@router.post("/resend-verification", status_code=204)
@router.post("/forgot-password", status_code=204)
def request_account_email(data: EmailInput, request: Request, background_tasks: BackgroundTasks,
                          app_request: AppRequest):
    limit_attempts(request)
    mailer = AccountMailer.from_environment()
    purpose = VERIFY_EMAIL if request.url.path.endswith("/resend-verification") else RESET_PASSWORD
    background_tasks.add_task(send_requested_link, data.email, purpose, mailer)


@router.post("/verify-email", status_code=204)
def verify_email(data: EmailLinkInput, request: Request, session: Database, app_request: AppRequest):
    limit_attempts(request)
    account = consume_email_link(data.token, VERIFY_EMAIL, session)
    if account.email_verified:
        session.commit()
        return
    if not password_matches(data.password, account):
        session.rollback()
        raise HTTPException(401, "Enter the password for this account.")
    account.email_verified = True
    session.exec(delete(AccountEmailToken).where(AccountEmailToken.account_id == account.id,
                                                AccountEmailToken.purpose == VERIFY_EMAIL))
    session.exec(delete(AccountSession).where(AccountSession.account_id == account.id))
    session.commit()


@router.post("/reset-password", status_code=204)
def reset_password(data: EmailLinkInput, request: Request, session: Database, app_request: AppRequest):
    limit_attempts(request)
    password_hash = make_password_hash(data.password)
    account = consume_email_link(data.token, RESET_PASSWORD, session)
    account.password_hash = password_hash
    account.email_verified = True
    session.exec(delete(AccountEmailToken).where(AccountEmailToken.account_id == account.id))
    session.exec(delete(AccountSession).where(AccountSession.account_id == account.id))
    session.commit()


@router.post("/login", response_model=PublicAccount)
def login(data: Credentials, request: Request, response: Response, session: Database,
          app_request: AppRequest):
    limit_attempts(request)
    account = session.exec(select(Account).where(Account.email == data.email)).first()
    if not password_matches(data.password, account):
        raise HTTPException(401, "Invalid email or password.")
    if not account.email_verified:
        raise HTTPException(403, "Verify your email before signing in. You can resend the verification email from the account creation form.")
    start_session(account, request, response, session)
    return account


@router.get("/me", response_model=PublicAccount)
def me(account: Annotated[Account, Depends(current_account)]):
    return account


@router.post("/logout", status_code=204)
def logout(request: Request, response: Response, session: Database, app_request: AppRequest):
    revoke_cookie_session(request, session)
    session.commit()
    response.delete_cookie(COOKIE, httponly=True, secure=SECURE_COOKIE, samesite="lax")
