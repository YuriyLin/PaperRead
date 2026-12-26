"""Render self-contained equation images for EPUB readers without JS or math fonts."""
from __future__ import annotations

import re
import threading
import xml.etree.ElementTree as ET

try:
    import ziamath
    # Path outlines also work on readers without SVG 2 glyph references.
    ziamath.config.svg2 = False
except ImportError:
    ziamath = None

_SIZE = 24
_LOCK = threading.Lock()  # the renderer shares font and glyph state across exports


def _fix_tex(tex: str) -> str:
    r"""\text{ M H_2SO_4} would print the underscore. Same rule as PR.fixTex in web/js/common/markup.js."""
    def repl(m: re.Match) -> str:
        words, power = m.group(1), m.group(2) or ""
        if "$" in words or not re.search(r"(?<!\\)[_^]", words):
            return m.group(0)
        joins = power and re.search(r"_(?:\{[^{}]*\}|\w)$", words)
        return r"\mathrm{" + words.replace(" ", r"\ ") + (power if joins else "") + "}" + ("" if joins else power)
    return re.sub(r"\\(?:text|textrm|mbox)\{((?:[^{}]|\{[^{}]*\})*)\}(\^(?:\{[^{}]*\}|[^\s{}\\]))?", repl, tex)


def render_equation(tex: str, display: bool) -> tuple[bytes, str] | None:
    """Return SVG bytes and font-relative sizing, or keep the original TeX."""
    if ziamath is None or not tex or len(tex) > 8192 or re.search(r"\\(?:def|gdef|newcommand|renewcommand|href|url)\b", tex):
        return None
    try:
        with _LOCK:
            equation = ziamath.Math.fromlatex(_fix_tex(tex), size=_SIZE, inline=not display)
            if re.search(r"\\[a-zA-Z]+", "".join(equation.mathml.itertext())):
                return None  # unknown commands would be typeset literally
            svg = equation.svgxml()
            width = float(svg.attrib["width"]) / _SIZE
            shift = (equation.getyofst() - equation.margin) / _SIZE
        if not len(svg) or any("url(" in v.lower() for el in svg.iter() for v in el.attrib.values()):
            return None
        style = f"width:{width:.3f}em"
        if not display:
            style += f";vertical-align:{shift:.3f}em"
        return ET.tostring(svg, encoding="utf-8"), style
    except Exception:
        # One malformed or unsupported expression must not discard the book.
        return None
