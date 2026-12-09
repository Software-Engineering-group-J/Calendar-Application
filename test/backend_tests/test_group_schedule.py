from fastapi import HTTPException
from sqlmodel import Session

from backend.group_schedule import ScheduleUpdate, read_schedule, read_shared_events, save_schedule, search_members
from backend.models.account import Account
from test.backend_tests.database_case import DatabaseTestCase


class GroupScheduleTests(DatabaseTestCase):
    def test_persistence_account_isolation_and_stale_write(self):
        data = ScheduleUpdate.model_validate({
            "revision": 0, "importLegacy": True,
            "participants": [{"id": "alex", "name": "Alex"}],
            "events": [{
                "id": "study", "title": "Study session", "participantIds": ["alex"],
                "start": "2026-12-09T15:00:00Z", "end": "2026-12-09T16:00:00Z",
            }],
        })
        self.session.info["account_id"] = "owner"
        self.assertEqual(save_schedule(data, self.session).revision, 1)

        with Session(self.engine, info={"account_id": "other"}) as other:
            self.assertEqual(read_schedule(other).events, [])
            with self.assertRaises(HTTPException) as conflict:
                save_schedule(data.model_copy(update={"revision": 1}), other)
            self.assertEqual(conflict.exception.status_code, 409)

        with Session(self.engine, info={"account_id": "owner"}) as owner:
            saved = read_schedule(owner)
            self.assertEqual(saved.events, data.events)
            self.assertEqual(save_schedule(ScheduleUpdate.model_validate(saved.model_dump() | {"events": []}), owner).revision, 2)
            with self.assertRaises(HTTPException) as conflict:
                save_schedule(ScheduleUpdate.model_validate(saved.model_dump()), owner)
            self.assertEqual(conflict.exception.status_code, 409)
            self.assertEqual(read_schedule(owner).events, [])

    def test_search_and_shared_event_lifecycle(self):
        self.session.add_all([
            Account(id=name.lower(), name=name, email=f"{name}@example.test", password_hash="",
                    email_verified=name != "GuestPending")
            for name in ("Owner", "Guest", "GuestPending", "Outsider")
        ])
        self.session.commit()
        self.session.info["account_id"] = "owner"
        self.assertEqual(search_members("gu", self.session), [{"id": "guest", "name": "Guest"}])
        self.assertEqual(search_members("g%", self.session), [])
        data = {
            "revision": 0,
            "participants": [
                {"id": "owner", "name": "Owner", "accountId": "owner"},
                {"id": "guest", "name": "Guest", "accountId": "guest"},
            ],
            "events": [{
                "id": "group", "title": "Study session", "participantIds": ["owner", "guest"],
                "start": "2026-12-09T15:00:00Z", "end": "2026-12-09T16:00:00Z",
            }],
        }
        invalid = data | {"participants": [
            data["participants"][0], {"id": "guest", "name": "Guest", "accountId": "guestpending"},
        ]}
        with self.assertRaises(HTTPException) as invalid_member:
            save_schedule(ScheduleUpdate.model_validate(invalid), self.session)
        self.assertEqual(invalid_member.exception.status_code, 422)
        saved = save_schedule(ScheduleUpdate.model_validate(data), self.session)
        self.assertTrue(saved.events[0].shared)
        self.assertEqual(read_shared_events(self.session), [])

        with Session(self.engine, info={"account_id": "guest"}) as guest:
            self.assertEqual([event.title for event in read_shared_events(guest)], ["Study session"])
            self.assertEqual(read_schedule(guest).events, [])
        with Session(self.engine, info={"account_id": "outsider"}) as outsider:
            self.assertEqual(read_shared_events(outsider), [])

        data["events"][0]["title"] = "Updated session"
        save_schedule(ScheduleUpdate.model_validate(data | {"revision": 1}), self.session)
        with Session(self.engine, info={"account_id": "guest"}) as guest:
            self.assertEqual([event.title for event in read_shared_events(guest)], ["Updated session"])

        data["events"][0]["participantIds"] = ["guest"]
        save_schedule(ScheduleUpdate.model_validate(data | {"revision": 2}), self.session)
        with Session(self.engine, info={"account_id": "guest"}) as guest:
            self.assertEqual([event.title for event in read_shared_events(guest)], ["Updated session"])

        save_schedule(ScheduleUpdate.model_validate(data | {"revision": 3, "events": []}), self.session)
        with Session(self.engine, info={"account_id": "guest"}) as guest:
            self.assertEqual(read_shared_events(guest), [])
