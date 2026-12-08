import logging
import os
import smtplib
import ssl
from dataclasses import dataclass
from email.errors import MessageDefect, MessageError
from email.headerregistry import Address
from email.message import EmailMessage
from urllib.parse import urlencode, urlsplit

from fastapi import HTTPException


@dataclass(frozen=True)
class AccountMailer:
    origin: str
    host: str
    port: int
    sender: str
    username: str | None
    password: str | None

    @classmethod
    def from_environment(cls):
        origin = os.getenv("STUDYSYNC_PUBLIC_ORIGIN", "").rstrip("/")
        host = os.getenv("STUDYSYNC_SMTP_HOST", "")
        sender = os.getenv("STUDYSYNC_SMTP_FROM", "")
        username = os.getenv("STUDYSYNC_SMTP_USERNAME")
        password = os.getenv("STUDYSYNC_SMTP_PASSWORD")
        try:
            port = int(os.getenv("STUDYSYNC_SMTP_PORT", "587"))
            url = urlsplit(origin)
            local_http = url.scheme == "http" and url.hostname in {"localhost", "127.0.0.1", "::1"}
            if (not host or not sender or bool(username) != bool(password) or not 1 <= port <= 65535
                    or not url.hostname or url.username is not None or url.path or url.query or url.fragment
                    or (url.scheme != "https" and not local_http)):
                raise ValueError
        except ValueError:
            raise HTTPException(503, "Account email is temporarily unavailable. Try again later.") from None
        return cls(origin, host, port, sender, username, password)

    def send(self, recipient: str, purpose: str, token: str):
        verification = purpose == "verify-email"
        action = "Verify your StudySync email" if verification else "Reset your StudySync password"
        lifetime = "24 hours" if verification else "30 minutes"
        link = f"{self.origin}/#{urlencode({'account-action': purpose, 'token': token})}"
        message = EmailMessage()
        try:
            message["From"] = self.sender
            message["To"] = Address(addr_spec=recipient)
            message["Subject"] = action
            message.set_content(f"{action} using this link:\n\n{link}\n\n"
                                f"This link expires in {lifetime} and can be used once. "
                                "If you did not request it, you can ignore this email.")
            with smtplib.SMTP(self.host, self.port, timeout=10) as connection:
                connection.starttls(context=ssl.create_default_context())
                if self.username:
                    connection.login(self.username, self.password)
                connection.send_message(message, to_addrs=[recipient])
        except (OSError, ValueError, MessageError, MessageDefect) as exc:
            logging.getLogger(__name__).warning("StudySync account email delivery failed (%s)", type(exc).__name__)
