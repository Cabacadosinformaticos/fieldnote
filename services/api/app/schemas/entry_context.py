"""Validated route and weather context attached to a participant entry."""

from typing import Annotated, Literal

from pydantic import AfterValidator, AwareDatetime, BaseModel, ConfigDict, Field


class RoutePoint(BaseModel):
    """One GPS sample along a participant's recorded route."""

    lat: float = Field(ge=-90, le=90)
    lon: float = Field(ge=-180, le=180)
    t: AwareDatetime
    acc: float | None = Field(ge=0, le=100_000)


def _validate_route_order(points: list[RoutePoint]) -> list[RoutePoint]:
    # garantir que os timestamps do percurso não andam para trás
    if any(current.t < previous.t for previous, current in zip(points, points[1:], strict=False)):
        raise ValueError("route timestamps must be non-decreasing")
    return points


RouteIn = Annotated[
    list[RoutePoint],
    Field(min_length=1, max_length=2000),
    AfterValidator(_validate_route_order),
]


class Weather(BaseModel):
    """Weather snapshot attached at entry recording time (Open-Meteo only)."""

    model_config = ConfigDict(extra="forbid")

    temperature_c: float = Field(ge=-90, le=70)
    precipitation_mm: float = Field(ge=0, le=1000)
    wind_kmh: float = Field(ge=0, le=500)
    weather_code: int = Field(ge=0, le=99)
    source: Literal["open-meteo"]
    fetched_at: AwareDatetime


def route_to_json(points: list[RoutePoint]) -> list[dict[str, object]]:
    """Serialize validated route points to JSON-compatible dicts for JSONB storage."""
    return [point.model_dump(mode="json") for point in points]


def weather_to_json(weather: Weather) -> dict[str, object]:
    """Serialize a validated Weather snapshot to a JSON-compatible dict for JSONB storage."""
    return weather.model_dump(mode="json")
