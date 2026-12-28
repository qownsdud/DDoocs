"""DOC export (RTF 1.9.1) and import (OLE2 / OOXML / RTF / HTML / plain text) for the DDoocs AST."""
from __future__ import annotations

import base64
import io
import json
import re
from dataclasses import dataclass, replace
from urllib.parse import unquote_to_bytes

from app.schema import (
    BlockNode, BorderSpec, CommentNode, DDoocsDocument, InlineNode, Metadata, PageSetup,
    ParagraphStyle, TableCellNode, TableRowNode, TextStyle,
)
from app.services import docx_codec, html_codec, java_bridge

DEFAULT_TITLE = "제목 없는 문서"
_OLE2_MAGIC = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"
_CONTROL_CHARS = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")
_DATA_URI = re.compile(r"data:([^,]*),(.*)", re.DOTALL)
_MONO_FONT = "Consolas"
_MATH_FONT = "Cambria Math"
_CODE_BG = "#f1f5f9"

_ALIGN_OUT = {"left": "ql", "center": "qc", "right": "qr", "justify": "qj", "distribute": "qd"}
_ALIGN_IN = {word: name for name, word in _ALIGN_OUT.items()}
_BORDER_OUT = {"solid": "brdrs", "double": "brdrdb", "dashed": "brdrdash", "dotted": "brdrdot",
               "none": "brdrnone"}
_BORDER_IN = {"brdrs": "solid", "brdrth": "solid", "brdrhair": "solid", "brdrsh": "solid",
              "brdrdb": "double", "brdrtriple": "double", "brdrdash": "dashed",
              "brdrdashsm": "dashed", "brdrdashd": "dashed", "brdrdashdd": "dashed",
              "brdrdot": "dotted", "brdrnone": "none", "brdrnil": "none"}
_SIDES = {"t": "Top", "b": "Bottom", "l": "Left", "r": "Right"}


# ====================================================================== export

def _escape(text: str) -> str:
    """Escapes text to pure-ASCII RTF."""
    text = _CONTROL_CHARS.sub("", text.replace("\r\n", "\n").replace("\r", "\n"))
    out: list[str] = []
    for char in text:
        if char in "\\{}":
            out.append("\\" + char)
        elif char == "\n":
            out.append("\\line ")
        elif char == "\t":
            out.append("\\tab ")
        elif " " <= char <= "~":
            out.append(char)
        else:
            units = char.encode("utf-16-le", errors="surrogatepass")
            for i in range(0, len(units), 2):
                out.append(f"\\u{int.from_bytes(units[i:i + 2], 'little', signed=True)}?")
    return "".join(out)


def _tw_mm(mm: float) -> int:
    return int(round(mm * 1440 / 25.4))


def _tw_pt(points: float) -> int:
    return int(round(points * 20))


class _Writer:
    def __init__(self, content_mm: float) -> None:
        self.content_mm = content_mm
        self.fonts: list[str] = [TextStyle().fontFamily]
        self.colors: list[str] = []

    def font(self, name: str) -> int:
        name = (name or "").replace(";", "").strip() or TextStyle().fontFamily
        if name == "monospace":
            name = _MONO_FONT
        if name not in self.fonts:
            self.fonts.append(name)
        return self.fonts.index(name)

    def color(self, value: str | None) -> int:
        """1-based color table index; 0 means automatic."""
        rgb = docx_codec._hex(value)
        if not rgb:
            return 0
        if rgb not in self.colors:
            self.colors.append(rgb)
        return self.colors.index(rgb) + 1

    def run(self, text: str, style: TextStyle, font: str | None = None) -> str:
        if not text:
            return ""
        size = min(max(style.fontSizePt, 1.0), 1638.0)
        words = [f"\\f{self.font(font or style.fontFamily)}", f"\\fs{int(round(size * 2))}"]
        for flag, word in ((style.bold, "\\b"), (style.italic, "\\i"), (style.underline, "\\ul"),
                           (style.strikethrough, "\\strike")):
            if flag:
                words.append(word)
        if style.superscript:
            words.append("\\super")
        elif style.subscript:
            words.append("\\sub")
        if color := self.color(style.color):
            words.append(f"\\cf{color}")
        if back := self.color(style.highlight):
            words.append(f"\\chshdng0\\chcbpat{back}\\cb{back}")
        if style.letterSpacingPct:
            spacing = size * style.letterSpacingPct / 100.0
            words.append(f"\\expnd{int(round(spacing * 4))}\\expndtw{_tw_pt(spacing)}")
        if style.charScalePct != 100:
            words.append(f"\\charscalex{int(round(min(max(style.charScalePct, 1), 600)))}")
        result = "{" + "".join(words) + " " + _escape(text) + "}"
        url = (style.link or "").strip()
        if re.match(r"(?i)(https?|mailto|tel):", url):
            url = url.replace('"', "%22")
            result = ('{\\field{\\*\\fldinst HYPERLINK "' + _escape(url) + '"}{\\fldrslt '
                      + result + "}}")
        return result

    def inlines(self, inlines: list[InlineNode], font: str | None = None) -> str:
        return "".join(
            self.run(i.text or (i.latex or "" if i.type == "math_inline" else ""), i.style,
                     font or (_MATH_FONT if i.type == "math_inline" else None))
            for i in inlines if i.style.changeType != "delete")

    def para_props(self, style: ParagraphStyle) -> str:
        words = [f"\\{_ALIGN_OUT[style.align]}",
                 f"\\sl{int(round(max(style.lineHeight, 1.0) * 2.4))}\\slmult1",
                 f"\\sb{_tw_pt(max(style.spaceBeforePt, 0))}",
                 f"\\sa{_tw_pt(max(style.spaceAfterPt, 0))}",
                 f"\\li{_tw_pt(style.indentLeftPt)}", f"\\fi{_tw_pt(style.indentFirstLinePt)}"]
        if back := self.color(style.backgroundColor):
            words.append(f"\\cbpat{back}")
        if border := self.color(style.borderLeftColor):
            words.append(f"\\brdrl\\brdrs\\brdrw60\\brsp160\\brdrcf{border}")
        return "".join(words)

    # ---- blocks ----

    def blocks(self, blocks: list[BlockNode], level: int, width_mm: float) -> list[tuple[str, str]]:
        """(kind, rtf) items; "p" items still need their paragraph or cell terminator."""
        start = "\\pard\\plain" + (f"\\intbl\\itap{level}" if level else "")
        items: list[tuple[str, str]] = []
        counters: dict[int, int] = {}
        for block in blocks:
            if block.type != "list_item":
                counters.clear()
            if block.type == "table":
                if items and items[-1][0] == "table":
                    items.append(("raw", f"{{\\*\\ddtblend{level}}}"))
                if rtf := self.table(block, level + 1, width_mm):
                    items.append(("table", rtf))
            elif block.type == "page_break":
                if not level:
                    items.append(("raw", start + "\\page "))
            elif block.type == "image":
                style = block.style.model_copy(update={
                    "align": block.align or "left", "lineHeight": 100.0, "indentFirstLinePt": 0.0})
                body = self.picture(block, width_mm) or self.run(
                    f"[이미지: {block.alt or block.caption or ''}]", TextStyle())
                items.append(("p", start + self.para_props(style) + " " + body))
                if block.caption:
                    caption = ParagraphStyle(align=block.align or "left", lineHeight=130.0)
                    items.append(("p", start + self.para_props(caption) + "{\\*\\ddblock caption}"
                                  + self.run(block.caption,
                                             TextStyle(fontSizePt=9.0, color="#4b5563"))))
            else:
                items.append(("p", start + self.paragraph(block, counters)))
        return items

    def paragraph(self, block: BlockNode, counters: dict[int, int]) -> str:
        style = block.style.model_copy()
        inlines = block.inlines
        base = inlines[0].style if inlines else TextStyle()
        plain = base.model_copy(update={
            "link": None, "superscript": False, "subscript": False, "underline": False,
            "strikethrough": False, "highlight": None})
        meta = prefix = extra = ""
        font = None
        if block.type == "heading":
            extra = f"\\outlinelevel{min(max(block.level or 1, 1), 6) - 1}\\keepn"
        elif block.type == "list_item":
            level = max(block.listLevel or 0, 0)
            for deeper in [key for key in counters if key > level]:
                del counters[deeper]
            kind = block.listType or "bullet"
            if kind == "ordered":
                counters[level] = counters.get(level, 0) + 1
                marker = f"{counters[level]}."
            else:
                counters.pop(level, None)
                marker = ("☑" if block.checked else "☐") if kind == "task" else "•"
            style.indentLeftPt += 18.0 * level
            meta = f"list_item {kind} {level} {int(bool(block.checked))}"
            prefix = marker + " "
        elif block.type == "blockquote":
            style.borderLeftColor = style.borderLeftColor or "#cbd5e1"
            meta = "blockquote"
        elif block.type == "callout":
            style.backgroundColor = style.backgroundColor or _CODE_BG
            style.borderLeftColor = style.borderLeftColor or "#3b82f6"
            meta = "callout"
            prefix = f"{block.calloutIcon} " if block.calloutIcon else ""
        elif block.type == "code_block":
            style.backgroundColor = style.backgroundColor or _CODE_BG
            font = _MONO_FONT
            meta = "code_block"
        elif block.type == "math_block":
            font = _MATH_FONT
            inlines = [InlineNode(text=block.latex or "")]
            meta = "math_block"
        elif block.type == "horizontal_rule":
            extra = f"\\brdrb\\brdrs\\brdrw15\\brdrcf{self.color('#94a3b8')}"
            meta = "horizontal_rule"
            inlines = []

        out = self.para_props(style) + extra
        if meta:
            out += "{\\*\\ddblock " + meta + "}"
        if prefix:
            out += "{\\ddpfx " + self.run(prefix, plain) + "}"
        body = self.inlines(inlines, font)
        if not body:  # keeps the height of an empty line
            body = f"\\fs{int(round(base.fontSizePt * 2))} "
        return out + body  # body always starts with "{" or "\"; a space here could become text

    # ---- images ----

    def picture(self, block: BlockNode, width_mm: float) -> str:
        match = _DATA_URI.match(block.src or "")
        if not match:  # remote sources are never fetched
            return ""
        meta, payload = match.groups()
        try:
            from PIL import Image

            data = (base64.b64decode(payload) if meta.lower().endswith(";base64")
                    else unquote_to_bytes(payload))
            with Image.open(io.BytesIO(data)) as image:
                px_w, px_h = image.size
                if image.format == "PNG":
                    blip = "pngblip"
                elif image.format == "JPEG":
                    blip = "jpegblip"
                else:
                    converted = io.BytesIO()
                    image.convert("RGBA").save(converted, format="PNG")
                    data, blip = converted.getvalue(), "pngblip"
        except Exception:  # damaged image data must not abort the whole export
            return ""
        if not px_w or not px_h:
            return ""
        width = block.widthMm if block.widthMm and block.widthMm > 0 else None
        height = block.heightMm if block.heightMm and block.heightMm > 0 else None
        if width is None and height is None:
            width = min(px_w * 25.4 / 96, width_mm)
        width = width or height * px_w / px_h
        height = height or width * px_h / px_w
        hexed = data.hex()
        lines = "\n".join(hexed[i:i + 128] for i in range(0, len(hexed), 128))
        return (f"{{\\pict\\{blip}\\picw{px_w}\\pich{px_h}\\picwgoal{_tw_mm(width)}"
                f"\\pichgoal{_tw_mm(height)}\n{lines}}}")

    # ---- tables ----

    def table(self, block: BlockNode, level: int, width_mm: float) -> str:
        rows = block.rows or []
        grid: dict[tuple[int, int], tuple[int, int, int, int, TableCellNode]] = {}
        n_cols = 0
        for r, row in enumerate(rows):
            c = 0
            for cell in row.cells:
                while (r, c) in grid:
                    c += 1
                col_span = 1
                while col_span < max(cell.colSpan, 1) and (r, c + col_span) not in grid:
                    col_span += 1
                row_span = min(max(cell.rowSpan, 1), len(rows) - r)
                placed = (r, c, row_span, col_span, cell)
                for i in range(row_span):
                    for j in range(col_span):
                        grid[(r + i, c + j)] = placed
                c += col_span
                n_cols = max(n_cols, c)
        if not n_cols:
            return ""

        widths = list(block.colWidthsMm or [])[:n_cols]
        widths += [0.0] * (n_cols - len(widths))
        for _, c, _, col_span, cell in grid.values():
            if col_span == 1 and widths[c] <= 0 and cell.widthMm:
                widths[c] = cell.widthMm
        missing = sum(1 for w in widths if w <= 0)
        if missing:
            rest = width_mm - sum(w for w in widths if w > 0)
            share = rest / missing if rest > missing * 5 else width_mm / n_cols
            widths = [w if w > 0 else share for w in widths]

        out: list[str] = []
        for r, row in enumerate(rows):
            definition = "\\trowd\\trgaph70\\trleft0"
            if block.align in ("center", "right"):
                definition += "\\trqc" if block.align == "center" else "\\trqr"
            if row.heightMm:
                definition += f"\\trrh{_tw_mm(row.heightMm)}"
            if row.isHeader:
                definition += "\\trhdr"
            contents: list[str] = []
            nested = False
            right = 0.0
            mark = "\\nestcell " if level > 1 else "\\cell "
            for c in range(n_cols):
                right += widths[c]
                items: list[tuple[str, str]] = []
                if (r, c) in grid:
                    top, left, row_span, col_span, cell = grid[(r, c)]
                    definition += self.cell_props(cell)
                    if col_span > 1:
                        definition += "\\clmgf" if c == left else "\\clmrg"
                    if row_span > 1:
                        definition += "\\clvmgf" if r == top else "\\clvmrg"
                    if r == top and c == left:
                        inner = max(sum(widths[c:c + col_span]) - 2 * cell.paddingPt * 25.4 / 72, 5.0)
                        items = self.blocks(cell.blocks, level, inner)
                definition += f"\\cellx{_tw_mm(right)}\n"
                nested |= any(kind == "table" for kind, _ in items)
                if not items or items[-1][0] != "p":
                    items.append(("p", f"\\pard\\plain\\intbl\\itap{level} "))
                body = "".join(rtf + ("\\par\n" if kind == "p" else "\n")
                               for kind, rtf in items[:-1])
                contents.append(body + items[-1][1] + mark + "\n")
            if level > 1:
                out.append("".join(contents) + "{\\*\\nesttableprops" + definition
                           + "\\nestrow}{\\nonesttables\\par}\n")
            else:
                # Nested row definitions replace the current one, so repeat ours before \row.
                out.append(definition + "".join(contents) + (definition if nested else "")
                           + "\\row\n")
        return "".join(out)

    def cell_props(self, cell: TableCellNode) -> str:
        words = [{"top": "\\clvertalt", "middle": "\\clvertalc", "bottom": "\\clvertalb"}
                 [cell.verticalAlign]]
        for key, side in _SIDES.items():
            spec = getattr(cell, "border" + side) or BorderSpec()
            words.append(f"\\clbrdr{key}\\{_BORDER_OUT[spec.style]}")
            if spec.style != "none":
                width = min(max(_tw_pt(spec.widthPt), 1), 75)
                words.append(f"\\brdrw{width}\\brdrcf{self.color(spec.color)}")
        if back := self.color(cell.backgroundColor):
            words.append(f"\\clcbpat{back}")
        padding = _tw_pt(max(cell.paddingPt, 0.0))
        words.extend(f"\\clpad{key}{padding}\\clpadf{key}3" for key in _SIDES)
        return "".join(words)


def export_doc(doc: DDoocsDocument) -> bytes:
    page = doc.pageSetup
    width, height = page.widthMm, page.heightMm
    landscape = page.orientation == "landscape"
    if landscape != (width > height):
        width, height = height, width
    columns = max(page.columns, 1)
    content = width - page.marginLeftMm - page.marginRightMm
    writer = _Writer(max((content - page.columnGapMm * (columns - 1)) / columns, 10.0))

    body = "".join(rtf + ("\\par\n" if kind == "p" else "\n")
                   for kind, rtf in writer.blocks(doc.blocks, 0, writer.content_mm))

    geometry = (f"\\paperw{_tw_mm(width)}\\paperh{_tw_mm(height)}"
                f"\\margl{_tw_mm(page.marginLeftMm)}\\margr{_tw_mm(page.marginRightMm)}"
                f"\\margt{_tw_mm(page.marginTopMm)}\\margb{_tw_mm(page.marginBottomMm)}"
                f"\\headery{_tw_mm(page.headerMm)}\\footery{_tw_mm(page.footerMm)}")
    if landscape:
        geometry += "\\landscape"
    section = "\\sectd" + ("\\lndscpsxn" if landscape else "")
    if columns > 1:
        section += f"\\cols{columns}\\colsx{_tw_mm(page.columnGapMm)}"
    small = TextStyle(fontSizePt=9.0)
    if page.headerText:
        section += "{\\header\\pard\\plain\\qc " + writer.run(page.headerText, small) + "\\par}"
    if page.footerText or page.showPageNumbers:
        footer = writer.run(page.footerText, small)
        if page.showPageNumbers:
            if page.footerText:
                footer += writer.run("  ", small)
            footer += "{\\field{\\*\\fldinst PAGE}{\\fldrslt 1}}"
        section += "{\\footer\\pard\\plain\\qc " + footer + "\\par}"

    extra = {"metadata": doc.metadata.to_json_dict(), "pageSetup": page.to_json_dict(),
             "comments": [c.to_json_dict() for c in doc.comments]}
    packed = base64.b64encode(json.dumps(extra).encode("ascii")).decode("ascii")

    fonts = "".join(f"{{\\f{i}\\fnil\\fcharset129 {_escape(name)};}}"
                    for i, name in enumerate(writer.fonts))
    colors = "".join(f"\\red{int(c[:2], 16)}\\green{int(c[2:4], 16)}\\blue{int(c[4:], 16)};"
                     for c in writer.colors)
    info = ("{\\info{\\title " + _escape(doc.metadata.title) + "}{\\author "
            + _escape(doc.metadata.author) + "}}")
    rtf = ("{\\rtf1\\ansi\\ansicpg949\\deff0\\uc1\n"
           f"{{\\fonttbl{fonts}}}\n{{\\colortbl ;{colors}}}\n{info}\n"
           f"{{\\*\\ddoocsjson {packed}}}\n{geometry}\n{section}\n{body}}}")
    return rtf.encode("ascii")


# ====================================================================== RTF import

_TOKEN = re.compile(
    r"\\([a-zA-Z]{1,32})(-?\d{1,10})? ?|\\'([0-9a-fA-F]{2})|\\(.)|([{}])|([\r\n]+)|([^\\{}\r\n]+)",
    re.DOTALL)

_SKIP_WORDS = {"stylesheet", "info", "listtable", "listoverridetable", "themedata", "revtbl",
               "rsidtbl", "generator", "footnote", "annotation", "objdata", "nonshppict",
               "nonesttables", "filetbl", "private", "xmlnstbl"}
_STAR_DESTS = {"ddoocsjson": "ddjson", "ddblock": "ddblock", "ddtblend": "body",
               "fldinst": "fldinst", "shppict": "body", "nesttableprops": "body"}
_HF_WORDS = ("header", "headerr", "headerl", "headerf", "footer", "footerr", "footerl", "footerf")
_SYMBOL_WORDS = {"tab": "\t", "line": "\n", "emdash": "—", "endash": "–", "bullet": "•",
                 "lquote": "‘", "rquote": "’", "ldblquote": "“", "rdblquote": "”",
                 "emspace": "\u2003", "enspace": "\u2002"}


@dataclass
class _State:
    dest: str = "body"
    uc: int = 1
    link: str | None = None
    # character properties
    font: int = 0
    size: float = 12.0
    bold: bool = False
    italic: bool = False
    underline: bool = False
    strike: bool = False
    sup: bool = False
    sub: bool = False
    fg: int = 0
    bg: int = 0
    expand: int = 0
    scale: int = 100
    # paragraph properties
    align: str = "left"
    line: int = 0
    line_mult: bool = False
    before: int = 0
    after: int = 0
    left: int = 0
    first: int = 0
    para_bg: int = 0
    border_side: str = ""
    border_left: int | None = None
    border_bottom: bool = False
    outline: int | None = None
    intbl: bool = False
    itap: int = 0

    def plain(self, font: int) -> None:
        self.font, self.size, self.fg, self.bg, self.expand, self.scale = font, 12.0, 0, 0, 0, 100
        self.bold = self.italic = self.underline = self.strike = self.sup = self.sub = False

    def pard(self) -> None:
        self.align, self.line, self.line_mult, self.before, self.after = "left", 0, False, 0, 0
        self.left, self.first, self.para_bg, self.border_side = 0, 0, 0, ""
        self.border_left, self.border_bottom, self.outline = None, False, None
        self.intbl, self.itap = False, 0

    @property
    def level(self) -> int:
        return max(self.itap, 1) if self.intbl or self.itap else 0


class _Table:
    def __init__(self) -> None:
        self.rows: list[tuple[dict, list[list[BlockNode]]]] = []
        self.cells: list[list[BlockNode]] = []
        self.buffer: list[BlockNode] = []


def _new_cell_def() -> dict:
    return {"borders": {}}


def _new_row_def() -> dict:
    return {"cells": [], "left": 0, "height": 0, "header": False, "align": None}


class _RtfParser:
    def __init__(self) -> None:
        self.state = _State()
        self.stack: list[_State] = []
        self.fonts: dict[int, str] = {}
        self.font_id = 0
        self.default_font = 0
        self.colors: list[str | None] = []
        self.rgb: dict[str, int] = {}
        self.blocks: list[BlockNode] = []
        self.tables: list[_Table] = []
        self.row = _new_row_def()
        self.cell_def = _new_cell_def()
        self.border: dict | None = None  # cell border being described
        self.runs: list[InlineNode] = []
        self.special = False  # current paragraph already produced an image or page break
        self.meta: list[str] = []
        self.prefix = ""
        self.listtext = ""
        self.hf: dict[str, str] = {}
        self.text: dict[str, list[str]] = {}
        self.pict: dict = {}
        self.page: dict[str, int] = {}
        self.landscape = False
        self.page_numbers = False
        self.field_url: str | None = None
        self.extra: dict = {}

    # ---- tokenizing ----

    def parse(self, source: str) -> None:
        pos, skip = 0, 0
        raw = bytearray()  # consecutive bytes are decoded together for DBCS characters
        star = False

        def flush() -> None:
            if raw:
                self.emit(raw.decode("cp949", errors="replace"))
                raw.clear()

        while pos < len(source):
            match = _TOKEN.match(source, pos)
            if not match:
                break
            pos = match.end()
            word, number, hexed, symbol, brace, newline, text = match.groups()
            if newline:
                continue
            if text is not None:
                used = min(skip, len(text))
                skip -= used
                raw += text[used:].encode("latin-1", errors="replace")
                continue
            if hexed:
                if skip:
                    skip -= 1
                else:
                    raw.append(int(hexed, 16))
                continue
            flush()
            if brace:
                skip, star = 0, False
                if brace == "{":
                    self.stack.append(self.state)
                    self.state = replace(self.state)
                elif self.stack:
                    old, self.state = self.state, self.stack.pop()
                    if old.dest != self.state.dest:
                        self.close(old.dest)
                continue
            if word == "bin":
                length = max(int(number or 0), 0)
                if self.state.dest == "pict":
                    self.pict["bin"] = source[pos:pos + length].encode("latin-1", errors="replace")
                pos += length
                continue
            if skip:
                skip -= 1
                continue
            if symbol:
                if symbol == "*":
                    star = True
                elif symbol in "\\{}":
                    self.emit(symbol)
                elif symbol == "~":
                    self.emit("\u00a0")
                elif symbol == "_":
                    self.emit("\u2011")
                elif symbol in "\r\n":
                    self.control("par", None)
                continue
            value = int(number) if number is not None else None
            if star:
                star = False
                if word in _STAR_DESTS:
                    if self.state.dest != "skip":
                        self.state.dest = _STAR_DESTS[word]
                    if word == "ddtblend":  # separates adjacent tables at this depth
                        self.container(value or 0)
                else:
                    self.state.dest = "skip"
                continue
            if word == "u" and value is not None:
                self.emit(chr(value & 0xFFFF))
                skip = self.state.uc
                continue
            self.control(word, value)
        flush()
        if self.runs:
            self.end_paragraph()
        self.container(0)

    # ---- destinations ----

    def emit(self, text: str) -> None:
        dest = self.state.dest
        if dest == "body":
            self.add_run(text)
        elif dest == "fonttbl":
            parts = self.text.setdefault(dest, [])
            parts.append(text)
            if ";" in text:
                self.fonts[self.font_id] = "".join(parts).split(";")[0].strip()
                parts.clear()
        elif dest == "colortbl":
            for _ in range(text.count(";")):
                self.colors.append("#{:02x}{:02x}{:02x}".format(
                    *(self.rgb.get(k, 0) & 255 for k in ("red", "green", "blue")))
                    if self.rgb else None)
                self.rgb = {}
        elif dest != "skip":
            self.text.setdefault(dest, []).append(text)

    def close(self, dest: str) -> None:
        if dest == "pict":
            self.add_picture()
            return
        value = "".join(self.text.pop(dest, []))
        if dest in _HF_WORDS:
            self.hf[dest] = value.strip("\n ")
        elif dest == "ddblock":
            self.meta = value.split()
        elif dest == "pfx":
            self.prefix = value
        elif dest == "listtext":
            self.listtext = value.strip() or "•"
        elif dest == "fldinst":
            link = re.search(r'HYPERLINK\s+"([^"]*)"', value)
            self.field_url = link.group(1) if link else None
            if value.split()[:1] == ["PAGE"]:
                self.field_url = "PAGE"
        elif dest == "ddjson":
            try:
                self.extra = json.loads(base64.b64decode("".join(value.split())))
            except ValueError:
                self.extra = {}

    def control(self, word: str, value: int | None) -> None:
        state = self.state
        if state.dest == "skip":
            return
        number = value or 0
        on = value != 0
        # destinations
        if word in _SKIP_WORDS:
            state.dest = "skip"
        elif word in ("fonttbl", "colortbl", "pict", "listtext", "pntext") or word in _HF_WORDS:
            state.dest = "listtext" if word == "pntext" else word
            if word == "pict":
                self.pict = {}
        elif word == "ddpfx":
            state.dest = "pfx"
        elif word == "fldrslt":
            if self.field_url == "PAGE":
                if state.dest in _HF_WORDS:
                    self.page_numbers = True
                    state.dest = "skip"
            else:
                state.link = self.field_url
            self.field_url = None
        elif state.dest == "fonttbl":
            if word == "f":
                self.font_id = number
        elif state.dest == "colortbl":
            if word in ("red", "green", "blue"):
                self.rgb[word] = number
        elif state.dest == "pict":
            if word in ("pngblip", "jpegblip"):
                self.pict["type"] = "png" if word == "pngblip" else "jpeg"
            elif word in ("picwgoal", "pichgoal", "picscalex", "picscaley"):
                self.pict[word] = number
        # text
        elif word in _SYMBOL_WORDS:
            self.emit(_SYMBOL_WORDS[word])
        elif word == "uc":
            state.uc = max(number, 0)
        elif word in ("par", "sect"):
            if state.dest == "body":
                self.end_paragraph()
            elif state.dest in _HF_WORDS:
                self.emit("\n")
        elif word == "page":
            if state.dest == "body" and not state.level:
                if self.runs:
                    self.end_paragraph()
                self.container(0).append(BlockNode(type="page_break"))
        elif word == "pagebb":
            if not state.level:
                self.container(0).append(BlockNode(type="page_break"))
        # tables
        elif word in ("cell", "nestcell"):
            self.end_cell(max(state.itap, 2) if word == "nestcell" else 1)
        elif word in ("row", "nestrow"):
            self.end_row(max(state.itap, 2) if word == "nestrow" else 1)
        elif word == "trowd":
            self.row, self.cell_def, self.border = _new_row_def(), _new_cell_def(), None
        elif word == "trleft":
            self.row["left"] = number
        elif word == "trrh":
            self.row["height"] = abs(number)
        elif word == "trhdr":
            self.row["header"] = True
        elif word in ("trqc", "trqr"):
            self.row["align"] = "center" if word == "trqc" else "right"
        elif word == "cellx":
            self.cell_def["x"] = number
            self.row["cells"].append(self.cell_def)
            self.cell_def, self.border = _new_cell_def(), None
        elif word in ("clmgf", "clmrg", "clvmgf", "clvmrg"):
            self.cell_def[word] = True
        elif word == "clcbpat":
            self.cell_def["bg"] = number
        elif word in ("clvertalt", "clvertalc", "clvertalb"):
            self.cell_def["valign"] = {"t": "top", "c": "middle", "b": "bottom"}[word[-1]]
        elif word in ("clpadt", "clpadl"):
            self.cell_def["padding"] = number
        elif word in ("clbrdrt", "clbrdrb", "clbrdrl", "clbrdrr"):
            self.border = self.cell_def["borders"].setdefault(_SIDES[word[-1]], {})
            state.border_side = ""
        elif word in ("brdrt", "brdrb", "brdrl", "brdrr"):
            self.border = None
            state.border_side = word[-1]
            state.border_bottom |= word == "brdrb"
            if word == "brdrl":
                state.border_left = 0
        elif word in _BORDER_IN:
            if self.border is not None:
                self.border["style"] = _BORDER_IN[word]
        elif word == "brdrw":
            if self.border is not None:
                self.border["width"] = number
        elif word == "brdrcf":
            if self.border is not None:
                self.border["color"] = number
            elif state.border_side == "l":
                state.border_left = number
        # page
        elif word in ("paperw", "paperh", "margl", "margr", "margt", "margb", "headery",
                      "footery", "cols", "colsx"):
            self.page[word] = number
        elif word in ("landscape", "lndscpsxn"):
            self.landscape = True
        elif word == "deff":
            self.default_font = state.font = number
        # characters
        elif word == "plain":
            state.plain(self.default_font)
        elif word == "f":
            state.font = number
        elif word == "fs":
            state.size = number / 2 if number > 0 else 12.0
        elif word == "b":
            state.bold = on
        elif word == "i":
            state.italic = on
        elif word in ("ul", "uld", "uldb", "ulw", "uldash", "ulwave", "ulth"):
            state.underline = on
        elif word == "ulnone":
            state.underline = False
        elif word in ("strike", "striked"):
            state.strike = on
        elif word == "super":
            state.sup, state.sub = on, False
        elif word == "sub":
            state.sub, state.sup = on, False
        elif word == "nosupersub":
            state.sup = state.sub = False
        elif word == "cf":
            state.fg = number
        elif word in ("cb", "highlight", "chcbpat"):
            state.bg = number
        elif word == "expndtw":
            state.expand = number
        elif word == "charscalex":
            state.scale = number or 100
        # paragraphs
        elif word == "pard":
            state.pard()
            self.border = None
        elif word in _ALIGN_IN:
            state.align = _ALIGN_IN[word]
        elif word == "sl":
            state.line = number
        elif word == "slmult":
            state.line_mult = number == 1
        elif word == "sb":
            state.before = number
        elif word == "sa":
            state.after = number
        elif word == "li":
            state.left = number
        elif word == "fi":
            state.first = number
        elif word == "cbpat":
            state.para_bg = number
        elif word == "outlinelevel":
            state.outline = number
        elif word == "intbl":
            state.intbl = True
        elif word == "itap":
            state.itap = number

    # ---- content ----

    def color(self, index: int) -> str | None:
        return self.colors[index] if 0 < index < len(self.colors) else None

    def add_run(self, text: str) -> None:
        s = self.state
        style = TextStyle(
            fontSizePt=s.size, bold=s.bold, italic=s.italic, underline=s.underline,
            strikethrough=s.strike, superscript=s.sup, subscript=s.sub, highlight=self.color(s.bg),
            letterSpacingPct=round(s.expand / 20.0 / s.size * 100.0, 2), charScalePct=s.scale,
            link=s.link)
        style.fontFamily = self.fonts.get(s.font) or style.fontFamily
        style.color = self.color(s.fg) or style.color
        if self.runs and self.runs[-1].style == style:
            self.runs[-1].text += text
        else:
            self.runs.append(InlineNode(text=text, style=style))

    def paragraph_style(self) -> ParagraphStyle:
        s = self.state
        font_pt = self.runs[0].style.fontSizePt if self.runs else s.size
        height = 100.0
        if s.line:
            height = round(s.line / 240 * 100 if s.line_mult else abs(s.line) / 20 / font_pt * 100, 2)
        return ParagraphStyle(
            align=s.align, lineHeight=height, spaceBeforePt=s.before / 20,
            spaceAfterPt=s.after / 20, indentLeftPt=s.left / 20, indentFirstLinePt=s.first / 20,
            backgroundColor=self.color(s.para_bg),
            borderLeftColor=None if s.border_left is None
            else self.color(s.border_left) or "#000000")

    def container(self, level: int) -> list[BlockNode]:
        """Block list at a table depth, closing any deeper tables first."""
        while len(self.tables) > level:
            table = self.tables.pop()
            if table.cells or table.buffer:  # unterminated row
                if table.buffer:
                    table.cells.append(table.buffer)
                table.rows.append((self.row, table.cells))
            parent = self.tables[-1].buffer if self.tables else self.blocks
            if table.rows:
                parent.append(self.build_table(table))
        while len(self.tables) < level:
            self.tables.append(_Table())
        return self.tables[-1].buffer if level else self.blocks

    def end_paragraph(self, level: int | None = None, closing_cell: bool = False) -> None:
        level = self.state.level if level is None else level
        target = self.container(level)
        style = self.paragraph_style()
        meta, runs = self.meta, self.runs
        kind = meta[0] if meta else ""
        block = BlockNode(style=style, inlines=runs)
        if self.state.outline is not None and 0 <= self.state.outline < 6:
            block.type, block.level = "heading", self.state.outline + 1
        if kind == "list_item" and len(meta) == 4:
            block.type, block.listType = "list_item", meta[1]
            block.listLevel = int(meta[2])
            block.checked = meta[3] == "1" if meta[1] == "task" else None
            style.indentLeftPt = max(style.indentLeftPt - 18.0 * block.listLevel, 0.0)
        elif kind in ("blockquote", "code_block", "horizontal_rule"):
            block.type = kind
        elif kind == "callout":
            block.type, block.calloutIcon = kind, self.prefix.strip() or None
        elif kind == "math_block":
            block.type, block.latex, block.inlines = kind, "".join(r.text for r in runs), []
        elif self.listtext:
            ordered = re.match(r"\(?(\d+|[A-Za-z]|[ivxIVX]+)[.)]", self.listtext)
            block.type, block.listType, block.listLevel = (
                "list_item", "ordered" if ordered else "bullet", 0)
        elif not runs and self.state.border_bottom:
            block.type = "horizontal_rule"

        image = target[-1] if target and target[-1].type == "image" else None
        if kind == "caption" and image is not None:
            image.caption = "".join(r.text for r in runs)
        elif runs or meta or self.listtext:
            target.append(block)
        elif not self.special and not (closing_cell and target and target[-1].type == "table"):
            target.append(block)
        self.runs, self.meta, self.prefix, self.listtext, self.special = [], [], "", "", False

    def end_cell(self, level: int) -> None:
        self.end_paragraph(level, closing_cell=True)
        table = self.tables[level - 1]
        table.cells.append(table.buffer)
        table.buffer = []

    def end_row(self, level: int) -> None:
        self.container(level)
        table = self.tables[level - 1]
        if table.cells:
            table.rows.append((self.row, table.cells))
            table.cells = []

    def add_picture(self) -> None:
        info = self.pict
        hexed = re.sub(r"[^0-9a-fA-F]", "", "".join(self.text.pop("pict", [])))
        data = info.get("bin") or bytes.fromhex(hexed[:len(hexed) // 2 * 2])
        if "type" not in info or not data or self.state.dest != "body":
            return
        if self.runs:
            self.end_paragraph()
        encoded = base64.b64encode(data).decode("ascii")

        def size(goal: str, scale: str) -> float | None:
            twips = info.get(goal, 0) * (info.get(scale, 100) or 100) / 100
            return round(twips * 25.4 / 1440, 2) or None

        align = self.state.align if self.state.align in ("center", "right") else "left"
        self.container(self.state.level).append(BlockNode(
            type="image", src=f"data:image/{info['type']};base64,{encoded}",
            widthMm=size("picwgoal", "picscalex"), heightMm=size("pichgoal", "picscaley"),
            align=align, style=self.paragraph_style()))
        self.special = True

    def build_table(self, table: _Table) -> BlockNode:
        # Collapse each row into (left, right, definition, blocks), applying horizontal merges.
        parsed: list[tuple[dict, list[list]]] = []
        for row, contents in table.rows:
            defs = row["cells"]
            cells: list[list] = []
            left = row["left"]
            for i in range(max(len(defs), len(contents))):
                cell_def = defs[i] if i < len(defs) else _new_cell_def()
                right = cell_def.get("x", left + 1440)
                blocks = list(contents[i]) if i < len(contents) else []
                if cell_def.get("clmrg") and cells:
                    cells[-1][1] = right
                    cells[-1][3].extend(b for b in blocks if b.type != "paragraph" or b.inlines)
                else:
                    cells.append([left, right, cell_def, blocks])
                left = right
            parsed.append((row, cells))

        edges: list[int] = []
        for x in sorted({x for _, cells in parsed for c in cells for x in c[:2]}):
            if not edges or x - edges[-1] > 10:
                edges.append(x)

        def column(x: int) -> int:
            return min(range(len(edges)), key=lambda i: abs(edges[i] - x))

        widths = [round((b - a) * 25.4 / 1440, 2) for a, b in zip(edges, edges[1:])]
        rows: list[TableRowNode] = []
        merging: dict[int, TableCellNode] = {}
        for row, cells in parsed:
            node = TableRowNode(
                heightMm=round(row["height"] * 25.4 / 1440, 2) or None, isHeader=row["header"])
            for left, right, cell_def, blocks in cells:
                start = column(left)
                span = max(column(right) - start, 1)
                if cell_def.get("clvmrg") and start in merging:
                    merging[start].rowSpan += 1
                    continue
                cell = TableCellNode(
                    colSpan=span, widthMm=round(sum(widths[start:start + span]), 2) or None,
                    backgroundColor=self.color(cell_def.get("bg", 0)),
                    verticalAlign=cell_def.get("valign", "top"), blocks=blocks or [BlockNode()])
                if "padding" in cell_def:
                    cell.paddingPt = cell_def["padding"] / 20
                for side in _SIDES.values():
                    edge = cell_def["borders"].get(side)
                    # RTF draws no line unless one is declared.
                    spec = BorderSpec(style=edge.get("style", "solid") if edge else "none")
                    if edge:
                        if "width" in edge:
                            spec.widthPt = edge["width"] / 20
                        spec.color = self.color(edge.get("color", 0)) or (
                            spec.color if spec.style == "none" else "#000000")
                    setattr(cell, "border" + side, spec)
                if cell_def.get("clvmgf"):
                    merging[start] = cell
                else:
                    merging.pop(start, None)
                node.cells.append(cell)
            rows.append(node)
        return BlockNode(type="table", rows=rows,
                         colWidthsMm=widths if widths and all(w > 0 for w in widths) else None,
                         align=parsed[0][0]["align"])

    # ---- document ----

    def page_setup(self) -> PageSetup:
        try:
            page = PageSetup.model_validate(self.extra.get("pageSetup") or {})
        except (ValueError, AttributeError):
            page = PageSetup()

        def mm(word: str, default: float) -> float:
            if word not in self.page:
                return default
            return round(self.page[word] * 25.4 / 1440, 1)

        # RTF defaults apply to foreign files that omit a value: Letter, 1.25in / 1in margins.
        page.widthMm = mm("paperw", 215.9)
        page.heightMm = mm("paperh", 279.4)
        if self.landscape and page.widthMm < page.heightMm:
            page.widthMm, page.heightMm = page.heightMm, page.widthMm
        page.orientation = "landscape" if page.widthMm > page.heightMm else "portrait"
        short, long = sorted((page.widthMm, page.heightMm))
        page.paperSize = next((name for name, (w, h) in docx_codec._PAPER_SIZES.items()
                               if abs(short - w) < 1 and abs(long - h) < 1), "custom")
        page.marginLeftMm = mm("margl", 31.8)
        page.marginRightMm = mm("margr", 31.8)
        page.marginTopMm = mm("margt", 25.4)
        page.marginBottomMm = mm("margb", 25.4)
        page.headerMm = mm("headery", 12.7)
        page.footerMm = mm("footery", 12.7)
        page.columns = max(self.page.get("cols", 1), 1)
        page.columnGapMm = mm("colsx", page.columnGapMm)

        def pick(prefix: str) -> str:
            return next((self.hf[k] for k in (prefix, prefix + "r", prefix + "l", prefix + "f")
                         if self.hf.get(k)), "")

        page.headerText = pick("header")
        page.footerText = pick("footer")
        page.showPageNumbers = self.page_numbers
        return page


def _import_rtf(data: bytes, title: str) -> DDoocsDocument:
    parser = _RtfParser()
    parser.parse(data.decode("latin-1"))

    def joined(text: str) -> str:  # \u escapes arrive as separate UTF-16 surrogates
        return text.encode("utf-16-le", "surrogatepass").decode("utf-16-le", "replace")

    def repair(blocks: list[BlockNode]) -> None:
        for block in blocks:
            for inline in block.inlines:
                inline.text = joined(inline.text)
                inline.style.fontFamily = joined(inline.style.fontFamily)
            for name in ("latex", "caption", "calloutIcon"):
                if value := getattr(block, name):
                    setattr(block, name, joined(value))
            for row in block.rows or []:
                for cell in row.cells:
                    repair(cell.blocks)

    repair(parser.blocks)
    page = parser.page_setup()
    page.headerText, page.footerText = joined(page.headerText), joined(page.footerText)

    metadata = Metadata(title=title)
    comments: list[CommentNode] = []
    try:
        saved = Metadata.model_validate(parser.extra.get("metadata") or {})
        metadata = saved.model_copy(update={"title": title if title != DEFAULT_TITLE else saved.title})
        comments = [CommentNode.model_validate(c) for c in parser.extra.get("comments") or []]
    except (ValueError, AttributeError, TypeError):
        pass  # the embedded extras are optional
    metadata.sourceFormat = "doc"
    return DDoocsDocument(metadata=metadata, pageSetup=page, blocks=parser.blocks,
                          comments=comments)


# ====================================================================== import

def _import_text(data: bytes, title: str) -> DDoocsDocument:
    if data[:2] in (b"\xff\xfe", b"\xfe\xff"):
        text = data.decode("utf-16", errors="replace")
    else:
        try:
            text = data.decode("utf-8-sig")
        except UnicodeDecodeError:
            text = data.decode("cp949", errors="replace")
    blocks = [BlockNode(inlines=[InlineNode(text=line)] if line else [])
              for line in _CONTROL_CHARS.sub("", text).splitlines()]
    return DDoocsDocument(metadata=Metadata(title=title, sourceFormat="doc"), blocks=blocks)


def import_doc(data: bytes, title: str = DEFAULT_TITLE) -> DDoocsDocument:
    if data[:8] == _OLE2_MAGIC:
        return java_bridge.import_doc_binary(data)
    if data[:4] == b"PK\x03\x04":
        doc = docx_codec.import_docx(data, title)
    else:
        stripped = data.removeprefix(b"\xef\xbb\xbf").lstrip()
        if stripped[:5] == b"{\\rtf":
            return _import_rtf(stripped, title)
        if not stripped[:16].lower().startswith((b"<html", b"<!doctype", b"<?xml")):
            return _import_text(data, title)
        doc = html_codec.import_html(data, title)
    doc.metadata.sourceFormat = "doc"
    return doc
