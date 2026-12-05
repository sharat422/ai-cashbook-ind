"""OS push over Firebase Cloud Messaging (HTTP v1): Android through FCM, iOS
through FCM's APNs link. Off until FCM_SERVICE_ACCOUNT (the service-account key
JSON from the Firebase project) is set on the server; until then nothing is sent
and nothing fails. The app registers its FCM token (POST /push/tokens) once the
React Native Firebase SDK is in the app."""
from __future__ import annotations

import json
import logging
import time

import httpx
import jwt

from .config import settings

log = logging.getLogger("cashbook.push")
SCOPE = "https://www.googleapis.com/auth/firebase.messaging"
_cache: dict = {"token": None, "exp": 0.0}


def configured() -> bool:
    return bool(settings.fcm_service_account.strip())


def _account() -> dict:
    return json.loads(settings.fcm_service_account)


def _access_token() -> str:
    """A Google OAuth token for FCM, from the service account (cached ~55 minutes)."""
    if _cache["token"] and _cache["exp"] > time.time() + 60:
        return _cache["token"]
    acct = _account()
    uri = acct.get("token_uri") or "https://oauth2.googleapis.com/token"
    now = int(time.time())
    assertion = jwt.encode({"iss": acct["client_email"], "scope": SCOPE, "aud": uri, "iat": now, "exp": now + 3600},
                           acct["private_key"], algorithm="RS256")
    r = httpx.post(uri, data={"grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer", "assertion": assertion},
                   timeout=10)
    r.raise_for_status()
    body = r.json()
    _cache.update(token=body["access_token"], exp=time.time() + int(body.get("expires_in", 3600)))
    return _cache["token"]


def send(tokens: list[str], title: str, body: str, data: dict | None = None) -> list[str]:
    """Push one notification to each device token. Returns the tokens FCM says
    are gone (app uninstalled, token rotated), for the caller to forget."""
    if not configured() or not tokens:
        return []
    url = f"https://fcm.googleapis.com/v1/projects/{_account()['project_id']}/messages:send"
    headers = {"Authorization": f"Bearer {_access_token()}"}
    dead = []
    for token in tokens:
        message = {"token": token, "notification": {"title": title, "body": body},
                   "data": {k: str(v) for k, v in (data or {}).items()},
                   "android": {"priority": "high"}, "apns": {"payload": {"aps": {"sound": "default"}}}}
        try:
            r = httpx.post(url, json={"message": message}, headers=headers, timeout=10)
        except httpx.HTTPError as exc:
            log.warning("push failed: %s", exc)
            continue
        if r.status_code == 404 or "UNREGISTERED" in r.text:
            dead.append(token)
        elif r.status_code >= 400:
            log.warning("push refused (%s): %s", r.status_code, r.text[:300])
    return dead
