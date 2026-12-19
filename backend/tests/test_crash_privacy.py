"""Exercise the real SDK serializer without a network transport."""
import json

import sentry_sdk
from sentry_sdk.transport import Transport

from app import monitoring


def test_crash_envelope_excludes_private_content(monkeypatch):
    marker = "SYNTHETIC_RECEIPT_100_50"
    envelopes = []

    class Memory(Transport):
        def capture_envelope(self, envelope):
            envelopes.append(envelope)

    init = sentry_sdk.init
    monkeypatch.setattr(sentry_sdk, "init", lambda **kw: init(transport=Memory(), **kw))
    monkeypatch.setattr(monitoring.settings, "sentry_dsn", "https://fake@offline.invalid/1")
    monkeypatch.setattr(monitoring, "_sentry_enabled", False)
    scope = sentry_sdk.get_global_scope()
    previous = scope.client
    try:
        monitoring.init_sentry()
        with sentry_sdk.isolation_scope() as isolated:
            isolated.set_user({"id": marker})
            isolated.set_tag("shop", marker)
            isolated.set_extra("amount", marker)
            isolated.set_context("bank", {"utr": marker})
            isolated.add_attachment(bytes=marker.encode(), filename="receipt.pdf")
            sentry_sdk.add_breadcrumb(message=marker)
            try:
                raise ValueError(marker)
            except ValueError as exc:
                monitoring.capture_exception(exc)
            monitoring._capture_message(marker, "error")
            monitoring._capture_message("export-volume", "error")
            sentry_sdk.flush()
        assert envelopes
        assert all(marker.encode() not in envelope.serialize() for envelope in envelopes)
        events = [item.get_event() for envelope in envelopes for item in envelope.items if item.type == "event"]
        assert any(event.get("message") == "export-volume" for event in events)
        assert any(event.get("message") == "Server event" for event in events)
        crash = next(event for event in events if "exception" in event)
        error = crash["exception"]["values"][-1]
        assert error["type"] == "ValueError" and error["stacktrace"]["frames"]
    finally:
        scope.set_client(previous)


def test_request_and_stack_context_are_never_forwarded():
    marker = "SYNTHETIC_ACCOUNT"
    frame = {"lineno": 3, "vars": {"value": marker}, "context_line": marker, "abs_path": marker}
    event = {"request": {"url": marker, "headers": {"Authorization": marker}, "data": marker},
             "breadcrumbs": {"values": [{"message": marker}]}, "logentry": {"message": marker},
             "exception": {"values": [{"type": "ValueError", "value": marker,
                                       "stacktrace": {"frames": [frame]}}]}}
    assert marker not in json.dumps(monitoring._safe_event(event, {}))
