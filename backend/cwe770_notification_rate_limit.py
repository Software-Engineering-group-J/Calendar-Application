from collections import OrderedDict
from threading import Lock
import time
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field

from backend.auth import get_event_session

router = APIRouter(prefix="/api/notifications", tags=["Notifications"])

# Rolling window and memory bounds to prevent resource exhaustion (CWE-770)
WINDOW_SIZE_SECONDS = 60
MAX_REQUESTS_PER_WINDOW = 5
MAX_TRACKED_KEYS = 2048

# Bounded OrderedDict tracks recent timestamps per client key without unbounded RAM growth
_tracker: OrderedDict[str, list[float]] = OrderedDict()
_tracker_lock = Lock()


class NotificationPayload(BaseModel):
    """Validated input schema for generating a notification message."""
    event_title: str = Field(..., min_length=1, max_length=200)
    message: str = Field(..., min_length=1, max_length=1000)
    recipient_email: Optional[str] = Field(default=None, max_length=254)


def evaluate_rate_limit(key: str, now: Optional[float] = None) -> tuple[bool, int]:
    """
    Checks whether `key` is within MAX_REQUESTS_PER_WINDOW inside WINDOW_SIZE_SECONDS.
    Returns (allowed, retry_after_seconds).
    """
    current = time.monotonic() if now is None else now
    cutoff = current - WINDOW_SIZE_SECONDS

    with _tracker_lock:
        # Evict expired timestamps outside the current 60-second window
        timestamps = [t for t in _tracker.get(key, []) if t > cutoff]

        if len(timestamps) >= MAX_REQUESTS_PER_WINDOW:
            _tracker[key] = timestamps
            _tracker.move_to_end(key)
            oldest = timestamps[0]
            retry_after = max(1, int(WINDOW_SIZE_SECONDS - (current - oldest)) + 1)
            return False, retry_after

        # Record the current request timestamp
        timestamps.append(current)
        _tracker[key] = timestamps
        _tracker.move_to_end(key)

        # Enforce upper cap on tracked keys so attackers cannot exhaust memory
        while len(_tracker) > MAX_TRACKED_KEYS:
            _tracker.popitem(last=False)

        return True, 0


@router.post(
    "/generate",
    status_code=status.HTTP_200_OK,
    dependencies=[Depends(get_event_session)],
)
def generate_notification(payload: NotificationPayload, request: Request):
    """
    Generates a notification preview for a newly created StudySync event
    while enforcing CWE-770 rate-limiting protections.
    """
    client_ip = request.client.host if request.client else "unknown"
    rate_key = f"ip:{client_ip}"

    # Block excessive rapid requests with HTTP 429 Too Many Requests
    allowed, retry_after = evaluate_rate_limit(rate_key)
    if not allowed:
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Rate limit exceeded (CWE-770): Too many notification requests. Please wait before trying again.",
            headers={"Retry-After": str(retry_after)},
        )

    clean_title = payload.event_title.strip()
    clean_message = payload.message.strip()
    if not clean_title or not clean_message:
        raise HTTPException(
            status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
            detail="Event title and message cannot be blank.",
        )

    return {
        "status": "queued",
        "event_title": clean_title,
        "recipient_email": payload.recipient_email,
        "preview": f"Event created: '{clean_title}' — {clean_message}",
    }