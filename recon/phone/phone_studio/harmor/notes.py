"""Note-name <-> frequency helpers (A4 = 440 Hz = MIDI 69, scientific pitch).

Naming conventions [FACT, confirmed 2026-07-02]: FL Studio labels the same key
one octave HIGHER than scientific pitch -- FL calls MIDI 60 "C5" where scientific
calls it C4 (and Ableton calls it C3). So FL "C2" = MIDI 24 = 32.703 Hz, NOT
scientific C2 = MIDI 36 = 65.41 Hz. All Harmor reference captures are made in FL,
so pass fl=True (or use the CLIs' --fl flag) when a note name came from FL's UI.
This mislabel is what produced the retracted "/8 grid" -- see Harmor_Control_Map
sec E1b.
"""

from __future__ import annotations

_SEMITONES = {"C": 0, "D": 2, "E": 4, "F": 5, "G": 7, "A": 9, "B": 11}

FL_OCTAVE_OFFSET = 1  # FL note name = scientific name + 1 octave (same key)


def note_to_midi(name: str, fl: bool = False) -> int:
    """'C2' -> 36, 'A4' -> 69, 'F#3'/'Gb3' supported.

    fl=True interprets the name as an FL Studio label (one octave above
    scientific for the same key): note_to_midi('C2', fl=True) -> 24.
    """
    name = name.strip()
    letter = name[0].upper()
    if letter not in _SEMITONES:
        raise ValueError(f"Bad note name: {name!r}")
    i = 1
    semis = _SEMITONES[letter]
    while i < len(name) and name[i] in "#b":
        semis += 1 if name[i] == "#" else -1
        i += 1
    octave = int(name[i:])
    # Scientific pitch: C4 = MIDI 60
    midi = semis + (octave + 1) * 12
    return midi - 12 * FL_OCTAVE_OFFSET if fl else midi


def midi_to_freq(midi: float) -> float:
    return 440.0 * 2.0 ** ((midi - 69.0) / 12.0)


def note_to_freq(name: str, fl: bool = False) -> float:
    return midi_to_freq(note_to_midi(name, fl=fl))
