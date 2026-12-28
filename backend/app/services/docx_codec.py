"""DOCX (OOXML) export/import for the DDoocs AST."""
from __future__ import annotations

import base64
import binascii
import io
import re
from urllib.parse import unquote_to_bytes

from docx import Document
from docx.blkcntnr import BlockItemContainer
from docx.enum.section import WD_ORIENT
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
from docx.opc.constants import RELATIONSHIP_TYPE as RT
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Mm, Pt, RGBColor
from docx.text.paragraph import Paragraph
from lxml import etree

from app.schema import (
    BlockNode, BorderSpec, DDoocsDocument, InlineNode, Metadata, PageSetup,
    ParagraphStyle, TableCellNode, TableRowNode, TextStyle,
)

DEFAULT_TITLE = "제목 없는 문서"
_MONO_FONT = "Consolas"
_MATH_FONT = "Cambria Math"
_CODE_BG = "#f1f5f9"

_CONTROL_CHARS = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]")
_DATA_URI = re.compile(r"data:([^,]*),(.*)", re.DOTALL)

_VML_IMAGEDATA = "{urn:schemas-microsoft-com:vml}imagedata"

# Child order required by the OOXML schema; Word rejects files that violate it.
_PPR_ORDER = (
    "pStyle keepNext keepLines pageBreakBefore framePr widowControl numPr suppressLineNumbers pBdr "
    "shd tabs suppressAutoHyphens kinsoku wordWrap overflowPunct topLinePunct autoSpaceDE autoSpaceDN "
    "bidi adjustRightInd snapToGrid spacing ind contextualSpacing mirrorIndents suppressOverlap jc "
    "textDirection textAlignment textboxTightWrap outlineLvl divId cnfStyle rPr sectPr pPrChange"
).split()
_RPR_ORDER = (
    "rStyle rFonts b bCs i iCs caps smallCaps strike dstrike outline shadow emboss imprint noProof "
    "snapToGrid vanish webHidden color spacing w kern position sz szCs highlight u effect bdr shd "
    "fitText vertAlign rtl cs em lang eastAsianLayout specVanish oMath"
).split()
_TCPR_ORDER = (
    "cnfStyle tcW gridSpan hMerge vMerge tcBorders shd noWrap tcMar textDirection tcFitText vAlign "
    "hideMark"
).split()

_JC_OUT = {"left": "left", "center": "center", "right": "right", "justify": "both",
           "distribute": "distribute"}
_JC_IN = {"left": "left", "start": "left", "center": "center", "right": "right", "end": "right",
          "both": "justify", "distribute": "distribute"}
_BORDER_OUT = {"solid": "single", "double": "double", "dashed": "dashed", "dotted": "dotted",
               "none": "nil"}
_BORDER_IN = {"double": "double", "dashed": "dashed", "dashSmallGap": "dashed", "dotDash": "dashed",
              "dotDotDash": "dashed", "dotted": "dotted", "nil": "none", "none": "none"}
_HIGHLIGHTS = {
    "black": "#000000", "blue": "#0000ff", "cyan": "#00ffff", "green": "#00ff00",
    "magenta": "#ff00ff", "red": "#ff0000", "yellow": "#ffff00", "white": "#ffffff",
    "darkBlue": "#000080", "darkCyan": "#008080", "darkGreen": "#008000",
    "darkMagenta": "#800080", "darkRed": "#800000", "darkYellow": "#808000",
    "darkGray": "#808080", "lightGray": "#c0c0c0",
}
_PAPER_SIZES = {"A3": (297.0, 420.0), "A4": (210.0, 297.0), "A5": (148.0, 210.0),
                "B5": (182.0, 257.0), "Letter": (215.9, 279.4), "Legal": (215.9, 355.6)}


# ====================================================================== helpers

def _clean(text: str) -> str:
    return _CONTROL_CHARS.sub("", text.replace("\r\n", "\n").replace("\r", "\n"))


def _hex(color: str | None) -> str | None:
    """Converts a CSS hex/rgb color to OOXML RRGGBB."""
    if not color:
        return None
    text = color.strip().lower()
    if re.fullmatch(r"#[0-9a-f]{6}", text):
        return text[1:].upper()
    if re.fullmatch(r"#[0-9a-f]{3}", text):
        return "".join(ch * 2 for ch in text[1:]).upper()
    rgb = re.fullmatch(r"rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+).*\)", text)
    if rgb:
        return "".join(f"{min(int(v), 255):02X}" for v in rgb.groups())
    return None


def _twips_from_pt(points: float) -> int:
    return int(round(points * 20))


def _twips_from_mm(mm: float) -> int:
    return int(round(mm * 1440 / 25.4))


def _element(tag: str, **attrs: object) -> etree._Element:
    element = OxmlElement(f"w:{tag}")
    for name, value in attrs.items():
        element.set(qn(f"w:{name}"), str(value))
    return element


def _child(parent: etree._Element, tag: str, order: list[str], **attrs: object) -> etree._Element:
    """Gets or creates parent's child at its schema position and sets attributes."""
    child = parent.find(qn(f"w:{tag}"))
    if child is None:
        child = _element(tag)
        later = {qn(f"w:{name}") for name in order[order.index(tag) + 1:]}
        successor = next((c for c in parent if c.tag in later), None)
        if successor is None:
            parent.append(child)
        else:
            successor.addprevious(child)
    for name, value in attrs.items():
        child.set(qn(f"w:{name}"), str(value))
    return child


def _shade(parent: etree._Element, order: list[str], color: str) -> None:
    _child(parent, "shd", order, val="clear", color="auto", fill=color)


# ====================================================================== export

def export_docx(doc: DDoocsDocument) -> bytes:
    document = Document()
    document.core_properties.title = _clean(doc.metadata.title)[:255]
    document.core_properties.author = _clean(doc.metadata.author)[:255]
    _export_page(document, doc.pageSetup)
    _Exporter(document).blocks(document, doc.blocks)
    buffer = io.BytesIO()
    document.save(buffer)
    return buffer.getvalue()


def _export_page(document, page: PageSetup) -> None:
    section = document.sections[0]
    width, height = page.widthMm, page.heightMm
    landscape = page.orientation == "landscape"
    if landscape != (width > height):
        width, height = height, width
    section.orientation = WD_ORIENT.LANDSCAPE if landscape else WD_ORIENT.PORTRAIT
    section.page_width, section.page_height = Mm(width), Mm(height)
    section.top_margin = Mm(page.marginTopMm)
    section.bottom_margin = Mm(page.marginBottomMm)
    section.left_margin = Mm(page.marginLeftMm)
    section.right_margin = Mm(page.marginRightMm)
    section.header_distance = Mm(page.headerMm)
    section.footer_distance = Mm(page.footerMm)

    sect_pr = section._sectPr
    cols = sect_pr.find(qn("w:cols"))
    if cols is None:
        cols = _element("cols")
        grid = sect_pr.find(qn("w:docGrid"))
        if grid is None:
            sect_pr.append(cols)
        else:
            grid.addprevious(cols)
    cols.set(qn("w:num"), str(max(page.columns, 1)))
    cols.set(qn("w:space"), str(_twips_from_mm(page.columnGapMm)))

    if page.headerText:
        paragraph = section.header.paragraphs[0]
        paragraph.text = _clean(page.headerText)
        paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    if page.footerText or page.showPageNumbers:
        paragraph = section.footer.paragraphs[0]
        paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
        if page.footerText:
            paragraph.add_run(_clean(page.footerText))
        if page.showPageNumbers:
            if page.footerText:
                paragraph.add_run("  ")
            field = _element("fldSimple", instr="PAGE")
            run = _element("r")
            text = _element("t")
            text.text = "1"
            run.append(text)
            field.append(run)
            paragraph._p.append(field)


class _Exporter:
    def __init__(self, document) -> None:
        self.document = document
        section = document.sections[0]
        content = section.page_width - section.left_margin - section.right_margin
        self.content_mm = max(content / 36000, 10.0)
        columns = section._sectPr.find(qn("w:cols"))
        count = int(columns.get(qn("w:num"), "1"))
        if count > 1:
            gap = int(columns.get(qn("w:space"), "0")) * 25.4 / 1440
            self.content_mm = max((self.content_mm - gap * (count - 1)) / count, 10.0)

    def blocks(self, container, blocks: list[BlockNode], width_mm: float | None = None) -> None:
        width_mm = width_mm or self.content_mm
        counters: dict[int, int] = {}
        for block in blocks:
            if block.type != "list_item":
                counters.clear()
            if block.type == "table":
                self.table(container, block, width_mm)
            elif block.type == "image":
                self.image(container, block, width_mm)
            elif block.type == "page_break":
                container.add_paragraph().add_run().add_break(WD_BREAK.PAGE)
            elif block.type == "list_item":
                self.list_item(container, block, counters)
            else:
                self.text_block(container, block)

    # ---- paragraphs ----

    def paragraph_style(self, paragraph: Paragraph, style: ParagraphStyle) -> None:
        fmt = paragraph.paragraph_format
        fmt.line_spacing = max(style.lineHeight, 1.0) / 100.0
        fmt.space_before = Pt(max(style.spaceBeforePt, 0.0))
        fmt.space_after = Pt(max(style.spaceAfterPt, 0.0))
        fmt.left_indent = Pt(style.indentLeftPt)
        fmt.first_line_indent = Pt(style.indentFirstLinePt)
        p_pr = paragraph._p.get_or_add_pPr()
        _child(p_pr, "jc", _PPR_ORDER, val=_JC_OUT[style.align])
        if background := _hex(style.backgroundColor):
            _shade(p_pr, _PPR_ORDER, background)
        if border := _hex(style.borderLeftColor):
            borders = _child(p_pr, "pBdr", _PPR_ORDER)
            borders.append(_element("left", val="single", sz=24, space=8, color=border))

    def text_block(self, container, block: BlockNode) -> None:
        style = block.style.model_copy()
        inlines = block.inlines
        font = None
        if block.type == "heading":
            level = min(max(block.level or 1, 1), 6)
            paragraph = container.add_paragraph(style=f"Heading {level}")
        else:
            paragraph = container.add_paragraph()

        if block.type == "blockquote":
            style.borderLeftColor = style.borderLeftColor or "#cbd5e1"
        elif block.type == "callout":
            style.backgroundColor = style.backgroundColor or _CODE_BG
            style.borderLeftColor = style.borderLeftColor or "#3b82f6"
        elif block.type == "code_block":
            style.backgroundColor = style.backgroundColor or _CODE_BG
            font = _MONO_FONT
        elif block.type == "math_block":
            font = _MATH_FONT
            inlines = [InlineNode(text=block.latex or "")]

        self.paragraph_style(paragraph, style)
        if block.type == "horizontal_rule":
            borders = _child(paragraph._p.get_or_add_pPr(), "pBdr", _PPR_ORDER)
            borders.append(_element("bottom", val="single", sz=6, space=1, color="94A3B8"))
            return
        if block.type == "callout" and block.calloutIcon:
            base = inlines[0].style if inlines else TextStyle()
            self.run(paragraph, f"{block.calloutIcon} ", base.model_copy(update={"link": None}))
        self.inlines(paragraph, inlines, font)

    def list_item(self, container, block: BlockNode, counters: dict[int, int]) -> None:
        level = max(block.listLevel or 0, 0)
        for deeper in [key for key in counters if key > level]:
            del counters[deeper]
        if block.listType == "ordered":
            counters[level] = counters.get(level, 0) + 1
            prefix = f"{counters[level]}. "
        else:
            counters.pop(level, None)
            if block.listType == "task":
                prefix = "☑ " if block.checked else "☐ "
            else:
                prefix = "• "
        style = block.style.model_copy()
        style.indentLeftPt += 18.0 * level
        paragraph = container.add_paragraph()
        self.paragraph_style(paragraph, style)
        base = block.inlines[0].style if block.inlines else TextStyle()
        self.run(paragraph, prefix, base.model_copy(update={
            "link": None, "superscript": False, "subscript": False,
            "underline": False, "strikethrough": False, "highlight": None}))
        self.inlines(paragraph, block.inlines)

    # ---- runs ----

    def inlines(self, paragraph: Paragraph, inlines: list[InlineNode], font: str | None = None) -> None:
        for inline in inlines:
            if inline.style.changeType == "delete":
                continue
            text = inline.text
            if inline.type == "math_inline":
                text = text or inline.latex or ""
            if text:
                self.run(paragraph, text, inline.style, font)

    def run(self, paragraph: Paragraph, text: str, style: TextStyle, font_name: str | None = None) -> None:
        run = paragraph.add_run(_clean(text))
        font = run.font
        name = _clean(font_name or style.fontFamily).strip() or TextStyle().fontFamily
        if name == "monospace":
            name = _MONO_FONT
        font.name = name
        r_pr = run._r.get_or_add_rPr()
        fonts = r_pr.find(qn("w:rFonts"))
        for attr in ("ascii", "hAnsi", "eastAsia", "cs"):
            fonts.set(qn(f"w:{attr}"), name)
        size = min(max(style.fontSizePt, 1.0), 1638.0)
        font.size = Pt(size)
        font.bold = style.bold
        font.italic = style.italic
        font.underline = style.underline
        font.strike = style.strikethrough
        if style.superscript:
            font.superscript = True
        elif style.subscript:
            font.subscript = True
        if color := _hex(style.color):
            font.color.rgb = RGBColor.from_string(color)
        if highlight := _hex(style.highlight):
            _shade(r_pr, _RPR_ORDER, highlight)
        if style.letterSpacingPct:
            spacing = int(round(size * style.letterSpacingPct / 100.0 * 20))
            _child(r_pr, "spacing", _RPR_ORDER, val=spacing)
        if style.charScalePct != 100:
            scale = int(round(min(max(style.charScalePct, 50), 200)))
            _child(r_pr, "w", _RPR_ORDER, val=scale)

        url = (style.link or "").strip()
        if re.match(r"(?i)(https?|mailto|tel):", url):
            r_id = paragraph.part.relate_to(_clean(url), RT.HYPERLINK, is_external=True)
            link = OxmlElement("w:hyperlink")
            link.set(qn("r:id"), r_id)
            run._r.addprevious(link)
            link.append(run._r)

    # ---- images ----

    def image(self, container, block: BlockNode, width_mm: float) -> None:
        paragraph = container.add_paragraph()
        self.paragraph_style(paragraph, block.style.model_copy(update={
            "align": block.align or "left", "lineHeight": 100.0, "indentFirstLinePt": 0.0}))
        if not self.picture(paragraph, block, width_mm):
            # Remote or unsupported sources are never fetched; keep a readable placeholder.
            self.run(paragraph, f"[이미지: {block.alt or block.caption or ''}]", TextStyle())
        if block.caption:
            caption = container.add_paragraph()
            self.paragraph_style(caption, ParagraphStyle(align=block.align or "left", lineHeight=130.0))
            self.run(caption, block.caption, TextStyle(fontSizePt=9.0, color="#4b5563"))

    def picture(self, paragraph: Paragraph, block: BlockNode, width_mm: float) -> bool:
        match = _DATA_URI.match(block.src or "")
        if not match:
            return False
        meta, payload = match.groups()
        try:
            if meta.lower().endswith(";base64"):
                data = base64.b64decode(payload)
            else:
                data = unquote_to_bytes(payload)
        except (binascii.Error, ValueError):
            return False

        width = Mm(block.widthMm) if block.widthMm and block.widthMm > 0 else None
        height = Mm(block.heightMm) if block.heightMm and block.heightMm > 0 else None
        run = paragraph.add_run()
        try:
            try:
                shape = run.add_picture(io.BytesIO(data), width=width, height=height)
            except Exception:  # formats python-docx cannot embed, such as WebP
                from PIL import Image

                converted = io.BytesIO()
                with Image.open(io.BytesIO(data)) as picture:
                    picture.convert("RGBA").save(converted, format="PNG")
                converted.seek(0)
                shape = run.add_picture(converted, width=width, height=height)
        except Exception:  # damaged image data must not abort the whole export
            run._r.getparent().remove(run._r)
            return False
        if width is None and height is None and shape.width > Mm(width_mm):
            ratio = Mm(width_mm) / shape.width
            shape.width, shape.height = Mm(width_mm), int(shape.height * ratio)
        if block.alt:
            shape._inline.docPr.set("descr", _clean(block.alt))
        return True

    # ---- tables ----

    def table(self, container, block: BlockNode, width_mm: float) -> None:
        rows = block.rows or []
        placed: list[tuple[int, int, int, int, TableCellNode]] = []
        occupied: set[tuple[int, int]] = set()
        n_cols = 0
        for r, row in enumerate(rows):
            c = 0
            for cell in row.cells:
                while (r, c) in occupied:
                    c += 1
                col_span = max(cell.colSpan, 1)
                # A span must not run into an area already claimed by an earlier row span.
                for offset in range(1, col_span):
                    if (r, c + offset) in occupied:
                        col_span = offset
                        break
                row_span = min(max(cell.rowSpan, 1), len(rows) - r)
                occupied.update((r + i, c + j) for i in range(row_span) for j in range(col_span))
                placed.append((r, c, row_span, col_span, cell))
                c += col_span
                n_cols = max(n_cols, c)
        if not rows or not n_cols:
            return

        widths = list(block.colWidthsMm or [])[:n_cols]
        widths += [0.0] * (n_cols - len(widths))
        for _, c, _, col_span, cell in placed:
            if col_span == 1 and widths[c] <= 0 and cell.widthMm:
                widths[c] = cell.widthMm
        missing = sum(1 for w in widths if w <= 0)
        if missing:
            rest = width_mm - sum(w for w in widths if w > 0)
            share = rest / missing if rest > missing * 5 else width_mm / n_cols
            widths = [w if w > 0 else share for w in widths]

        if container is self.document:
            table = self.document.add_table(len(rows), n_cols)
        else:
            # _Cell.add_table needs a known cell width and appends an extra paragraph.
            table = BlockItemContainer.add_table(container, len(rows), n_cols, Mm(width_mm))
        table.style = self.document.styles["Table Grid"]
        table.autofit = False
        if block.align in ("center", "right"):
            table.alignment = (WD_TABLE_ALIGNMENT.CENTER if block.align == "center"
                               else WD_TABLE_ALIGNMENT.RIGHT)

        for r, c, row_span, col_span, _ in placed:
            if row_span > 1 or col_span > 1:
                table.cell(r, c).merge(table.cell(r + row_span - 1, c + col_span - 1))

        for grid_col, width in zip(table._tbl.tblGrid.findall(qn("w:gridCol")), widths):
            grid_col.set(qn("w:w"), str(_twips_from_mm(width)))

        for r, row in enumerate(rows):
            tr_pr = table.rows[r]._tr.get_or_add_trPr()
            if row.heightMm:
                tr_pr.append(_element("trHeight", val=_twips_from_mm(row.heightMm)))
            if row.isHeader:
                tr_pr.append(_element("tblHeader"))

        for r, c, row_span, col_span, cell in placed:
            span_mm = sum(widths[c:c + col_span])
            # Vertically merged continuation cells carry their own borders and shading.
            for i in range(row_span):
                self.cell_format(self.tc_at(table, r + i, c), cell, span_mm)
            target = table.cell(r, c)
            inner_mm = max(span_mm - 2 * cell.paddingPt * 25.4 / 72, 5.0)
            for paragraph in target._tc.findall(qn("w:p")):
                target._tc.remove(paragraph)
            self.blocks(target, cell.blocks, inner_mm)
            if len(target._tc) == 0 or target._tc[-1].tag != qn("w:p"):
                target.add_paragraph()  # OOXML requires a cell to end with a paragraph

    @staticmethod
    def tc_at(table, row: int, col: int) -> etree._Element:
        offset = 0
        for tc in table._tbl.findall(qn("w:tr"))[row].findall(qn("w:tc")):
            if offset == col:
                return tc
            offset += tc.grid_span
        raise ValueError(f"no table cell at ({row}, {col})")

    @staticmethod
    def cell_format(tc: etree._Element, cell: TableCellNode, width_mm: float) -> None:
        tc_pr = tc.get_or_add_tcPr()
        _child(tc_pr, "tcW", _TCPR_ORDER, w=_twips_from_mm(width_mm), type="dxa")
        borders = _child(tc_pr, "tcBorders", _TCPR_ORDER)
        for tag in list(borders):
            borders.remove(tag)
        for side, tag in (("Top", "top"), ("Left", "left"), ("Bottom", "bottom"), ("Right", "right")):
            # A missing spec means the default line, matching the other exporters.
            spec = getattr(cell, "border" + side) or BorderSpec()
            size = min(max(int(round(spec.widthPt * 8)), 2), 96)
            borders.append(_element(tag, val=_BORDER_OUT[spec.style], sz=size, space=0,
                                    color=_hex(spec.color) or "auto"))
        if background := _hex(cell.backgroundColor):
            _shade(tc_pr, _TCPR_ORDER, background)
        margins = _child(tc_pr, "tcMar", _TCPR_ORDER)
        for tag in list(margins):
            margins.remove(tag)
        padding = _twips_from_pt(max(cell.paddingPt, 0.0))
        for tag in ("top", "left", "bottom", "right"):
            margins.append(_element(tag, w=padding, type="dxa"))
        vertical = "center" if cell.verticalAlign == "middle" else cell.verticalAlign
        _child(tc_pr, "vAlign", _TCPR_ORDER, val=vertical)


# ====================================================================== import

def _val(element: etree._Element | None, path: str, attr: str = "val") -> str | None:
    if element is None:
        return None
    found = element.find("/".join(qn(part) for part in path.split("/")))
    return None if found is None else found.get(qn(f"w:{attr}"))


def _number(value: str | None) -> float | None:
    if value is None:
        return None
    try:
        return float(value.rstrip("%"))
    except ValueError:
        return None


def _mm_from_twips(value: str | None) -> float | None:
    number = _number(value)
    return None if number is None else round(number * 25.4 / 1440, 2)


def _color_in(value: str | None) -> str | None:
    if value and re.fullmatch(r"[0-9A-Fa-f]{6}", value):
        return "#" + value.lower()
    return None


Props = dict[str, dict[str, str]]


def _merge(props: Props, element: etree._Element | None) -> None:
    """Layers a pPr/rPr element over inherited properties, keyed by local tag name."""
    if element is None:
        return
    for child in element:
        if not isinstance(child.tag, str):
            continue
        name = etree.QName(child).localname
        attrs = {etree.QName(key).localname: value for key, value in child.attrib.items()}
        if name in ("rFonts", "spacing", "ind"):
            props[name] = {**props.get(name, {}), **attrs}
        else:
            props[name] = attrs
        if name == "pBdr":
            left = child.find(qn("w:left"))
            if left is None:
                left = child.find(qn("w:start"))
            if left is not None:
                props["borderLeft"] = {etree.QName(k).localname: v for k, v in left.attrib.items()}


def _toggle(props: Props, name: str) -> bool:
    if name not in props:
        return False
    return props[name].get("val", "true") not in ("0", "false", "off", "none")


def _items(element: etree._Element, *tags: str):
    """Yields children with the given tags in order, looking through content-control wrappers."""
    wanted = {qn(tag) for tag in tags}
    for child in element:
        if child.tag in wanted:
            yield child
        elif child.tag in (qn("w:sdt"), qn("w:sdtContent"), qn("w:customXml"), qn("w:ins")):
            yield from _items(child, *tags)


class _Importer:
    def __init__(self, document) -> None:
        self.part = document.part
        try:
            root = document.styles.element
        except (KeyError, AttributeError):
            root = OxmlElement("w:styles")
        self.styles: dict[str, etree._Element] = {}
        self.default_style: str | None = None
        for style in root.findall(qn("w:style")):
            style_id = style.get(qn("w:styleId"))
            self.styles[style_id] = style
            if style.get(qn("w:type")) == "paragraph" and style.get(qn("w:default")) in ("1", "true"):
                self.default_style = style_id
        self.default_ppr = root.find(f"{qn('w:docDefaults')}/{qn('w:pPrDefault')}/{qn('w:pPr')}")
        self.default_rpr = root.find(f"{qn('w:docDefaults')}/{qn('w:rPrDefault')}/{qn('w:rPr')}")

    def style_chain(self, style_id: str | None) -> list[etree._Element]:
        """Style elements from the root ancestor to the given style."""
        chain: list[etree._Element] = []
        seen: set[str] = set()
        while style_id in self.styles and style_id not in seen:
            seen.add(style_id)
            chain.append(self.styles[style_id])
            style_id = _val(chain[-1], "w:basedOn")
        return chain[::-1]

    # ---- blocks ----

    def blocks(self, parent: etree._Element) -> list[BlockNode]:
        blocks: list[BlockNode] = []
        for child in _items(parent, "w:p", "w:tbl"):
            if child.tag == qn("w:p"):
                blocks.extend(self.paragraph(child))
            else:
                blocks.append(self.table(child))
        return blocks

    def paragraph(self, p: etree._Element) -> list[BlockNode]:
        direct = p.find(qn("w:pPr"))
        style_id = _val(direct, "w:pStyle") or self.default_style
        chain = self.style_chain(style_id)
        p_props: Props = {}
        r_base: Props = {}
        _merge(p_props, self.default_ppr)
        _merge(r_base, self.default_rpr)
        for style in chain:
            _merge(p_props, style.find(qn("w:pPr")))
            _merge(r_base, style.find(qn("w:rPr")))
        _merge(p_props, direct)

        name = _val(chain[-1], "w:name") if chain else None
        heading = re.fullmatch(r"(?i)heading ?([1-6])", name or style_id or "")

        segments: list[InlineNode | BlockNode] = []
        self.walk(p, r_base, None, segments)

        first_size = next((s.style.fontSizePt for s in segments if isinstance(s, InlineNode)), None)
        style = self.paragraph_style(p_props, first_size or self.text_style(r_base).fontSizePt)

        def text_block(inlines: list[InlineNode]) -> BlockNode:
            return BlockNode(type="heading" if heading else "paragraph",
                             level=int(heading.group(1)) if heading else None,
                             style=style.model_copy(), inlines=inlines)

        blocks: list[BlockNode] = []
        if _toggle(p_props, "pageBreakBefore"):
            blocks.append(BlockNode(type="page_break"))
        pending: list[InlineNode] = []
        special = False
        for segment in segments:
            if isinstance(segment, InlineNode):
                last = pending[-1] if pending else None
                if last is not None and last.style == segment.style:
                    last.text += segment.text
                else:
                    pending.append(segment)
                continue
            special = True
            if pending:
                blocks.append(text_block(pending))
                pending = []
            if segment.type == "image":
                segment.style = style.model_copy()
                segment.align = style.align if style.align in ("center", "right") else "left"
            blocks.append(segment)
        if pending or not special:
            blocks.append(text_block(pending))
        return blocks

    @staticmethod
    def paragraph_style(props: Props, font_pt: float) -> ParagraphStyle:
        style = ParagraphStyle(lineHeight=100.0)
        style.align = _JC_IN.get(props.get("jc", {}).get("val", ""), "left")
        spacing = props.get("spacing", {})
        if (line := _number(spacing.get("line"))) is not None and line > 0:
            if spacing.get("lineRule", "auto") == "auto":
                style.lineHeight = round(line / 240 * 100, 2)
            else:
                style.lineHeight = round(line / 20 / font_pt * 100, 2)
        style.spaceBeforePt = (_number(spacing.get("before")) or 0.0) / 20
        style.spaceAfterPt = (_number(spacing.get("after")) or 0.0) / 20
        indent = props.get("ind", {})
        style.indentLeftPt = (_number(indent.get("left", indent.get("start"))) or 0.0) / 20
        if (hanging := _number(indent.get("hanging"))) is not None:
            style.indentFirstLinePt = -hanging / 20
        else:
            style.indentFirstLinePt = (_number(indent.get("firstLine")) or 0.0) / 20
        style.backgroundColor = _color_in(props.get("shd", {}).get("fill"))
        border = props.get("borderLeft", {})
        if border.get("val") not in (None, "nil", "none"):
            style.borderLeftColor = _color_in(border.get("color")) or "#000000"
        return style

    # ---- runs ----

    def walk(self, element: etree._Element, base: Props, link: str | None,
             out: list[InlineNode | BlockNode]) -> None:
        for child in element:
            if child.tag == qn("w:r"):
                self.run(child, base, link, out)
            elif child.tag == qn("w:hyperlink"):
                target = link
                r_id = child.get(qn("r:id"))
                if r_id and r_id in self.part.rels:
                    target = self.part.rels[r_id].target_ref
                elif anchor := child.get(qn("w:anchor")):
                    target = f"#{anchor}"
                self.walk(child, base, target, out)
            elif child.tag in (qn("w:ins"), qn("w:moveTo"), qn("w:smartTag"), qn("w:fldSimple"),
                               qn("w:sdt"), qn("w:sdtContent"), qn("w:customXml")):
                self.walk(child, base, link, out)

    def text_style(self, props: Props, link: str | None = None) -> TextStyle:
        style = TextStyle(link=link)
        fonts = props.get("rFonts", {})
        for attr in ("eastAsia", "ascii", "hAnsi", "cs"):
            if fonts.get(attr):
                style.fontFamily = fonts[attr]
                break
        if size := _number(props.get("sz", {}).get("val")):
            style.fontSizePt = size / 2
        style.bold = _toggle(props, "b")
        style.italic = _toggle(props, "i")
        style.underline = _toggle(props, "u")
        style.strikethrough = _toggle(props, "strike") or _toggle(props, "dstrike")
        vertical = props.get("vertAlign", {}).get("val")
        style.superscript = vertical == "superscript"
        style.subscript = vertical == "subscript"
        style.color = _color_in(props.get("color", {}).get("val")) or style.color
        style.highlight = (_color_in(props.get("shd", {}).get("fill"))
                           or _HIGHLIGHTS.get(props.get("highlight", {}).get("val", "")))
        if (spacing := _number(props.get("spacing", {}).get("val"))) is not None:
            style.letterSpacingPct = round(spacing / 20 / style.fontSizePt * 100, 2)
        if scale := _number(props.get("w", {}).get("val")):
            style.charScalePct = scale
        return style

    def run(self, r: etree._Element, base: Props, link: str | None,
            out: list[InlineNode | BlockNode]) -> None:
        r_pr = r.find(qn("w:rPr"))
        props = dict(base)
        for style in self.style_chain(_val(r_pr, "w:rStyle")):
            _merge(props, style.find(qn("w:rPr")))
        _merge(props, r_pr)
        text_style = self.text_style(props, link)

        def add(text: str) -> None:
            if text:
                out.append(InlineNode(text=text, style=text_style.model_copy()))

        for child in r:
            if child.tag == qn("w:t"):
                add(child.text or "")
            elif child.tag == qn("w:tab"):
                add("\t")
            elif child.tag == qn("w:br"):
                if child.get(qn("w:type")) == "page":
                    out.append(BlockNode(type="page_break"))
                else:
                    add("\n")
            elif child.tag == qn("w:cr"):
                add("\n")
            elif child.tag == qn("w:noBreakHyphen"):
                add("\u2011")
            elif isinstance(child.tag, str) and etree.QName(child).localname in (
                    "drawing", "pict", "object", "AlternateContent"):
                out.extend(self.images(child))

    def images(self, element: etree._Element) -> list[BlockNode]:
        found = [(blip, blip.get(qn("r:embed"))) for blip in element.iter(qn("a:blip"))]
        if not found:  # legacy VML; also avoids reading an AlternateContent fallback twice
            found = [(node, node.get(qn("r:id"))) for node in element.iter(_VML_IMAGEDATA)]
        blocks: list[BlockNode] = []
        for node, r_id in found:
            part = self.part.related_parts.get(r_id) if r_id else None
            if part is None:
                continue
            encoded = base64.b64encode(part.blob).decode("ascii")
            block = BlockNode(type="image", src=f"data:{part.content_type};base64,{encoded}")
            frame = next((a for a in node.iterancestors(qn("wp:inline"), qn("wp:anchor"))), None)
            if frame is not None:
                extent = frame.find(qn("wp:extent"))
                if extent is not None:
                    block.widthMm = round(int(extent.get("cx", "0")) / 36000, 2) or None
                    block.heightMm = round(int(extent.get("cy", "0")) / 36000, 2) or None
                doc_pr = frame.find(qn("wp:docPr"))
                if doc_pr is not None:
                    block.alt = doc_pr.get("descr") or None
            blocks.append(block)
        return blocks

    # ---- tables ----

    def table(self, tbl: etree._Element) -> BlockNode:
        grid = tbl.find(qn("w:tblGrid"))
        widths = [] if grid is None else [
            _mm_from_twips(col.get(qn("w:w"))) or 0.0 for col in grid.findall(qn("w:gridCol"))]
        rows: list[TableRowNode] = []
        merging: dict[int, TableCellNode] = {}  # grid column -> cell with an open vertical merge
        for tr in _items(tbl, "w:tr"):
            tr_pr = tr.find(qn("w:trPr"))
            header = tr_pr.find(qn("w:tblHeader")) if tr_pr is not None else None
            row = TableRowNode(
                heightMm=_mm_from_twips(_val(tr_pr, "w:trHeight")),
                isHeader=header is not None and header.get(qn("w:val")) not in ("0", "false", "off"))
            col = int(_number(_val(tr_pr, "w:gridBefore")) or 0)
            for tc in _items(tr, "w:tc"):
                tc_pr = tc.find(qn("w:tcPr"))
                span = max(int(_number(_val(tc_pr, "w:gridSpan")) or 1), 1)
                merge = tc_pr.find(qn("w:vMerge")) if tc_pr is not None else None
                if merge is not None and merge.get(qn("w:val")) != "restart" and col in merging:
                    merging[col].rowSpan += 1
                    col += span
                    continue
                cell = self.cell(tc, tc_pr)
                cell.colSpan = span
                width = sum(widths[col:col + span])
                cell.widthMm = round(width, 2) if width else None
                if merge is not None:
                    merging[col] = cell
                else:
                    merging.pop(col, None)
                row.cells.append(cell)
                col += span
            rows.append(row)
        alignment = _JC_IN.get(_val(tbl.find(qn("w:tblPr")), "w:jc") or "")
        return BlockNode(type="table", rows=rows,
                         colWidthsMm=widths if widths and all(widths) else None,
                         align=alignment if alignment in ("center", "right") else None)

    def cell(self, tc: etree._Element, tc_pr: etree._Element | None) -> TableCellNode:
        cell = TableCellNode(verticalAlign="top")
        cell.backgroundColor = _color_in(_val(tc_pr, "w:shd", "fill"))
        vertical = _val(tc_pr, "w:vAlign")
        if vertical in ("center", "both"):
            cell.verticalAlign = "middle"
        elif vertical == "bottom":
            cell.verticalAlign = "bottom"
        padding = _number(_val(tc_pr, "w:tcMar/w:top", "w"))
        if padding is not None:
            cell.paddingPt = padding / 20
        borders = tc_pr.find(qn("w:tcBorders")) if tc_pr is not None else None
        if borders is not None:
            for side, tags in (("Top", ("top",)), ("Bottom", ("bottom",)),
                               ("Left", ("left", "start")), ("Right", ("right", "end"))):
                edge = next((e for tag in tags if (e := borders.find(qn(f"w:{tag}"))) is not None), None)
                if edge is None:
                    continue
                spec = BorderSpec(style=_BORDER_IN.get(edge.get(qn("w:val"), ""), "solid"))
                if (size := _number(edge.get(qn("w:sz")))) is not None:
                    spec.widthPt = size / 8
                spec.color = _color_in(edge.get(qn("w:color"))) or spec.color
                setattr(cell, "border" + side, spec)
        blocks = self.blocks(tc)
        # The empty paragraph OOXML requires after a nested table is not document content.
        if (len(blocks) > 1 and blocks[-2].type == "table" and blocks[-1].type == "paragraph"
                and not blocks[-1].inlines):
            blocks.pop()
        cell.blocks = blocks or [BlockNode()]
        return cell


def _import_page(document) -> PageSetup:
    page = PageSetup()
    if not document.sections:
        return page
    section = document.sections[0]

    def mm(length, default: float) -> float:
        return default if length is None else round(length / 36000, 1)

    page.widthMm = mm(section.page_width, page.widthMm)
    page.heightMm = mm(section.page_height, page.heightMm)
    landscape = section.orientation == WD_ORIENT.LANDSCAPE or page.widthMm > page.heightMm
    page.orientation = "landscape" if landscape else "portrait"
    short, long = sorted((page.widthMm, page.heightMm))
    page.paperSize = next((name for name, (w, h) in _PAPER_SIZES.items()
                           if abs(short - w) < 1 and abs(long - h) < 1), "custom")
    page.marginTopMm = mm(section.top_margin, page.marginTopMm)
    page.marginBottomMm = mm(section.bottom_margin, page.marginBottomMm)
    page.marginLeftMm = mm(section.left_margin, page.marginLeftMm)
    page.marginRightMm = mm(section.right_margin, page.marginRightMm)
    page.headerMm = mm(section.header_distance, page.headerMm)
    page.footerMm = mm(section.footer_distance, page.footerMm)

    cols = section._sectPr.find(qn("w:cols"))
    if cols is not None:
        page.columns = max(int(_number(cols.get(qn("w:num"))) or 1), 1)
        gap = _mm_from_twips(cols.get(qn("w:space")))
        if gap is not None:
            page.columnGapMm = round(gap, 1)

    if not section.header.is_linked_to_previous:
        page.headerText, _ = _header_footer_text(section.header._element)
    if not section.footer.is_linked_to_previous:
        page.footerText, page.showPageNumbers = _header_footer_text(section.footer._element)
    return page


def _header_footer_text(root: etree._Element) -> tuple[str, bool]:
    """Static text of a header/footer and whether it holds a PAGE field (field results excluded)."""
    lines: list[str] = []
    has_page = False
    for paragraph in root.iter(qn("w:p")):
        parts: list[str] = []
        depth = 0  # inside a complex field (begin ... end)
        for node in paragraph.iter(qn("w:t"), qn("w:tab"), qn("w:fldChar"), qn("w:instrText"),
                                   qn("w:fldSimple")):
            if node.tag == qn("w:fldSimple"):
                has_page |= node.get(qn("w:instr"), "").split()[:1] == ["PAGE"]
            elif node.tag == qn("w:instrText"):
                has_page |= (node.text or "").split()[:1] == ["PAGE"]
            elif node.tag == qn("w:fldChar"):
                kind = node.get(qn("w:fldCharType"))
                depth += 1 if kind == "begin" else -1 if kind == "end" else 0
            elif depth == 0 and next(node.iterancestors(qn("w:fldSimple")), None) is None:
                if node.tag == qn("w:t"):
                    parts.append(node.text or "")
                elif node.getparent().tag == qn("w:r"):  # w:tab also names tab stops in pPr
                    parts.append("\t")
        if line := "".join(parts).strip():
            lines.append(line)
    return "\n".join(lines), has_page


def import_docx(data: bytes, title: str = DEFAULT_TITLE) -> DDoocsDocument:
    document = Document(io.BytesIO(data))
    metadata = Metadata(title=title, author=document.core_properties.author or "",
                        sourceFormat="docx")
    blocks = _Importer(document).blocks(document.element.body)
    return DDoocsDocument(metadata=metadata, pageSetup=_import_page(document), blocks=blocks)
