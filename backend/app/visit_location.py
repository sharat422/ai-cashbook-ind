"""Visit location (W7): owner opt-in, captured once when a visit is saved — no
tracking, no map. A visit is flagged against the shop's saved location:

  at_outlet         within RADIUS_M of the shop (plus the reading's own accuracy)
  elsewhere         further than that
  no_shop_location  captured, but the shop has no saved location to compare with
  not_captured      the phone couldn't (denied, unavailable, timeout, imprecise, not_sent)

Coordinates are only ever read by the owner and accountant (the beat report and
the data export); staff never get them back."""

from __future__ import annotations

import json
import math

from pydantic import BaseModel, ConfigDict, Field

from .errors import AppError

RADIUS_M = 100
MAX_ACCURACY_M = 100  # a rougher reading (e.g. iOS "Precise location" off) proves nothing
MISSING = ("denied", "unavailable", "timeout", "imprecise", "not_sent")


class LocationIn(BaseModel):
    model_config = ConfigDict(populate_by_name=True)
    lat: float = Field(ge=-90, le=90)
    lng: float = Field(ge=-180, le=180)
    accuracy: float = Field(ge=0, le=100_000)  # metres
    captured_at: str | None = Field(default=None, alias="capturedAt", max_length=40)


def _point(loc: LocationIn, at: str) -> str:
    return json.dumps({"lat": round(loc.lat, 6), "lng": round(loc.lng, 6), "accuracy": round(loc.accuracy), "at": at})


def for_visit(on: bool, loc: LocationIn | None, missing: str | None, visited_at: str) -> tuple[str | None, str | None]:
    """(location JSON, missing reason) to store on a visit. Off: nothing, whatever the phone sent."""
    if not on:
        return None, None
    if loc is not None:
        if loc.accuracy > MAX_ACCURACY_M:
            return None, "imprecise"
        return _point(loc, loc.captured_at or visited_at), None
    return None, missing if missing in MISSING else "not_sent"  # an older app sends nothing


def for_shop(loc: LocationIn, at: str, by: str) -> str:
    if loc.accuracy > MAX_ACCURACY_M:
        raise AppError(422, "location_rough", "The phone's location is too rough to save. Step to the shop's door and try again.",
                       metres=round(loc.accuracy))
    return json.dumps({**json.loads(_point(loc, at)), "by": by})


def distance_m(a: dict, b: dict) -> float:
    """Great-circle distance in metres (haversine)."""
    p1, p2 = math.radians(a["lat"]), math.radians(b["lat"])
    dp, dl = p2 - p1, math.radians(b["lng"] - a["lng"])
    h = math.sin(dp / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return 2 * 6_371_000 * math.asin(math.sqrt(h))


def flag(location: str | None, missing: str | None, shop: str | None) -> dict | None:
    """The report's per-visit flag; None when the visit was saved with the setting off."""
    if missing:
        return {"flag": "not_captured", "reason": missing}
    if not location:
        return None
    if not shop:
        return {"flag": "no_shop_location"}
    here, there = json.loads(location), json.loads(shop)
    metres = distance_m(here, there)
    near = metres <= RADIUS_M + here.get("accuracy", 0)
    return {"flag": "at_outlet" if near else "elsewhere", "metres": round(metres)}

