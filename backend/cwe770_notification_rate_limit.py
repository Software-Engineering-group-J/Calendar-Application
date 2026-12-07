from fastapi import APIRouter, HTTPException, status
from pydantic import BaseModel
import time

router = APIRouter(prefix="/api/notifications", tags=["Notifications"])

# In-memory rate tracker for CWE-770 mitigation
NOTIFICATION_REQUEST_TRACKER = {}
WINDOW_SIZE_SECONDS = 60
MAX_REQUESTS_PER_WINDOW = 5

class NotificationPayload(BaseModel):
    user_id: int
    event_title: str
    message: str
    recipient_email: str

def check_rate_limit(user_id: int) -> bool:
    current_time = time.time()
    if user_id not in NOTIFICATION_REQUEST_TRACKER:
        NOTIFICATION_REQUEST_TRACKER[user_id] = []
    
    # Filter timestamps within the rolling window
    timestamps = [t for t in NOTIFICATION_REQUEST_TRACKER[user_id] if current_time - t < WINDOW_SIZE_SECONDS]
    
    if len(timestamps) >= MAX_REQUESTS_PER_WINDOW:
        NOTIFICATION_REQUEST_TRACKER[user_id] = timestamps
        return False
    
    timestamps.append(current_time)
    NOTIFICATION_REQUEST_TRACKER[user_id] = timestamps
    return True

@router.post("/generate")
def generate_notification(payload: NotificationPayload):
    # Enforce CWE-770 Resource Exhaustion Protection
    if not check_rate_limit(payload.user_id):
        raise HTTPException(
            status_code=status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Rate limit exceeded (CWE-770): Too many notifications requested. Please wait before trying again."
        )
    
    return {
        "status": "success",
        "message": f"Notification successfully generated for user {payload.user_id}.",
        "event": payload.event_title
    }