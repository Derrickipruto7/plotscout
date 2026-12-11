"""Ground height from the free Open-Meteo elevation service (about 90 m resolution)."""
from __future__ import annotations

from typing import List, Optional, Sequence, Tuple

import httpx

from . import config


def sample(points: Sequence[Tuple[float, float]]) -> Optional[List[float]]:
    """points are (lon, lat). Returns metres above sea level, or None if unavailable."""
    if config.DEMO:
        # Fake gently sloping ground (4% rising north) with the last point 1 m lower (pretend water level).
        base = [1800.0 + (lat - points[0][1]) * 110_574 * 0.04 for _, lat in points]
        if len(points) > 9:
            base[-1] = base[0] - 1.0
        return base
    try:
        r = httpx.get(
            config.ELEVATION_URL,
            params={"latitude": ",".join(f"{lat:.6f}" for _, lat in points), "longitude": ",".join(f"{lon:.6f}" for lon, _ in points)},
            headers={"User-Agent": config.USER_AGENT},
            timeout=12,
        )
        if r.status_code != 200:
            return None
        vals = r.json().get("elevation")
        if not vals or len(vals) != len(points) or any(v is None for v in vals):
            return None
        return [float(v) for v in vals]
    except Exception:  # noqa: BLE001
        return None
