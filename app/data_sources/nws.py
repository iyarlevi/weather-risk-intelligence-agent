"""NOAA National Weather Service active alerts. Free, no API key (needs a User-Agent).

Docs: https://www.weather.gov/documentation/services-web-api
This is live context ("is anything happening right now?"). It is not part of the
long-term exposure score. Results are cached in memory for a few minutes.
"""

from __future__ import annotations

import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime

from app.config import Hub
from app.data_sources.http import SourceError, get_json

URL = "https://api.weather.gov/alerts/active"
_CACHE_TTL_S = 300
_cache: dict[tuple[float, float], tuple[float, list[dict]]] = {}


def active_alerts(lat: float, lon: float, retries: int = 4, timeout: float = 15.0) -> list[dict]:
    # NWS rejects coordinates with more than 4 decimals; 2 decimals (~1 km) is plenty.
    key = (round(lat, 2), round(lon, 2))
    hit = _cache.get(key)
    if hit and time.time() - hit[0] < _CACHE_TTL_S:
        return hit[1]
    payload = get_json(
        URL, params={"point": f"{key[0]},{key[1]}"}, retries=retries, timeout=timeout
    )
    alerts = parse_alerts(payload)
    _cache[key] = (time.time(), alerts)
    return alerts


# The map asks for every hub at once. The combined result is kept, so many open browser tabs
# still cause at most one round of requests to NOAA per few minutes.
_ERROR_TTL_S = 60  # after a failure, wait a minute before trying NOAA again
_map_lock = threading.Lock()
_map_cache: tuple[float, dict] | None = None  # (valid until, result)


def alerts_by_hub(hubs: list[Hub]) -> dict:
    """Active alerts for all hubs. A hub that can't be checked is listed in `unavailable`,
    so "no alerts" is never confused with "we don't know"."""
    global _map_cache
    with _map_lock:
        if _map_cache and time.time() < _map_cache[0]:
            return _map_cache[1]

        def check(hub: Hub) -> list[dict] | None:
            try:
                # One quick try: the map shouldn't wait through long retries.
                return active_alerts(hub.lat, hub.lon, retries=1, timeout=8.0)
            except SourceError:
                return None

        with ThreadPoolExecutor(max_workers=6) as pool:
            found = dict(zip((h.id for h in hubs), pool.map(check, hubs), strict=True))
        unavailable = [hub_id for hub_id, alerts in found.items() if alerts is None]
        result = {
            "checked_at": datetime.now(UTC).isoformat(timespec="seconds"),
            "alerts": {hub_id: alerts for hub_id, alerts in found.items() if alerts},
            "unavailable": unavailable,
        }
        _map_cache = (time.time() + (_ERROR_TTL_S if unavailable else _CACHE_TTL_S), result)
        return result


def parse_alerts(payload: dict) -> list[dict]:
    out = []
    for feat in payload.get("features", []):
        p = feat.get("properties", {})
        out.append(
            {
                "event": p.get("event"),
                "severity": p.get("severity"),
                "urgency": p.get("urgency"),
                "headline": p.get("headline"),
                "onset": p.get("onset"),
                "ends": p.get("ends") or p.get("expires"),
                "area": p.get("areaDesc"),
            }
        )
    return out
