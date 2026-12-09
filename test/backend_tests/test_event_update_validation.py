from fastapi import HTTPException

from backend import main
from test.backend_tests.database_case import DatabaseTestCase


class EventUpdateValidationTests(DatabaseTestCase):
    def test_replacement_and_patch_reject_invalid_text_without_saving(self):
        original = main.EventInput(
            title="Study group",
            description="Original description",
            start="2026-12-09T15:00:00Z",
            end="2026-12-09T16:00:00Z",
        )
        event_id = main.create_event(original, self.session).id

        for handler in (main.update_event, main.patch_event):
            for fields in ({"title": "   "}, {"description": "x" * 1001}):
                with self.subTest(handler=handler.__name__, fields=list(fields)):
                    payload = (
                        main.EventInput(**(original.model_dump() | fields))
                        if handler is main.update_event else main.EventUpdate(**fields)
                    )
                    with self.assertRaises(HTTPException) as rejected:
                        handler(event_id, payload, self.session)
                    self.assertEqual(rejected.exception.status_code, 422)
                    self.session.expire_all()
                    event = main.get_event(event_id, self.session)
                    self.assertEqual(event.title, original.title)
                    self.assertEqual(event.description, original.description)

        replaced = main.update_event(
            event_id, original.model_copy(update={"title": "Updated title"}), self.session
        )
        self.assertEqual(replaced.title, "Updated title")
        patched = main.patch_event(event_id, main.EventUpdate(description="Updated description"), self.session)
        self.assertEqual(patched.description, "Updated description")
