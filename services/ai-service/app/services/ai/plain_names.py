"""The shape of a name read from a store: only such a name goes into a text of the product that the model reads."""

from __future__ import annotations

import unicodedata
from typing import Any

# What a name, a level value or a unit from a store is shaped as: letters and digits of any script and a few marks, in one
# word, with no "//" (an address is no name of a store). A space, a line break, a quote, a bracket, a control or an invisible character keeps it out of the text the model
# reads, and how many were kept out is said. (most characters, marks, marks it may start with)
METRIC = (200, "_:.-/", "_:")
NAME = (80, "_.:/-@", "_@")
NAMESPACE = (63, "_.:/-", "_")
LEVEL = (32, "_.-", "_.-")
UNIT = (20, "_./%:-°", "_./%:-°")
# characters that show as nothing though Unicode counts them as letters or marks
_INVISIBLE = frozenset(map(chr, (0x034F, 0x115F, 0x1160, 0x17B4, 0x17B5, *range(0x180B, 0x1810), 0x3164,
                                 *range(0xFE00, 0xFE10), 0xFFA0, *range(0xE0100, 0xE01F0))))


def shaped(shape: tuple, value: str) -> bool:
    limit, marks, first = shape
    return 0 < len(value) <= limit and "//" not in value and (value[0] in first or unicodedata.category(value[0])[0] in "LN") and all(
        c in marks or (unicodedata.category(c)[0] in "LMN" and c not in _INVISIBLE) for c in value)


def plain(shape: tuple, values: Any) -> tuple:
    """(those shaped as `shape`, how many of the rest were left out); what is no text or an empty one is not counted."""
    said = [v for v in values if isinstance(v, str) and v]
    kept = [v for v in said if shaped(shape, v)]
    return kept, len(said) - len(kept)
