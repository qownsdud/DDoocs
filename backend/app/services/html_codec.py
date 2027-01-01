"""HTML export/import for the DDoocs AST.

Exported files carry the exact AST in data-ddoocs-* attributes (authoritative on re-import),
next to plain HTML/CSS for rendering. Foreign HTML is interpreted from tags and inline CSS.
"""
from __future__ import annotations

import codecs
import json
import re
from html import escape
from typing import Any

from bs4 import BeautifulSoup
from bs4.element import NavigableString, PreformattedString, Tag

from app.schema import (
    BlockNode, BorderSpec, CommentNode, DDoocsDocument, InlineNode, Metadata,
    PageSetup, ParagraphStyle, TableCellNode, TableRowNode, TextStyle,
)

DEFAULT_TITLE = "제목 없는 문서"
_FALLBACK_FONTS = "'Noto Sans CJK KR', 'Noto Sans KR', 'NanumGothic', sans-serif"
_CONTROL_CHARS = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")
_CJK = re.compile(r"[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7a3\uf900-\ufaff\uff00-\uff60]")
_UNITS = re.compile(r"\s+|[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7a3\uf900-\ufaff\uff00-\uff60]|"
                    r"[^\s\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7a3\uf900-\ufaff\uff00-\uff60]+")


# ====================================================================== export

def _esc(value: str) -> str:
    return escape(_CONTROL_CHARS.sub("", value), quote=True)


def _num(value: float) -> str:
    return f"{value:.4f}".rstrip("0").rstrip(".") or "0"


def _css_value(value: str) -> str:
    """Strips characters that could end a CSS declaration or rule."""
    return re.sub(r"[;{}<>\"'\\\n\r]", "", value)


def _css_string(value: str) -> str:
    out = []
    for ch in _CONTROL_CHARS.sub("", value):
        if ch in "\"\\<>&" or ch in "\n\r":
            out.append(f"\\{ord(ch):x} ")
        else:
            out.append(ch)
    return '"' + "".join(out) + '"'


def _json_attr(name: str, value: Any) -> str:
    text = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    return f' {name}="{escape(text, quote=True)}"'


def _safe_url(url: str, *, image: bool = False, for_print: bool = False) -> str | None:
    compact = re.sub(r"[\x00-\x20]", "", url).lower()
    scheme = re.match(r"([a-z][a-z0-9+.\-]*):", compact)
    if scheme:
        name = scheme.group(1)
        if name in ("http", "https"):
            # Headless Chrome would fetch remote images while printing (SSRF).
            return None if image and for_print else url
        if image:
            return url if compact.startswith("data:image/") else None
        return url if name in ("mailto", "tel") else None
    # Relative image paths would read local files while Chrome prints a temp file.
    return None if image and for_print else url


def _font_family(name: str) -> str:
    cleaned = _css_value(name).strip()
    return f"'{cleaned}', {_FALLBACK_FONTS}" if cleaned else _FALLBACK_FONTS


def _text_css(style: TextStyle) -> str:
    css = [f"font-family:{_font_family(style.fontFamily)}", f"font-size:{_num(style.fontSizePt)}pt",
           f"font-weight:{'700' if style.bold else '400'}",
           f"font-style:{'italic' if style.italic else 'normal'}"]
    decorations = [name for flag, name in ((style.underline, "underline"),
                                           (style.strikethrough, "line-through")) if flag]
    if decorations:
        css.append("text-decoration:" + " ".join(decorations))
    if style.color:
        css.append(f"color:{_css_value(style.color)}")
    if style.highlight:
        css.append(f"background-color:{_css_value(style.highlight)}")
    if style.letterSpacingPct:
        css.append(f"letter-spacing:{_num(style.letterSpacingPct / 100)}em")
    return ";".join(css)


def _estimate_em(unit: str) -> float:
    """Approximate advance width of a text unit in em, used to compensate scaleX."""
    total = 0.0
    for ch in unit:
        if _CJK.match(ch):
            total += 0.92
        elif ch in "il.,:;'|!jI":
            total += 0.27
        elif ch in "mwMW@%":
            total += 0.85
        elif ch.isupper():
            total += 0.68
        else:
            total += 0.55
    return total


def _text_html(text: str, scale_pct: float, *, keep_newlines: bool) -> str:
    def plain(part: str) -> str:
        escaped = _esc(part)
        return escaped if keep_newlines else escaped.replace("\n", "<br>")

    if abs(scale_pct - 100.0) < 0.01 or scale_pct <= 0:
        return plain(text)

    # transform does not affect layout, so each unit gets a margin equal to its width change.
    scale = scale_pct / 100.0
    out = []
    for unit in _UNITS.findall(text):
        if unit.isspace():
            out.append(plain(unit))
            continue
        margin = (scale - 1.0) * _estimate_em(unit)
        out.append(f'<span class="ddoocs-scale" style="transform:scaleX({_num(scale)});'
                   f'margin-right:{_num(margin)}em">{_esc(unit)}</span>')
    return "".join(out)


def _inline_html(inline: InlineNode, *, keep_newlines: bool = False) -> str:
    style = inline.style
    data = inline.to_json_dict()
    if inline.type == "text":
        data.pop("text", None)
    attrs = _json_attr("data-ddoocs-inline", data)
    classes = []
    shown = inline.text
    if inline.type == "math_inline":
        classes.append("ddoocs-math-inline")
        attrs += f' data-latex="{_esc(inline.latex or "")}"'
        shown = inline.text or inline.latex or ""
    elif inline.type == "smart_chip":
        classes.append("ddoocs-chip")
        attrs += f' data-chip-type="{_esc(inline.chipType or "")}"'
    if style.letterSpacingPct:
        attrs += f' data-letter-spacing-pct="{_num(style.letterSpacingPct)}"'
    if style.charScalePct != 100:
        attrs += f' data-char-scale-pct="{_num(style.charScalePct)}"'
    if style.commentId:
        classes.append("ddoocs-comment")
        attrs += f' data-comment-id="{_esc(style.commentId)}"'
    if style.changeType:
        attrs += f' data-ddoocs-change-type="{style.changeType}"'
    if classes:
        attrs += f' class="{" ".join(classes)}"'

    content = _text_html(shown, style.charScalePct, keep_newlines=keep_newlines)
    if style.superscript:
        content = f"<sup>{content}</sup>"
    elif style.subscript:
        content = f"<sub>{content}</sub>"
    html = f'<span{attrs} style="{_esc(_text_css(style))}">{content}</span>'

    if style.changeType:
        tag = "ins" if style.changeType == "insert" else "del"
        meta = ""
        if style.changeId:
            meta += f' data-change-id="{_esc(style.changeId)}"'
        if style.changeAuthor:
            meta += f' data-change-author="{_esc(style.changeAuthor)}"'
        html = f"<{tag}{meta}>{html}</{tag}>"
    href = _safe_url(style.link) if style.link else None
    if href:
        html = f'<a href="{_esc(href)}">{html}</a>'
    return html


def _inlines_html(block: BlockNode, *, keep_newlines: bool = False) -> str:
    html = "".join(_inline_html(i, keep_newlines=keep_newlines) for i in block.inlines)
    if not any(i.text or i.latex for i in block.inlines):
        html += '<br class="ddoocs-filler">'  # keeps the height of an empty paragraph
    return html


def _paragraph_css(style: ParagraphStyle) -> list[str]:
    css = [f"line-height:{_num(style.lineHeight / 100)}"]
    if style.align == "distribute":
        css += ["text-align:justify", "text-align-last:justify", "text-justify:inter-character"]
    else:
        css.append(f"text-align:{style.align}")
    css += [f"margin-top:{_num(style.spaceBeforePt)}pt", f"margin-bottom:{_num(style.spaceAfterPt)}pt",
            f"margin-left:{_num(style.indentLeftPt)}pt", f"text-indent:{_num(style.indentFirstLinePt)}pt"]
    if style.backgroundColor:
        css.append(f"background-color:{_css_value(style.backgroundColor)}")
    if style.borderLeftColor:
        css += [f"border-left:3pt solid {_css_value(style.borderLeftColor)}", "padding-left:8pt"]
    if style.borderBottomColor:
        width = style.borderBottomWidthPt if style.borderBottomWidthPt and style.borderBottomWidthPt > 0 else 1.0
        css += [f"border-bottom:{_num(width)}pt solid {_css_value(style.borderBottomColor)}", "padding-bottom:2pt"]
    return css


def _block_attrs(block: BlockNode, classes: str = "") -> str:
    data = block.model_dump(mode="json", exclude_none=True, exclude={"inlines", "rows", "src"})
    css = _paragraph_css(block.style)
    if block.inlines:
        # Sizes the line box strut to the text it holds.
        css.append(f"font-size:{_num(max(i.style.fontSizePt for i in block.inlines))}pt")
    attrs = _json_attr("data-ddoocs-block", data)
    attrs += (f' data-ddoocs-align="{block.style.align}"'
              f' data-ddoocs-line-height="{_num(block.style.lineHeight)}"')
    if classes:
        attrs += f' class="{classes}"'
    return f'{attrs} style="{_esc(";".join(css))}"'


def _border_css(border: BorderSpec) -> str:
    if border.style == "none":
        return "none"
    width = max(border.widthPt, 2.25) if border.style == "double" else border.widthPt
    return f"{_num(width)}pt {border.style} {_css_value(border.color)}"


def _table_html(block: BlockNode, for_print: bool) -> str:
    css = []
    cols = ""
    widths = block.colWidthsMm or []
    if widths and all(w > 0 for w in widths):
        css += ["table-layout:fixed", f"width:{_num(sum(widths))}mm"]
        cols = "<colgroup>" + "".join(f'<col style="width:{_num(w)}mm">' for w in widths) + "</colgroup>"
    else:
        css.append("width:100%")
    if block.align == "center":
        css += ["margin-left:auto", "margin-right:auto"]
    elif block.align == "right":
        css += ["margin-left:auto", "margin-right:0"]

    head, body = [], []
    for row in block.rows or []:
        cells = []
        tag = "th" if row.isHeader else "td"
        for cell in row.cells:
            data = cell.model_dump(mode="json", exclude_none=True, exclude={"blocks"})
            attrs = _json_attr("data-ddoocs-cell", data)
            if cell.colSpan > 1:
                attrs += f' colspan="{cell.colSpan}"'
            if cell.rowSpan > 1:
                attrs += f' rowspan="{cell.rowSpan}"'
            style = [f"vertical-align:{cell.verticalAlign}", f"padding:{_num(cell.paddingPt)}pt"]
            if cell.backgroundColor:
                style.append(f"background-color:{_css_value(cell.backgroundColor)}")
            for side in ("Top", "Bottom", "Left", "Right"):
                spec = getattr(cell, "border" + side)
                if spec is not None:
                    attrs += f' data-ddoocs-border-{side.lower()}="{_esc(_border_css(spec))}"'
                # A missing spec means the default line, matching the HWP/HWPX exporters.
                style.append(f"border-{side.lower()}:{_border_css(spec or BorderSpec())}")
            inner = _blocks_html(cell.blocks, for_print)
            cells.append(f'<{tag}{attrs} style="{_esc(";".join(style))}">{inner}</{tag}>')
        row_data = row.model_dump(mode="json", exclude_none=True, exclude={"cells"})
        height = f' style="height:{_num(row.heightMm)}mm"' if row.heightMm else ""
        html = f'<tr{_json_attr("data-ddoocs-row", row_data)}{height}>{"".join(cells)}</tr>'
        # Only leading header rows may repeat on each page.
        (head if row.isHeader and not body else body).append(html)

    data = block.model_dump(mode="json", exclude_none=True, exclude={"inlines", "rows", "src"})
    thead = f"<thead>{''.join(head)}</thead>" if head else ""
    return (f'<table{_json_attr("data-ddoocs-block", data)} style="{";".join(css)}">'
            f"{cols}{thead}<tbody>{''.join(body)}</tbody></table>")


def _block_html(block: BlockNode, for_print: bool) -> str:
    kind = block.type
    if kind == "table":
        return _table_html(block, for_print)
    if kind == "heading":
        level = min(max(block.level or 1, 1), 6)
        return f"<h{level}{_block_attrs(block)}>{_inlines_html(block)}</h{level}>"
    if kind == "blockquote":
        return f"<blockquote{_block_attrs(block)}>{_inlines_html(block)}</blockquote>"
    if kind == "callout":
        return (f'<div{_block_attrs(block, "ddoocs-callout")}>'
                f'<span class="ddoocs-callout-icon">{_esc(block.calloutIcon or "💡")}</span>'
                f'<div class="ddoocs-callout-content">{_inlines_html(block)}</div></div>')
    if kind == "code_block":
        language = f' class="language-{_esc(block.language)}"' if block.language else ""
        return (f"<pre{_block_attrs(block)}><code{language}>"
                f"{_inlines_html(block, keep_newlines=True)}</code></pre>")
    if kind == "math_block":
        latex = _esc(block.latex or "")
        return f'<div{_block_attrs(block, "ddoocs-math-block")} data-latex="{latex}">{latex}</div>'
    if kind == "horizontal_rule":
        return f"<hr{_block_attrs(block)}>"
    if kind == "page_break":
        data = block.model_dump(mode="json", exclude_none=True, exclude={"inlines", "rows", "src"})
        return f'<div class="ddoocs-page-break"{_json_attr("data-ddoocs-block", data)}></div>'
    if kind == "image":
        src = _safe_url(block.src, image=True, for_print=for_print) if block.src else None
        size = []
        if block.widthMm:
            size.append(f"width:{_num(block.widthMm)}mm")
        if block.heightMm:
            size.append(f"height:{_num(block.heightMm)}mm")
        image = (f'<img src="{_esc(src)}" alt="{_esc(block.alt or "")}" style="{";".join(size)}">'
                 if src else "")
        caption = f"<figcaption>{_esc(block.caption)}</figcaption>" if block.caption else ""
        data = block.model_dump(mode="json", exclude_none=True, exclude={"inlines", "rows", "src"})
        align = block.align or "left"
        return (f'<figure{_json_attr("data-ddoocs-block", data)} style="text-align:{align}">'
                f"{image}{caption}</figure>")
    return f"<p{_block_attrs(block)}>{_inlines_html(block)}</p>"


def _list_html(items: list[BlockNode]) -> str:
    out: list[str] = []
    stack: list[str] = []  # open list tags; each has one open <li>

    def close_level() -> None:
        out.append(f"</li></{stack.pop()}>")

    for block in items:
        depth = max(block.listLevel or 0, 0) + 1
        tag = "ol" if block.listType == "ordered" else "ul"
        while len(stack) > depth:
            close_level()
        if len(stack) == depth and stack[-1] != tag:
            close_level()
        if len(stack) == depth:
            out.append("</li>")
        while len(stack) < depth:
            out.append(f"<{tag}>")
            stack.append(tag)
            if len(stack) < depth:
                out.append('<li class="ddoocs-filler">')
        checkbox = ""
        classes = ""
        if block.listType == "task":
            classes = "ddoocs-task"
            # No trailing space: it would become document text on re-import.
            checkbox = f'<input type="checkbox" disabled{" checked" if block.checked else ""}>'
        out.append(f"<li{_block_attrs(block, classes)}>{checkbox}{_inlines_html(block)}")
    while stack:
        close_level()
    return "".join(out)


def _blocks_html(blocks: list[BlockNode], for_print: bool) -> str:
    out: list[str] = []
    pending: list[BlockNode] = []
    for block in blocks:
        if block.type == "list_item":
            pending.append(block)
            continue
        if pending:
            out.append(_list_html(pending))
            pending = []
        out.append(_block_html(block, for_print))
    if pending:
        out.append(_list_html(pending))
    return "\n".join(out)


def _page_number_content(fmt: str) -> str:
    if fmt in ("plain", "number"):
        return "counter(page)"
    if fmt in ("total", "slash", "fraction"):
        return 'counter(page) " / " counter(pages)'
    if fmt == "page":
        return 'counter(page) " 쪽"'
    return '"- " counter(page) " -"'


def _page_size(page: PageSetup) -> tuple[float, float]:
    width, height = page.widthMm, page.heightMm
    if (page.orientation == "landscape") != (width > height):
        width, height = height, width
    return width, height


def _stylesheet(page: PageSetup, for_print: bool) -> str:
    width, height = _page_size(page)
    margins = (f"{_num(page.marginTopMm)}mm {_num(page.marginRightMm)}mm "
               f"{_num(page.marginBottomMm)}mm {_num(page.marginLeftMm)}mm")
    box_font = f"font-family:{_FALLBACK_FONTS};font-size:9pt;color:#4b5563;white-space:pre"

    boxes = ""
    if page.headerText:
        boxes += (f"@top-center{{content:{_css_string(page.headerText)};{box_font};"
                  f"vertical-align:top;padding-top:{_num(page.headerMm)}mm}}")
    footer = []
    if page.footerText:
        footer.append(_css_string(page.footerText))
    if page.showPageNumbers:
        footer.append(_page_number_content(page.pageNumberFormat))
    if footer:
        content = ' "  " '.join(footer)
        boxes += (f"@bottom-center{{content:{content};{box_font};"
                  f"vertical-align:bottom;padding-bottom:{_num(page.footerMm)}mm}}")

    columns = ""
    if page.columns > 1:
        columns = f".ddoocs-body{{column-count:{page.columns};column-gap:{_num(page.columnGapMm)}mm}}"

    css = f"""
@page{{size:{_num(width)}mm {_num(height)}mm;margin:{margins};{boxes}}}
*{{box-sizing:border-box;-webkit-print-color-adjust:exact;print-color-adjust:exact}}
html,body{{margin:0;padding:0;background:#fff}}
body{{font-family:{_FALLBACK_FONTS};font-size:10.5pt;color:#1f2937;word-break:keep-all;overflow-wrap:anywhere;text-rendering:geometricPrecision}}
p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,.ddoocs-callout-content,.ddoocs-math-block{{white-space:pre-wrap;tab-size:4}}
h1,h2,h3,h4,h5,h6{{font-size:inherit;font-weight:inherit;break-after:avoid}}
.ddoocs-page,.ddoocs-body{{max-width:100%;overflow-wrap:anywhere;word-wrap:break-word}}
p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,td,th{{max-width:100%;overflow-wrap:anywhere;word-wrap:break-word}}
ul,ol{{margin:0;padding-left:2em}}
li.ddoocs-filler{{list-style:none}}
li.ddoocs-task{{list-style:none}}
blockquote{{margin:0}}
pre{{margin:0;font-family:monospace,{_FALLBACK_FONTS}}}
table{{border-collapse:collapse;max-width:100%}}
tr{{break-inside:avoid}}
td,th{{font-weight:inherit;text-align:left;overflow-wrap:anywhere}}
figure{{margin:0;break-inside:avoid}}
figure img{{max-width:100%;object-fit:contain;image-rendering:-webkit-optimize-contrast}}
figcaption{{font-size:9pt;color:#4b5563}}
hr{{border:0;border-top:0.75pt solid #94a3b8}}
sup,sub{{line-height:0}}
.ddoocs-scale{{display:inline-block;transform-origin:left center;text-decoration:inherit;text-indent:0;white-space:pre}}
.ddoocs-callout{{display:flex;gap:8pt;padding:8pt;border:0.5pt solid #cbd5e1;border-radius:4pt}}
.ddoocs-callout-content{{flex:1;min-width:0}}
.ddoocs-chip{{border-radius:8pt;box-shadow:inset 0 0 0 0.5pt #94a3b8}}
.ddoocs-math-block{{font-family:'Latin Modern Math','STIX Two Math',serif}}
.ddoocs-page-break{{break-before:page;page-break-before:always;column-span:all;height:0}}
.ddoocs-watermark{{position:fixed;top:50%;left:50%;transform:translate(-50%,-50%) rotate(-35deg);font-size:64pt;font-weight:700;color:#64748b;opacity:0.13;white-space:nowrap;pointer-events:none;z-index:1000}}
{columns}
"""
    if page.pageBorder and page.pageBorder != "none":
        line = page.pageBorder if page.pageBorder in ("double", "dashed", "dotted") else "solid"
        thickness = "3pt" if line == "double" else "0.75pt"
        css += (f".ddoocs-page-border{{position:fixed;inset:0;border:{thickness} {line} #334155;"
                "pointer-events:none}\n")
    if for_print:
        # Suggested deletions are left out of print/PDF; saved HTML keeps <del> for re-import.
        css += "del[data-change-id] { display: none; }\n"
    if not for_print:
        css += f"""@media screen{{
body{{background:#e5e7eb}}
.ddoocs-page{{width:{_num(width)}mm;min-height:{_num(height)}mm;margin:8mm auto;padding:{margins};background:#fff;box-shadow:0 1px 6px rgba(0,0,0,.2)}}
.ddoocs-page-border{{display:none}}
.ddoocs-page-break{{border-top:1px dashed #94a3b8;margin:6mm 0}}
.ddoocs-comment{{box-shadow:inset 0 -2px 0 #f59e0b}}
}}
"""
    return css


def export_html(doc: DDoocsDocument, for_print: bool = False) -> str:
    page = doc.pageSetup

    def meta(name: str, value: Any) -> str:
        return f'<meta name="{name}"{_json_attr("content", value)}>'

    overlays = ""
    if page.watermarkText:
        overlays += f'<div class="ddoocs-watermark" aria-hidden="true">{_esc(page.watermarkText)}</div>\n'
    if page.pageBorder and page.pageBorder != "none":
        overlays += '<div class="ddoocs-page-border" aria-hidden="true"></div>\n'

    head = "\n".join([
        '<meta charset="utf-8">',
        '<meta name="generator" content="DDoocs">',
        meta("ddoocs-page-setup", page.to_json_dict()),
        meta("ddoocs-metadata", doc.metadata.to_json_dict()),
        meta("ddoocs-comments", [c.to_json_dict() for c in doc.comments]),
        f"<title>{_esc(doc.metadata.title or DEFAULT_TITLE)}</title>",
        f"<style>{_stylesheet(page, for_print)}</style>",
    ])
    return (f'<!DOCTYPE html>\n<html lang="ko">\n<head>\n{head}\n</head>\n<body>\n{overlays}'
            f'<div class="ddoocs-page"><div class="ddoocs-body">\n{_blocks_html(doc.blocks, for_print)}\n'
            "</div></div>\n</body>\n</html>\n")


# ====================================================================== import

_HEADINGS = {"h1", "h2", "h3", "h4", "h5", "h6"}
_CONTAINERS = {"div", "section", "article", "main", "header", "footer", "nav", "aside", "body",
               "html", "center", "form", "fieldset", "dl", "dt", "dd", "address", "details", "summary"}
_BLOCK_TAGS = _HEADINGS | _CONTAINERS | {"p", "ul", "ol", "li", "blockquote", "pre", "table",
                                         "figure", "img", "hr"}
_SKIPPED = {"script", "style", "head", "meta", "title", "link", "template", "noscript", "input",
            "select", "button", "textarea", "iframe", "object"}
_NAMED_COLORS = {"black": "#000000", "white": "#ffffff", "red": "#ff0000", "green": "#008000",
                 "blue": "#0000ff", "yellow": "#ffff00", "gray": "#808080", "grey": "#808080",
                 "silver": "#c0c0c0", "orange": "#ffa500", "purple": "#800080", "navy": "#000080",
                 "teal": "#008080", "maroon": "#800000", "olive": "#808000", "lime": "#00ff00",
                 "aqua": "#00ffff", "cyan": "#00ffff", "magenta": "#ff00ff", "fuchsia": "#ff00ff"}
_HEADING_SIZES = {1: 22.0, 2: 18.0, 3: 15.0, 4: 13.0, 5: 11.5, 6: 10.5}
_BORDER_STYLES = {"solid", "double", "dashed", "dotted", "none", "hidden", "groove", "ridge",
                  "inset", "outset"}


def _decode(data: bytes) -> str:
    for bom, encoding in ((codecs.BOM_UTF8, "utf-8-sig"), (codecs.BOM_UTF16_LE, "utf-16"),
                          (codecs.BOM_UTF16_BE, "utf-16")):
        if data.startswith(bom):
            return data.decode(encoding, errors="replace")
    declared = re.search(rb"charset\s*=\s*[\"']?\s*([A-Za-z0-9_\-:]+)", data[:4096])
    candidates = ["utf-8"]
    if declared:
        name = declared.group(1).decode("ascii").lower()
        if name in ("euc-kr", "ks_c_5601-1987", "cp949", "ms949", "windows-949"):
            name = "cp949"
        candidates.append(name)
    candidates.append("cp949")
    for encoding in candidates:
        try:
            return data.decode(encoding)
        except (UnicodeDecodeError, LookupError):
            continue
    return data.decode("utf-8", errors="replace")


def _load_json(value: Any) -> Any:
    if not isinstance(value, str):
        return None
    try:
        return json.loads(value)
    except ValueError:
        return None


def _model(cls: type, data: Any):
    """Validates embedded data; returns None if it was damaged by outside editing."""
    if not isinstance(data, dict):
        return None
    try:
        return cls.model_validate(data)
    except ValueError:
        return None


def _css(tag: Tag) -> dict[str, str]:
    result: dict[str, str] = {}
    for part in str(tag.get("style", "")).split(";"):
        name, sep, value = part.partition(":")
        if sep:
            result[name.strip().lower()] = value.replace("!important", "").strip()
    return result


def _color(value: str | None) -> str | None:
    if not value:
        return None
    text = value.strip().lower()
    if text in _NAMED_COLORS:
        return _NAMED_COLORS[text]
    if re.fullmatch(r"#[0-9a-f]{6}", text):
        return text
    if re.fullmatch(r"#[0-9a-f]{3}", text):
        return "#" + "".join(ch * 2 for ch in text[1:])
    rgb = re.fullmatch(r"rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:[\s,/]+([\d.]+%?))?\s*\)", text)
    if rgb:
        if rgb.group(4) is not None and float(rgb.group(4).rstrip("%")) == 0:
            return None
        return "#" + "".join(f"{min(int(rgb.group(i)), 255):02x}" for i in (1, 2, 3))
    return None


def _length_pt(value: str | None, font_pt: float = 10.5) -> float | None:
    if not value:
        return None
    match = re.fullmatch(r"\s*(-?\d*\.?\d+)\s*(pt|px|mm|cm|in|pc|em|rem)?\s*", value.lower())
    if not match:
        return None
    factor = {"pt": 1.0, "px": 0.75, "mm": 72 / 25.4, "cm": 720 / 25.4, "in": 72.0, "pc": 12.0,
              "em": font_pt, "rem": 10.5, None: 0.75}[match.group(2)]
    return round(float(match.group(1)) * factor, 4)


def _length_mm(value: str | None) -> float | None:
    points = _length_pt(value)
    return None if points is None else round(points * 25.4 / 72, 2)


def _float(value: Any) -> float | None:
    try:
        return float(value)
    except (TypeError, ValueError):
        return None


def _int(value: Any, default: int = 1) -> int:
    try:
        return max(int(str(value).strip()), 1)
    except (TypeError, ValueError):
        return default


def _classes(tag: Tag) -> list[str]:
    value = tag.get("class") or []
    return value.split() if isinstance(value, str) else list(value)


def _text_style(tag: Tag, base: TextStyle) -> TextStyle:
    """Style of a foreign element's content, layered over the inherited style."""
    style = base.model_copy()
    name = tag.name
    if name in ("b", "strong", "th"):
        style.bold = True
    elif name in ("i", "em"):
        style.italic = True
    elif name == "u":
        style.underline = True
    elif name in ("s", "strike"):
        style.strikethrough = True
    elif name == "sup":
        style.superscript = True
    elif name == "sub":
        style.subscript = True
    elif name == "mark":
        style.highlight = "#ffff00"
    elif name in ("code", "kbd", "samp"):
        style.fontFamily = "monospace"
    elif name in ("ins", "del"):
        style.changeType = "insert" if name == "ins" else "delete"
        style.changeId = tag.get("data-change-id") or style.changeId
        style.changeAuthor = tag.get("data-change-author") or style.changeAuthor
    elif name == "a" and tag.get("href"):
        style.link = tag["href"]
    elif name == "font":
        style.color = _color(tag.get("color")) or style.color
        style.fontFamily = tag.get("face") or style.fontFamily
    if tag.get("data-comment-id"):
        style.commentId = tag["data-comment-id"]

    css = _css(tag)
    if css.get("font-family"):
        family = css["font-family"].split(",")[0].strip().strip("\"'")
        style.fontFamily = family or style.fontFamily
    size = css.get("font-size", "")
    if size.endswith("%") and _float(size[:-1]):
        style.fontSizePt = round(base.fontSizePt * float(size[:-1]) / 100, 2)
    elif (points := _length_pt(size, base.fontSizePt)) and points > 0:
        style.fontSizePt = points
    weight = css.get("font-weight")
    if weight:
        style.bold = weight in ("bold", "bolder") or (_float(weight) or 0) >= 600
    if css.get("font-style"):
        style.italic = css["font-style"] in ("italic", "oblique")
    decoration = css.get("text-decoration", "") + " " + css.get("text-decoration-line", "")
    style.underline = style.underline or "underline" in decoration
    style.strikethrough = style.strikethrough or "line-through" in decoration
    style.color = _color(css.get("color")) or style.color
    if name not in _BLOCK_TAGS and name not in ("td", "th"):
        background = css.get("background-color") or css.get("background")
        style.highlight = _color(background) or style.highlight
    if css.get("vertical-align") == "super":
        style.superscript = True
    elif css.get("vertical-align") == "sub":
        style.subscript = True
    spacing = css.get("letter-spacing", "")
    if spacing.endswith("em") and _float(spacing[:-2]) is not None:
        style.letterSpacingPct = round(float(spacing[:-2]) * 100, 2)
    elif (points := _length_pt(spacing)) is not None:
        style.letterSpacingPct = round(points / style.fontSizePt * 100, 2)
    if (pct := _float(tag.get("data-letter-spacing-pct"))) is not None:
        style.letterSpacingPct = pct
    if (pct := _float(tag.get("data-char-scale-pct"))) is not None:
        style.charScalePct = pct
    return style


def _parse_declarations(block: str) -> dict[str, str]:
    decls: dict[str, str] = {}
    for part in block.split(";"):
        name, sep, value = part.partition(":")
        if sep:
            key = name.strip().lower()
            val = value.replace("!important", "").strip()
            if key and val:
                decls[key] = val
    return decls


def _css_specificity(selector: str) -> tuple[int, int, int]:
    ids = len(re.findall(r"#[A-Za-z0-9_-]+", selector))
    classes = len(re.findall(r"\.[A-Za-z0-9_-]+|\[[^\]]+\]|:(?!:)[A-Za-z-]+", selector))
    cleaned = re.sub(r"#[A-Za-z0-9_-]+|\.[A-Za-z0-9_-]+|\[[^\]]+\]|::?[A-Za-z-]+(?:\([^)]*\))?", " ", selector)
    tags = len(re.findall(r"\b[A-Za-z][A-Za-z0-9-]*\b", cleaned))
    return (ids, classes, tags)


def _iter_css_blocks(css_text: str) -> list[tuple[str, str]]:
    """Extracts top-level (selector, body) pairs without descending into @media/@keyframes."""
    text = re.sub(r"/\*.*?\*/", "", css_text, flags=re.S)
    results: list[tuple[str, str]] = []
    i, n = 0, len(text)
    while i < n:
        brace = text.find("{", i)
        if brace == -1:
            break
        selector = text[i:brace].strip()
        depth, j = 1, brace + 1
        while j < n and depth > 0:
            ch = text[j]
            if ch == "{":
                depth += 1
            elif ch == "}":
                depth -= 1
            j += 1
        body = text[brace + 1:j - 1].strip()
        i = j
        if selector and body:
            results.append((selector, body))
    return results


def _apply_page_rule(body: str, page: PageSetup) -> None:
    decls = _parse_declarations(body)
    size = decls.get("size", "").lower().split()
    if size:
        if "landscape" in size:
            page.orientation = "landscape"
        elif "portrait" in size:
            page.orientation = "portrait"
        if "letter" in size:
            page.paperSize, page.widthMm, page.heightMm = "Letter", 215.9, 279.4
        elif "a4" in size:
            page.paperSize, page.widthMm, page.heightMm = "A4", 210.0, 297.0
        elif "b5" in size:
            page.paperSize, page.widthMm, page.heightMm = "B5", 182.0, 257.0
        elif "legal" in size:
            page.paperSize, page.widthMm, page.heightMm = "Legal", 215.9, 355.6
    margin_val = decls.get("margin")
    if margin_val:
        parts = [_length_mm(p) for p in margin_val.split()]
        parts = [p for p in parts if p is not None]
        if len(parts) == 1:
            page.marginTopMm = page.marginRightMm = page.marginBottomMm = page.marginLeftMm = parts[0]
        elif len(parts) == 2:
            page.marginTopMm = page.marginBottomMm = parts[0]
            page.marginLeftMm = page.marginRightMm = parts[1]
        elif len(parts) == 3:
            page.marginTopMm, page.marginLeftMm, page.marginBottomMm = parts[0], parts[1], parts[2]
            page.marginRightMm = parts[1]
        elif len(parts) >= 4:
            page.marginTopMm, page.marginRightMm, page.marginBottomMm, page.marginLeftMm = parts[:4]


def _inline_stylesheets(soup: BeautifulSoup, page: PageSetup) -> None:
    """Applies <style> declarations beneath each element's own inline style."""
    css_chunks = [tag.get_text() for tag in soup.find_all("style")]
    if not css_chunks:
        return
    # Skip pseudo-elements/pseudo-classes that soupsieve may reject or misapply.
    skip_re = re.compile(r"::(before|after|first-line|first-letter|marker)|:(hover|focus|active|visited|before|after)\b")
    matched_rules: dict[int, tuple[Tag, list[tuple[tuple[int, int, int], int, dict[str, str]]]]] = {}
    order = 0

    for chunk in css_chunks:
        for raw_sel, body in _iter_css_blocks(chunk):
            low_sel = raw_sel.lower()
            if low_sel.startswith("@page"):
                _apply_page_rule(body, page)
                continue
            if low_sel.startswith("@"):
                continue
            decls = _parse_declarations(body)
            if not decls:
                continue
            for sel in raw_sel.split(","):
                sel = sel.strip()
                if not sel or skip_re.search(sel):
                    continue
                try:
                    hits = soup.select(sel)
                except Exception:
                    continue
                spec = _css_specificity(sel)
                for tag in hits:
                    if not isinstance(tag, Tag) or tag.name in _SKIPPED:
                        continue
                    bucket = matched_rules.setdefault(id(tag), (tag, []))
                    bucket[1].append((spec, order, decls))
                order += 1

    # Also honor :root CSS custom properties (--var: value) cleanly.
    css_vars: dict[str, str] = {}
    for chunk in css_chunks:
        for raw_sel, body in _iter_css_blocks(chunk):
            if ":root" in raw_sel.lower():
                for k, v in _parse_declarations(body).items():
                    if k.startswith("--"):
                        css_vars[k] = v

    def resolve_vars(val: str) -> str:
        if "var(" not in val or not css_vars:
            return val
        return re.sub(
            r"var\(\s*(--[A-Za-z0-9_-]+)(?:\s*,\s*([^)]+))?\s*\)",
            lambda m: css_vars.get(m.group(1), (m.group(2) or "").strip()),
            val,
        )

    for tag, entries in matched_rules.values():
        merged: dict[str, str] = {}
        for _, _, decls in sorted(entries, key=lambda item: (item[0], item[1])):
            for k, v in decls.items():
                if not k.startswith("--"):
                    merged[k] = resolve_vars(v)
        # Preserve element's own inline style with highest priority.
        inline_decls = _css(tag)
        for k, v in inline_decls.items():
            merged[k] = resolve_vars(v)
        if merged:
            tag["style"] = "; ".join(f"{k}: {v}" for k, v in merged.items())


def _expand_margin_shorthand(css: dict[str, str]) -> dict[str, float]:
    out: dict[str, float] = {}
    raw = css.get("margin")
    if raw:
        parts = [_length_pt(p) for p in raw.split()]
        if all(p is not None for p in parts):
            vals = [float(p) for p in parts if p is not None]
            if len(vals) == 1:
                out["top"] = out["right"] = out["bottom"] = out["left"] = vals[0]
            elif len(vals) == 2:
                out["top"] = out["bottom"] = vals[0]
                out["left"] = out["right"] = vals[1]
            elif len(vals) == 3:
                out["top"], out["left"], out["bottom"] = vals[0], vals[1], vals[2]
                out["right"] = vals[1]
            elif len(vals) >= 4:
                out["top"], out["right"], out["bottom"], out["left"] = vals[:4]
    return out


def _paragraph_style(tag: Tag, base: ParagraphStyle) -> ParagraphStyle:
    style = base.model_copy()
    css = _css(tag)
    align = tag.get("data-ddoocs-align") or css.get("text-align") or tag.get("align")
    align = {"start": "left", "end": "right"}.get(str(align).lower(), str(align).lower())
    if align in ("left", "center", "right", "justify", "distribute"):
        style.align = align
    height = css.get("line-height", "")
    if (pct := _float(tag.get("data-ddoocs-line-height"))) is not None:
        style.lineHeight = pct
    elif height.endswith("%") and _float(height[:-1]):
        style.lineHeight = float(height[:-1])
    elif _float(height):
        style.lineHeight = float(height) * 100
    elif points := _length_pt(height):
        style.lineHeight = round(points / (_length_pt(css.get("font-size")) or 10.5) * 100, 2)

    margins = _expand_margin_shorthand(css)
    for side, field in (("top", "spaceBeforePt"), ("bottom", "spaceAfterPt"), ("left", "indentLeftPt")):
        if side in margins:
            setattr(style, field, max(0.0, margins[side]))
    for prop, field in (("margin-top", "spaceBeforePt"), ("margin-bottom", "spaceAfterPt"),
                        ("margin-left", "indentLeftPt"), ("text-indent", "indentFirstLinePt")):
        if (points := _length_pt(css.get(prop))) is not None:
            setattr(style, field, points)
    if tag.name not in ("td", "th", "table"):
        background = _color(css.get("background-color") or css.get("background"))
        style.backgroundColor = background or style.backgroundColor
        left_spec = _border(css.get("border-left"))
        if left_spec and left_spec.style != "none" and left_spec.widthPt > 0:
            style.borderLeftColor = left_spec.color
        style.borderLeftColor = _color(css.get("border-left-color")) or style.borderLeftColor
        bottom_spec = _border(css.get("border-bottom"))
        if bottom_spec and bottom_spec.style != "none" and bottom_spec.widthPt > 0:
            style.borderBottomColor = bottom_spec.color
            style.borderBottomWidthPt = bottom_spec.widthPt
        if color := _color(css.get("border-bottom-color")):
            style.borderBottomColor = color
        if (bw := _length_pt(css.get("border-bottom-width"))) is not None and bw > 0:
            style.borderBottomWidthPt = bw
    return style


def _border(value: str | None) -> BorderSpec | None:
    if not value:
        return None
    spec = BorderSpec()
    found = False
    for part in re.findall(r"rgba?\([^)]*\)|\S+", value.lower()):
        if part in _BORDER_STYLES:
            spec.style = ("none" if part == "hidden"
                          else part if part in ("solid", "double", "dashed", "dotted", "none")
                          else "solid")
        elif part in ("thin", "medium", "thick"):
            spec.widthPt = {"thin": 0.75, "medium": 2.25, "thick": 3.75}[part]
        elif (points := _length_pt(part)) is not None:
            spec.widthPt = points
            if points == 0:
                spec.style = "none"
        elif color := _color(part):
            spec.color = color
        else:
            continue
        found = True
    return spec if found else None


class _Importer:
    def __init__(self, preserve_space: bool) -> None:
        self.preserve = preserve_space

    # ---- inlines ----

    def _plain_text(self, tag: Tag) -> str:
        parts: list[str] = []
        for node in tag.descendants:
            if isinstance(node, Tag):
                if node.name == "br" and "ddoocs-filler" not in _classes(node):
                    parts.append("\n")
            elif not isinstance(node, PreformattedString):
                parts.append(str(node))
        return "".join(parts)

    def _embedded_inline(self, tag: Tag, link: str | None) -> InlineNode | None:
        data = _load_json(tag.get("data-ddoocs-inline"))
        inline = _model(InlineNode, data)
        if inline is None:
            return None
        if inline.type == "text":
            inline.text = self._plain_text(tag)
        if link and link != _safe_url(inline.style.link or ""):
            inline.style.link = link
        return inline

    def inline(self, node: Any, style: TextStyle, out: list[InlineNode], preserve: bool,
               link: str | None = None) -> None:
        if isinstance(node, NavigableString):
            if isinstance(node, PreformattedString):  # comments, doctype, CDATA
                return
            text = str(node)
            if not preserve:
                text = re.sub(r"[ \t\r\n\f]+", " ", text)
            self._append(out, text, style)
            return
        if node.name in _SKIPPED:
            return
        if node.name == "br":
            if "ddoocs-filler" not in _classes(node):
                self._append(out, "\n", style)
            return
        if node.has_attr("data-ddoocs-inline"):
            embedded = self._embedded_inline(node, link)
            if embedded is not None:
                out.append(embedded)
                return
        if "ddoocs-math-inline" in _classes(node) or "ddoocs-chip" in _classes(node):
            is_math = "ddoocs-math-inline" in _classes(node)
            chip = node.get("data-chip-type")
            out.append(InlineNode(
                type="math_inline" if is_math else "smart_chip",
                text=self._plain_text(node),
                latex=node.get("data-latex") if is_math else None,
                chipType=chip if chip in ("date", "status") else None,
                style=_text_style(node, style),
            ))
            return
        if node.name == "a" and node.get("href"):
            link = node["href"]
        child_style = _text_style(node, style)
        for child in node.children:
            self.inline(child, child_style, out, preserve, link)

    @staticmethod
    def _append(out: list[InlineNode], text: str, style: TextStyle) -> None:
        if not text:
            return
        if out and out[-1].type == "text" and out[-1].style == style:
            out[-1].text += text
        else:
            out.append(InlineNode(text=text, style=style.model_copy()))

    def _tidy(self, inlines: list[InlineNode], preserve: bool) -> list[InlineNode]:
        if preserve or not inlines:
            return inlines
        first, last = inlines[0], inlines[-1]
        if first.type == "text":
            first.text = first.text.lstrip(" ")
        if last.type == "text":
            last.text = last.text.rstrip(" ")
        return [i for i in inlines if i.text or i.type != "text"]

    def _content(self, nodes: list[Any], style: TextStyle, preserve: bool) -> list[InlineNode]:
        out: list[InlineNode] = []
        for node in nodes:
            self.inline(node, style, out, preserve)
        return self._tidy(out, preserve)

    # ---- blocks ----

    def container(self, nodes: list[Any], text: TextStyle, para: ParagraphStyle,
                  kind: str = "paragraph") -> list[BlockNode]:
        """Parses mixed content; loose inline runs become blocks of the given kind."""
        blocks: list[BlockNode] = []
        loose: list[InlineNode] = []

        def flush() -> None:
            nonlocal loose
            if any(i.text.strip() or i.type != "text" for i in loose):
                blocks.append(BlockNode(type=kind, style=para.model_copy(),
                                        inlines=self._tidy(loose, self.preserve)))
            loose = []

        for node in nodes:
            if isinstance(node, Tag) and self._is_block(node):
                flush()
                blocks.extend(self.element(node, text, para, kind))
            elif isinstance(node, Tag) and node.find("img") is not None:
                flush()
                blocks.extend(self.container(list(node.children), _text_style(node, text), para, kind))
            elif not (isinstance(node, NavigableString) and not loose and not str(node).strip()):
                self.inline(node, text, loose, self.preserve)
        flush()
        return blocks

    @staticmethod
    def _is_block(tag: Tag) -> bool:
        return tag.name in _BLOCK_TAGS or tag.has_attr("data-ddoocs-block")

    def element(self, tag: Tag, text: TextStyle, para: ParagraphStyle,
                kind: str = "paragraph") -> list[BlockNode]:
        classes = _classes(tag)
        if tag.name in _SKIPPED or "ddoocs-watermark" in classes or "ddoocs-page-border" in classes:
            return []
        if tag.name in ("ul", "ol"):
            return self.list_blocks(tag, text, para, 0)

        block = _model(BlockNode, _load_json(tag.get("data-ddoocs-block")))
        if block is not None:
            return [self.embedded_block(block, tag)]

        if "ddoocs-page-break" in classes:
            return [BlockNode(type="page_break")]
        if "ddoocs-math-block" in classes:
            latex = tag.get("data-latex") or tag.get_text().strip()
            return [BlockNode(type="math_block", latex=latex, style=_paragraph_style(tag, para))]
        if tag.name == "hr":
            return [BlockNode(type="horizontal_rule")]
        if tag.name == "img":
            return self.image(tag, para)

        text = _text_style(tag, text)
        para = _paragraph_style(tag, para)
        children = list(tag.children)

        if "ddoocs-callout" in classes:
            content = tag.select_one(".ddoocs-callout-content") or tag
            icon = tag.select_one(".ddoocs-callout-icon")
            nodes = [c for c in content.children if c is not icon]
            return [BlockNode(type="callout", style=para,
                              calloutIcon=icon.get_text().strip() if icon else None,
                              inlines=self._content(nodes, text, self.preserve))]
        if tag.name in _HEADINGS:
            level = int(tag.name[1])
            if "font-size" not in _css(tag):
                text.fontSizePt = _HEADING_SIZES[level]
            text.bold = _css(tag).get("font-weight") not in ("normal", "400")
            blocks = self.container(children, text, para, "heading")
            for item in blocks:
                if item.type == "heading":
                    item.level = level
            return blocks
        if tag.name == "pre":
            return [self.code_block(tag, text, para)]
        if tag.name == "blockquote":
            return self.container(children, text, para, "blockquote")
        if tag.name == "table":
            return self.table(tag, text, para)
        if tag.name == "figure":
            blocks = self.container(children, text, para, kind)
            caption = tag.find("figcaption")
            images = [b for b in blocks if b.type == "image"]
            if caption is not None and images:
                label = caption.get_text().strip()
                images[0].caption = label
                blocks = [b for b in blocks
                          if b.type == "image" or "".join(i.text for i in b.inlines).strip() != label]
            return blocks
        if tag.name == "p":
            blocks = self.container(children, text, para, kind)
            return blocks or [BlockNode(type=kind, style=para)]
        # Horizontal flex / multi-column grid containers -> borderless layout table.
        if tag.name in _CONTAINERS:
            flex_table = self._try_flex_or_grid_table(tag, text, para)
            if flex_table is not None:
                return [flex_table]
            # Do not leak wrapper box margins/borders onto every nested child block.
            child_para = para.model_copy(update={
                "spaceBeforePt": 0.0,
                "spaceAfterPt": 0.0,
                "indentLeftPt": 0.0,
                "backgroundColor": None,
                "borderLeftColor": None,
                "borderBottomColor": None,
                "borderBottomWidthPt": None,
            })
            return self.container(children, text, child_para, kind)
        return self.container(children, text, para, kind)

    def _try_flex_or_grid_table(
        self, tag: Tag, text: TextStyle, para: ParagraphStyle
    ) -> BlockNode | None:
        css = _css(tag)
        display = css.get("display", "").lower()
        is_flex = display in ("flex", "inline-flex") and css.get("flex-direction", "row").lower() in ("row", "row-reverse")
        is_grid = display in ("grid", "inline-grid") and bool(css.get("grid-template-columns"))
        if not (is_flex or is_grid):
            return None
        elem_children = [c for c in tag.children if isinstance(c, Tag) and c.name not in _SKIPPED]
        if not (2 <= len(elem_children) <= 4):
            return None
        # Only convert leaf-ish horizontal layouts (avoid turning whole-page layouts into giant tables).
        if any(c.find("table") is not None for c in elem_children):
            return None

        no_border = BorderSpec(style="none", widthPt=0.0, color="#000000")
        bottom_border = _border(css.get("border-bottom")) or no_border
        top_border = _border(css.get("border-top")) or no_border
        pad_bottom = _length_pt(css.get("padding-bottom")) or 4.0
        justify = css.get("justify-content", "").lower()
        align_items = css.get("align-items", "").lower()
        valign = "top" if align_items in ("flex-start", "start") else "bottom" if align_items in ("flex-end", "end") else "middle"
        bg = _color(css.get("background-color") or css.get("background"))

        cells: list[TableCellNode] = []
        col_widths: list[float] = []
        total_w = 170.0
        for idx, child in enumerate(elem_children):
            child_css = _css(child)
            child_text = _text_style(child, text)
            child_para = _paragraph_style(child, ParagraphStyle(align=para.align, lineHeight=para.lineHeight))
            if is_flex and justify == "space-between" and idx == len(elem_children) - 1 and not child_css.get("text-align"):
                child_para.align = "right"
            # Also handle nested blocks inside each flex column cleanly.
            child_blocks = self.container(list(child.children), child_text, child_para) or [
                BlockNode(type="paragraph", style=child_para)
            ]
            # Inherit alignment for blocks that didn't override it.
            if is_flex and justify == "space-between" and idx == len(elem_children) - 1:
                for b in child_blocks:
                    if b.type in ("paragraph", "heading") and b.style.align == "left":
                        b.style.align = "right"
            w_mm = _length_mm(child_css.get("width")) or round(total_w / len(elem_children), 1)
            col_widths.append(w_mm)
            cells.append(TableCellNode(
                colSpan=1,
                rowSpan=1,
                widthMm=w_mm,
                backgroundColor=_color(child_css.get("background-color")) or bg,
                verticalAlign=valign,
                borderTop=top_border,
                borderBottom=bottom_border,
                borderLeft=no_border,
                borderRight=no_border,
                paddingPt=max(2.0, min(pad_bottom, 8.0)),
                blocks=child_blocks,
            ))

        return BlockNode(
            type="table",
            colWidthsMm=col_widths,
            rows=[TableRowNode(isHeader=False, cells=cells)],
        )

    def embedded_block(self, block: BlockNode, tag: Tag) -> BlockNode:
        base = TextStyle()
        if block.type == "table":
            block.rows = self.rows(tag, base, ParagraphStyle())
        elif block.type == "image":
            image = tag.find("img")
            if image is not None:
                block.src = image.get("src")
            caption = tag.find("figcaption")
            if caption is not None:
                block.caption = caption.get_text()
        elif block.type not in ("horizontal_rule", "page_break", "math_block"):
            source = tag
            if block.type == "callout":
                source = tag.select_one(".ddoocs-callout-content") or tag
            elif block.type == "code_block":
                source = tag.find("code") or tag
            nodes = [c for c in source.children
                     if not (isinstance(c, Tag) and c.name in ("ul", "ol"))]
            preserve = self.preserve or block.type == "code_block"
            block.inlines = self._content(nodes, base, preserve)
        return block

    def code_block(self, tag: Tag, text: TextStyle, para: ParagraphStyle) -> BlockNode:
        code = tag.find("code")
        source = code if code is not None else tag
        language = next((c[len("language-"):] for c in _classes(source) if c.startswith("language-")), None)
        text.fontFamily = "monospace"
        return BlockNode(type="code_block", language=language, style=para,
                         inlines=self._content(list(source.children), text, True))

    def image(self, tag: Tag, para: ParagraphStyle) -> list[BlockNode]:
        src = tag.get("src")
        if not src:
            return []
        css = _css(tag)

        def size(prop: str) -> float | None:
            return _length_mm(css.get(prop) or tag.get(prop))

        return [BlockNode(type="image", src=src, alt=tag.get("alt"), widthMm=size("width"),
                          heightMm=size("height"),
                          align=para.align)]

    def list_blocks(self, tag: Tag, text: TextStyle, para: ParagraphStyle, level: int) -> list[BlockNode]:
        blocks: list[BlockNode] = []
        list_type = "ordered" if tag.name == "ol" else "bullet"
        text = _text_style(tag, text)
        for child in tag.find_all(["li", "ul", "ol"], recursive=False):
            if child.name != "li":
                blocks.extend(self.list_blocks(child, text, para, level + 1))
                continue
            nested = [c for c in child.find_all(["ul", "ol"], recursive=False)]
            block = _model(BlockNode, _load_json(child.get("data-ddoocs-block")))
            if block is not None:
                blocks.append(self.embedded_block(block, child))
            elif "ddoocs-filler" not in _classes(child):
                box = child.find("input", attrs={"type": "checkbox"})
                if box is not None and box.find_parent("li") is not child:
                    box = None  # belongs to a nested item
                item_text = _text_style(child, text)
                item_para = _paragraph_style(child, para)
                nodes = [c for c in child.children if c not in nested]
                inner = self.container(nodes, item_text, item_para, "list_item") or [
                    BlockNode(type="list_item", style=item_para)]
                for item in inner:
                    if item.type == "list_item":
                        item.listLevel = level
                        item.listType = "task" if box is not None else list_type
                        item.checked = box.has_attr("checked") if box is not None else None
                blocks.extend(inner)
            for sub in nested:
                blocks.extend(self.list_blocks(sub, text, para, level + 1))
        return blocks

    # ---- tables ----

    def table(self, tag: Tag, text: TextStyle, para: ParagraphStyle) -> list[BlockNode]:
        widths: list[float] = []
        group = tag.find("colgroup", recursive=False)
        for col in (group or tag).find_all("col", recursive=False):
            width = _length_mm(_css(col).get("width") or col.get("width"))
            widths += [width or 0.0] * min(_int(col.get("span", 1)), 64)
        block = BlockNode(type="table", rows=self.rows(tag, text, para),
                          colWidthsMm=widths if widths and all(widths) else None)
        blocks = [block]
        caption = tag.find("caption", recursive=False)
        if caption is not None:
            blocks = self.container(list(caption.children), text, para) + blocks
        return blocks

    def rows(self, table: Tag, text: TextStyle, para: ParagraphStyle) -> list[TableRowNode]:
        found: list[tuple[Tag, bool]] = []
        for child in table.find_all(["thead", "tbody", "tfoot", "tr"], recursive=False):
            if child.name == "tr":
                found.append((child, False))
            else:
                found += [(tr, child.name == "thead") for tr in child.find_all("tr", recursive=False)]

        rows: list[TableRowNode] = []
        for tr, in_head in found:
            cells = tr.find_all(["td", "th"], recursive=False)
            row = _model(TableRowNode, _load_json(tr.get("data-ddoocs-row")))
            if row is None:
                row = TableRowNode(
                    heightMm=_length_mm(_css(tr).get("height")),
                    isHeader=in_head or (bool(cells) and all(c.name == "th" for c in cells)))
            row.cells = [self.cell(c, tr, text, para) for c in cells]
            rows.append(row)
        return rows

    def cell(self, tag: Tag, tr: Tag, text: TextStyle, para: ParagraphStyle) -> TableCellNode:
        cell = _model(TableCellNode, _load_json(tag.get("data-ddoocs-cell")))
        embedded = cell is not None
        css = _css(tag)
        if cell is None:
            cell = TableCellNode()
            cell.widthMm = _length_mm(css.get("width") or tag.get("width"))
            background = (css.get("background-color") or css.get("background") or tag.get("bgcolor")
                          or _css(tr).get("background-color") or tr.get("bgcolor"))
            cell.backgroundColor = _color(background)
            vertical = css.get("vertical-align") or tag.get("valign")
            if vertical in ("top", "middle", "bottom"):
                cell.verticalAlign = vertical
            if (padding := _length_pt((css.get("padding") or "").split(" ")[0])) is not None:
                cell.paddingPt = padding
            for side in ("Top", "Bottom", "Left", "Right"):
                value = css.get(f"border-{side.lower()}") or css.get("border")
                setattr(cell, "border" + side, _border(value))
            text = _text_style(tag, text)
            para = _paragraph_style(tag, para)
        # Assignment skips model validation, so the schema's upper bound is applied here.
        cell.colSpan = min(_int(tag.get("colspan", 1)), 64)
        cell.rowSpan = min(_int(tag.get("rowspan", 1)), 64)
        if embedded:
            text, para = TextStyle(), ParagraphStyle()
        cell.blocks = self.container(list(tag.children), text, para) or [
            BlockNode(style=para.model_copy())]
        return cell


def _meta_json(soup: BeautifulSoup, name: str) -> Any:
    tag = soup.find("meta", attrs={"name": name})
    return _load_json(tag.get("content")) if tag is not None else None


_CSS_URL = re.compile(
    r"""url\(\s*(?:"((?:\\.|[^"\\])*)"|'((?:\\.|[^'\\])*)'|([^)]*?))\s*(?:\)|$)""", re.IGNORECASE)
_CSS_IMPORT = re.compile(
    r"""@import\b\s*(?:url\(\s*(?:"[^"]*"|'[^']*'|[^)]*)\s*\)|"[^"]*"|'[^']*')?[^;]*(?:;|$)""",
    re.IGNORECASE)
_CSP_HEADLESS = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src data:;"
_CSP_PREVIEW = ("default-src 'none'; img-src data: https: http:; style-src 'unsafe-inline'; "
                "font-src data: https: http:;")
# Comments and raw-text elements are matched only so that meta-like text inside them is skipped.
_META_OR_RAW = re.compile(
    r"""<!--.*?-->|<(script|style)\b.*?</\1\s*>|(<meta\b(?:"[^"]*"|'[^']*'|[^>"'])*>)""",
    re.IGNORECASE | re.DOTALL)
_ATTRIBUTE = re.compile(r"""([^\s=/<>"']+)(\s*=\s*)("[^"]*"|'[^']*'|[^\s>]+)""")


def _strip_external_css_urls(css: str) -> str:
    def replace(match: re.Match[str]) -> str:
        target = next((g for g in match.groups() if g is not None), "")
        return match.group(0) if target.strip().lower().startswith("data:") else "none"

    return _CSS_URL.sub(replace, css)


def normalize_html_charset_utf8(raw_html: str) -> str:
    """Rewrites only the charset declarations, for HTML that is about to be saved as UTF-8."""
    def fix_meta(match: re.Match[str]) -> str:
        tag = match.group(2)
        if tag is None:
            return match.group(0)
        attributes = {m.group(1).lower(): m for m in _ATTRIBUTE.finditer(tag)}

        def value_of(name: str) -> str:
            found = attributes.get(name)
            return found.group(3).strip("\"'").strip().lower() if found else ""

        if "charset" in attributes:
            if value_of("charset") == "utf-8":
                return tag
            start, end = attributes["charset"].span(3)
            return tag[:start] + '"utf-8"' + tag[end:]
        if value_of("http-equiv") != "content-type" or "content" not in attributes:
            return tag
        start, end = attributes["content"].span(3)
        content = re.sub(r"(charset\s*=\s*)[A-Za-z0-9_\-:.]+", r"\g<1>utf-8", tag[start:end],
                         flags=re.IGNORECASE)
        return tag[:start] + content + tag[end:]

    return _META_OR_RAW.sub(fix_meta, raw_html)


def _insert_csp(soup: BeautifulSoup, policy: str) -> None:
    root = soup.find("html", recursive=False)
    parent = root if root is not None else soup
    head = parent.find("head", recursive=False)
    if head is None:
        head = soup.new_tag("head")
        # Without <html>, the new head must still follow the doctype.
        position = 0 if root is not None else sum(isinstance(n, PreformattedString) for n in soup.contents[:1])
        parent.insert(position, head)
    head.insert(0, soup.new_tag("meta", attrs={"http-equiv": "Content-Security-Policy", "content": policy}))


def sanitize_raw_html_for_print(raw_html: str, *, for_headless_pdf: bool = False) -> str:
    """Removes executable content from foreign HTML while keeping its layout and text as-is."""
    doctype = re.match(r"^\s*(<!doctype[^>]*>)", raw_html, re.IGNORECASE)
    soup = BeautifulSoup(raw_html, "lxml" if len(raw_html) < 8_000_000 else "html.parser")
    for tag in soup.find_all(["script", "noscript", "iframe", "object", "embed",
                              "base", "frame", "frameset"]):
        tag.decompose()
    for tag in soup.find_all("meta", attrs={"http-equiv": True}):
        if str(tag["http-equiv"]).strip().lower() in ("refresh", "content-security-policy"):
            tag.decompose()

    # lxml reads <svg><style> as raw text but browsers parse markup inside it (mXSS).
    for tag in soup.find_all(["foreignobject", "animate", "set", "style"]):
        if tag.decomposed or tag.find_parent("svg") is None:
            continue
        if tag.name == "style":
            tag.string = tag.get_text().replace("<", "")
        else:
            tag.decompose()

    for tag in soup.find_all(True):
        for name in list(tag.attrs):
            lowered = name.lower()
            if lowered.startswith("on"):
                del tag[name]
            elif lowered in ("href", "xlink:href", "action", "formaction", "src"):
                compact = re.sub(r"[\x00-\x20]", "", str(tag[name])).lower()
                if compact.startswith(("javascript:", "vbscript:")):
                    del tag[name]

    if for_headless_pdf:
        # Headless Chrome would fetch remote resources or read local files while printing.
        for link in soup.find_all("link", href=True):
            link.decompose()
        for style in soup.find_all("style"):
            style.string = _strip_external_css_urls(_CSS_IMPORT.sub("", style.get_text()))
        for tag in soup.find_all(style=True):
            tag["style"] = _strip_external_css_urls(str(tag["style"]))
        for tag in soup.find_all(["video", "audio", "source", "track", "input", "use", "feimage"]):
            for name in ("src", "poster", "href", "xlink:href", "formaction"):
                value = tag.get(name)
                if value is not None and _safe_url(str(value), image=True, for_print=True) is None:
                    del tag[name]
        for tag in soup.find_all(["img", "image"]):
            names = ("src",) if tag.name == "img" else ("href", "xlink:href")
            for name in names:
                value = tag.get(name)
                if value is not None and _safe_url(str(value), image=True, for_print=True) is None:
                    del tag[name]
            if tag.name == "img" and tag.has_attr("srcset"):
                del tag["srcset"]

    _insert_csp(soup, _CSP_HEADLESS if for_headless_pdf else _CSP_PREVIEW)
    html = str(soup)
    if doctype and not html.lstrip().lower().startswith("<!doctype"):
        html = doctype.group(1) + "\n" + html
    return html


def import_html(html_bytes: bytes | str, title: str = DEFAULT_TITLE, *,
                preserve_raw: bool = True) -> DDoocsDocument:
    markup = html_bytes if isinstance(html_bytes, str) else _decode(html_bytes)
    # libxml2 silently truncates very large values (embedded images); use the stdlib parser then.
    soup = BeautifulSoup(markup, "lxml" if len(markup) < 8_000_000 else "html.parser")

    generator = soup.find("meta", attrs={"name": "generator"})
    own = generator is not None and generator.get("content") == "DDoocs"

    metadata = _model(Metadata, _meta_json(soup, "ddoocs-metadata"))
    if metadata is None:
        heading = soup.title.get_text().strip() if soup.title else ""
        author = soup.find("meta", attrs={"name": "author"})
        metadata = Metadata(title=heading or title,
                            author=str(author.get("content", "")) if author else "")

    page = _model(PageSetup, _meta_json(soup, "ddoocs-page-setup")) or PageSetup()
    comments = [c for item in (_meta_json(soup, "ddoocs-comments") or [])
                if (c := _model(CommentNode, item)) is not None]

    # Inline external/embedded <style> rules for foreign HTML documents (CVs, reports, web docs).
    if not own:
        _inline_stylesheets(soup, page)
        # Print-ready HTML often sets `@page { margin: 0 }` and puts visual margins on `.page { padding: ... }`.
        if page.marginTopMm == 0 and page.marginBottomMm == 0 and page.marginLeftMm == 0 and page.marginRightMm == 0:
            page_el = soup.select_one(".page")
            pad_raw = _css(page_el).get("padding") if page_el is not None else None
            if pad_raw:
                pads = [_length_mm(p) for p in pad_raw.split()]
                pads = [p for p in pads if p is not None]
                if len(pads) == 1:
                    page.marginTopMm = page.marginRightMm = page.marginBottomMm = page.marginLeftMm = pads[0]
                elif len(pads) == 2:
                    page.marginTopMm = page.marginBottomMm = pads[0]
                    page.marginLeftMm = page.marginRightMm = pads[1]
                elif len(pads) == 3:
                    page.marginTopMm, page.marginLeftMm, page.marginBottomMm = pads[0], pads[1], pads[2]
                    page.marginRightMm = pads[1]
                elif len(pads) >= 4:
                    page.marginTopMm, page.marginRightMm, page.marginBottomMm, page.marginLeftMm = pads[:4]
            else:
                page.marginTopMm, page.marginBottomMm, page.marginLeftMm, page.marginRightMm = 18.0, 15.0, 18.0, 18.0

    importer = _Importer(preserve_space=own)
    root = (soup.select_one("div.ddoocs-body") if own else None) or soup.body or soup
    text, para = TextStyle(), ParagraphStyle()
    if not own and isinstance(root, Tag) and root.name == "body":
        text, para = _text_style(root, text), _paragraph_style(root, ParagraphStyle())
        para.backgroundColor = para.borderLeftColor = None
        para.indentLeftPt = para.spaceBeforePt = para.spaceAfterPt = 0.0
    blocks = importer.container(list(root.children), text, para)

    raw_html = markup if (preserve_raw and not own) else None
    return DDoocsDocument(metadata=metadata, pageSetup=page, blocks=blocks, comments=comments,
                          rawHtml=raw_html)
