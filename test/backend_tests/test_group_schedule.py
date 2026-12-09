from fastapi import HTTPException
from pydantic import ValidationError
from sqlmodel import Session

from backend.group_schedule import (
    ScheduleUpdate, SharedEventUpdate, delete_shared_event, read_schedule, read_shared_event, read_shared_events,
    save_schedule, search_members, update_shared_event,
)
from backend.models.account import Account
from backend.models.group_schedule import GroupScheduleRecord
from test.backend_tests.database_case import DatabaseTestCase


class GroupScheduleTests(DatabaseTestCase):
    def test_persistence_account_isolation_and_stale_write(self):
        self.session.add(Account(id="owner", name="Alex", email="alex@example.test",
                                 password_hash="", email_verified=True))
        self.session.commit()
        data = ScheduleUpdate.model_validate({
            "revision": 0,
            "participants": [{"id": "alex", "name": "Alex", "accountId": "owner"}],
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
            self.assertEqual(saved.events[0].description, "")
            self.assertEqual(save_schedule(ScheduleUpdate.model_validate(saved.model_dump() | {"events": []}), owner).revision, 2)
            with self.assertRaises(HTTPException) as conflict:
                save_schedule(ScheduleUpdate.model_validate(saved.model_dump()), owner)
            self.assertEqual(conflict.exception.status_code, 409)
            self.assertEqual(read_schedule(owner).events, [])

    def test_keeps_unlinked_participants_already_saved_in_sqlite(self):
        self.session.add(Account(id="owner", name="Owner", email="owner@example.test",
                                 password_hash="", email_verified=True))
        self.session.commit()
        schedule = {"participants": [{"id": "legacy", "name": "Legacy participant"}], "events": []}
        self.session.info["account_id"] = "owner"
        with self.assertRaises(HTTPException) as rejected:
            save_schedule(ScheduleUpdate(revision=0, **schedule), self.session)
        self.assertEqual(rejected.exception.status_code, 422)

        self.session.add(GroupScheduleRecord(account_id="owner", revision=1, schedule=schedule))
        self.session.commit()
        saved = read_schedule(self.session)
        self.assertEqual(saved.participants[0].name, "Legacy participant")
        self.assertIsNone(saved.participants[0].accountId)
        self.assertEqual(save_schedule(ScheduleUpdate.model_validate(saved.model_dump()), self.session).revision, 2)

    def test_search_and_shared_event_lifecycle(self):
        self.session.add_all([
            Account(id=name.lower(), name=name, email=f"{name}@example.test", password_hash="",
                    email_verified=name != "GuestPending")
            for name in ("Owner", "Guest", "GuestPending", "Outsider", "X")
        ])
        self.session.commit()
        self.session.info["account_id"] = "owner"
        self.assertEqual(search_members("gu", self.session), [{"id": "guest", "name": "Guest"}])
        self.assertEqual(search_members("g%", self.session), [])
        self.assertEqual(search_members("x", self.session), [{"id": "x", "name": "X"}])
        data = {
            "revision": 0,
            "participants": [
                {"id": "owner", "name": "Owner", "accountId": "owner"},
                {"id": "guest", "name": "Guest", "accountId": "guest"},
            ],
            "events": [{
                "id": "group", "title": "Study session", "description": "Bring your notes.",
                "participantIds": ["owner", "guest"],
                "start": "2026-12-09T15:00:00Z", "end": "2026-12-09T16:00:00Z",
            }],
        }
        invalid = data | {"participants": [
            data["participants"][0], {"id": "guest", "name": "Guest", "accountId": "guestpending"},
        ]}
        with self.assertRaises(HTTPException) as invalid_member:
            save_schedule(ScheduleUpdate.model_validate(invalid), self.session)
        self.assertEqual(invalid_member.exception.status_code, 422)
        with self.assertRaises(ValidationError):
            ScheduleUpdate.model_validate(data | {"events": [data["events"][0] | {"description": "x" * 1001}]})
        saved = save_schedule(ScheduleUpdate.model_validate(data), self.session)
        self.assertTrue(saved.events[0].shared)
        self.assertEqual(read_shared_events(self.session), [])

        with Session(self.engine, info={"account_id": "guest"}) as guest:
            shared = read_shared_events(guest)
            self.assertEqual([event.title for event in shared], ["Study session"])
            self.assertEqual(shared[0].description, "Bring your notes.")
            self.assertEqual(read_schedule(guest).events, [])
        with Session(self.engine, info={"account_id": "outsider"}) as outsider:
            self.assertEqual(read_shared_events(outsider), [])

        data["events"][0]["title"] = "Updated session"
        data["events"][0]["description"] = "Read chapter 3 first."
        save_schedule(ScheduleUpdate.model_validate(data | {"revision": 1}), self.session)
        with Session(self.engine, info={"account_id": "guest"}) as guest:
            shared = read_shared_events(guest)
            self.assertEqual([event.title for event in shared], ["Updated session"])
            self.assertEqual(shared[0].description, "Read chapter 3 first.")

        data["events"][0]["participantIds"] = ["guest"]
        save_schedule(ScheduleUpdate.model_validate(data | {"revision": 2}), self.session)
        with Session(self.engine, info={"account_id": "guest"}) as guest:
            self.assertEqual([event.title for event in read_shared_events(guest)], ["Updated session"])

        data["events"][0]["participantIds"] = ["owner"]
        save_schedule(ScheduleUpdate.model_validate(data | {"revision": 3}), self.session)
        with Session(self.engine, info={"account_id": "guest"}) as guest:
            self.assertEqual(read_shared_events(guest), [])
        self.assertEqual(read_schedule(self.session).events[0].participantIds, ["owner"])

        save_schedule(ScheduleUpdate.model_validate(data | {"revision": 4, "events": []}), self.session)
        with Session(self.engine, info={"account_id": "guest"}) as guest:
            self.assertEqual(read_shared_events(guest), [])

    def test_participants_can_edit_one_shared_event_and_lose_access_when_removed(self):
        self.session.add_all([
            Account(id=name.lower(), name=name, email=f"{name}@example.test", password_hash="", email_verified=True)
            for name in ("Organizer", "Alex", "Sam", "Outsider")
        ])
        self.session.commit()
        self.session.info["account_id"] = "organizer"
        save_schedule(ScheduleUpdate.model_validate({
            "revision": 0,
            "participants": [
                {"id": name.lower(), "name": name, "accountId": name.lower()}
                for name in ("Organizer", "Alex", "Sam")
            ],
            "events": [
                {"id": "planning", "title": "Private planning", "participantIds": ["organizer"],
                 "start": "2026-12-09T12:00:00Z", "end": "2026-12-09T13:00:00Z"},
                {"id": "group", "title": "Shared review", "participantIds": ["alex", "sam"],
                 "start": "2026-12-09T15:00:00Z", "end": "2026-12-09T16:00:00Z"},
            ],
        }), self.session)
        edit = SharedEventUpdate(
            revision=1, title="Edited by Sam", description="New materials",
            start="2026-12-09T16:00:00Z", end="2026-12-09T17:00:00Z", accountIds=["alex", "sam"],
        )

        with Session(self.engine, info={"account_id": "outsider"}) as outsider:
            self.assertEqual(read_shared_events(outsider), [])
            with self.assertRaises(HTTPException) as denied:
                read_shared_event("organizer", "group", outsider)
            self.assertEqual(denied.exception.status_code, 404)
            with self.assertRaises(HTTPException) as denied:
                update_shared_event(edit, "organizer", "group", outsider)
            self.assertEqual(denied.exception.status_code, 404)

        with Session(self.engine, info={"account_id": "sam"}) as sam:
            editor = read_shared_event("organizer", "group", sam)
            self.assertEqual([participant.name for participant in editor.participants], ["Alex", "Sam"])
            self.assertEqual(editor.event.title, "Shared review")
            with self.assertRaises(HTTPException) as denied:
                read_shared_event("organizer", "planning", sam)
            self.assertEqual(denied.exception.status_code, 404)
            self.assertEqual(update_shared_event(edit, "organizer", "group", sam).status_code, 204)
            with self.assertRaises(HTTPException) as stale:
                update_shared_event(edit, "organizer", "group", sam)
            self.assertEqual(stale.exception.status_code, 409)

        with Session(self.engine, info={"account_id": "alex"}) as alex:
            self.assertEqual(read_shared_event("organizer", "group", alex).event.description, "New materials")
            updated = edit.model_copy(update={"revision": 2, "accountIds": ["alex"]})
            self.assertEqual(update_shared_event(updated, "organizer", "group", alex).status_code, 204)

        with Session(self.engine, info={"account_id": "sam"}) as sam:
            self.assertEqual(read_shared_events(sam), [])
            with self.assertRaises(HTTPException) as denied:
                update_shared_event(edit.model_copy(update={"revision": 3}), "organizer", "group", sam)
            self.assertEqual(denied.exception.status_code, 404)

        with Session(self.engine, info={"account_id": "organizer"}) as organizer:
            self.assertEqual(read_shared_events(organizer), [])
            schedule = read_schedule(organizer)
            self.assertEqual([event.title for event in schedule.events], ["Private planning", "Edited by Sam"])
            self.assertEqual(schedule.events[1].participantIds, ["alex"])

        with Session(self.engine, info={"account_id": "sam"}) as sam:
            with self.assertRaises(HTTPException) as denied:
                delete_shared_event("organizer", "group", 3, sam)
            self.assertEqual(denied.exception.status_code, 404)

        with Session(self.engine, info={"account_id": "alex"}) as alex:
            with self.assertRaises(HTTPException) as stale:
                delete_shared_event("organizer", "group", 2, alex)
            self.assertEqual(stale.exception.status_code, 409)
            self.assertEqual(delete_shared_event("organizer", "group", 3, alex).status_code, 204)
            self.assertEqual(read_shared_events(alex), [])

        with Session(self.engine, info={"account_id": "organizer"}) as organizer:
            self.assertEqual([event.id for event in read_schedule(organizer).events], ["planning"])
