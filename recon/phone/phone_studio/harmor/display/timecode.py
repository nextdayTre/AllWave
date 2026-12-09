"""Parse a timestamp query string into seconds (snap-to-timestamp searchbar).

Mirrors the Rust reference's time-query grammar (rustguiref.md sec 5):
    SS            or  SS.ms          -> SS seconds
    MM:SS         or  MM:SS.ms       -> MM*60 + SS
    HH:MM:SS      or  HH:MM:SS.ms    -> HH*3600 + MM*60 + SS

Fractional seconds (`.ms`) are allowed on the final field only. Minutes and
seconds fields must be in [0, 59] when a higher field is present; the leading
field is unbounded (e.g. "90" == 90s, "90:00" == 5400s). Returns float seconds.
Raises ValueError on malformed input.
"""

from __future__ import annotations


def parse_timecode(text: str) -> float:
    """Return seconds for a SS / MM:SS / HH:MM:SS (optional .ms) string."""
    s = text.strip()
    if not s:
        raise ValueError("empty timestamp")

    parts = s.split(":")
    if len(parts) > 3:
        raise ValueError("too many ':' fields (max HH:MM:SS)")

    # Only the final (seconds) field may carry a fractional part.
    for p in parts[:-1]:
        if "." in p:
            raise ValueError("only the seconds field may have a fraction")

    values: list[float] = []
    for i, p in enumerate(parts):
        p = p.strip()
        if p == "":
            raise ValueError(f"empty field in {text!r}")
        is_last = i == len(parts) - 1
        try:
            v = float(p) if is_last else int(p)
        except ValueError:
            raise ValueError(f"non-numeric field {p!r}") from None
        if v < 0:
            raise ValueError("negative time field")
        # Lower-order fields are bounded to 59 only when a higher field exists.
        if len(parts) > 1 and i > 0 and v >= 60:
            raise ValueError(f"field {p!r} must be < 60 when a higher field is present")
        values.append(v)

    if len(values) == 1:
        return values[0]
    if len(values) == 2:
        return values[0] * 60.0 + values[1]
    return values[0] * 3600.0 + values[1] * 60.0 + values[2]


def parse_seek(text: str, duration: float) -> float:
    """Parse and validate that the time falls within [0, duration]."""
    t = parse_timecode(text)
    if t > duration + 1e-6:
        raise ValueError(f"{t:.3f}s is past the end ({duration:.3f}s)")
    return t
