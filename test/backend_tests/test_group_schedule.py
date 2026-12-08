from fastapi import HTTPException
from sqlmodel import Session

from backend.group_schedule import VersionedSchedule, read_schedule, save_schedule
from test.backend_tests.database_case import DatabaseTestCase


class GroupScheduleTests(DatabaseTestCase):
    def test_persistence_account_isolation_and_stale_write(self):
        data = VersionedSchedule.model_validate({
            "revision": 0,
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
            self.assertEqual(save_schedule(saved.model_copy(update={"events": []}), owner).revision, 2)
            with self.assertRaises(HTTPException) as conflict:
                save_schedule(saved, owner)
            self.assertEqual(conflict.exception.status_code, 409)
            self.assertEqual(read_schedule(owner).events, [])
