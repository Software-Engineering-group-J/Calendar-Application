
"""CWE-20: Improper Input Validation for StudySync."""

from fastapi import HTTPException

MAX_TITLE_LENGTH = 200
MAX_DESCRIPTION_LENGTH = 1000


def validate_calendar_event(title: str, description: str) -> None:

    if not title.strip():
        raise HTTPException(
            status_code=422,
            detail="Event title cannot be blank."
        )

    if len(title) > MAX_TITLE_LENGTH:
        raise HTTPException(
            status_code=422,
            detail="Event title cannot exceed 200 characters."
        )

    if len(description) > MAX_DESCRIPTION_LENGTH:
        raise HTTPException(
            status_code=422,
            detail="Event description cannot exceed 1000 characters."
        )
