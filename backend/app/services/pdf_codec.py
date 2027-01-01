"""PDF export/import for the DDoocs AST.

Exported PDFs embed the exact AST as an attachment (lossless re-editing).
Foreign PDFs are reconstructed from text blocks, tables and images.
"""
from __future__ import annotations

import base64
import io
import json
import logging
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from statistics import median
from typing import Any

import fitz

from app.schema import (
    BlockNode, DDoocsDocument, InlineNode, Metadata, PageSetup, ParagraphStyle,
    TableCellNode, TableRowNode, TextStyle,
)
from app.services import html_codec

logger = logging.getLogger(__name__)

_SOURCE_NAME = "ddoocs-source.json"
_CHROME = "/usr/bin/google-chrome"
_MAX_FALLBACK_PAGES = 2000
_PT_TO_MM = 25.4 / 72.0
_MM_TO_PT = 72.0 / 25.4
_WEB_IMAGES = {"png": "png", "jpeg": "jpeg", "jpg": "jpeg", "gif": "gif", "bmp": "bmp"}
# Checked in order against the lower-cased font name without separators.
_FONT_ALIASES = (
    ("notosanscjk", "Noto Sans KR"), ("notosanskr", "Noto Sans KR"),
    ("notoserifcjk", "Noto Serif KR"), ("notoserifkr", "Noto Serif KR"),
    ("nanumbarungothic", "NanumBarunGothic"), ("nanumgothic", "NanumGothic"),
    ("nanummyeongjo", "NanumMyeongjo"), ("malgun", "맑은 고딕"), ("맑은고딕", "맑은 고딕"),
    ("hcrbatang", "함초롬바탕"), ("함초롬바탕", "함초롬바탕"), ("hcrdotum", "함초롬돋움"),
    ("함초롬돋움", "함초롬돋움"), ("batang", "바탕"), ("dotum", "돋움"), ("gulim", "굴림"),
    ("gungsuh", "궁서"),
)


# ====================================================================== export

def _chrome_env() -> dict[str, str]:
    """Environment for Chrome without the library path PyInstaller injects."""
    env = os.environ.copy()
    if "LD_LIBRARY_PATH_ORIG" in env:
        env["LD_LIBRARY_PATH"] = env["LD_LIBRARY_PATH_ORIG"]
    elif getattr(sys, "frozen", False):
        env.pop("LD_LIBRARY_PATH", None)
    return env


def _print_with_chrome(html: str, work: Path) -> bytes | None:
    chrome = _CHROME if Path(_CHROME).exists() else (
        shutil.which("google-chrome") or shutil.which("chromium"))
    if not chrome:
        return None
    in_html, out_pdf = work / "input.html", work / "chrome.pdf"
    in_html.write_text(html, encoding="utf-8")
    profile_dir = work / "chrome-profile"
    profile_dir.mkdir(exist_ok=True)
    command = [chrome, "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage",
               f"--user-data-dir={profile_dir}",
               "--no-pdf-header-footer", f"--print-to-pdf={out_pdf}", f"file://{in_html}"]
    try:
        subprocess.run(command, check=True, capture_output=True, timeout=60, env=_chrome_env())
        return out_pdf.read_bytes() or None
    except (OSError, subprocess.SubprocessError) as exc:
        logger.warning("Chrome headless PDF export failed: %s", exc)
        return None


def _print_with_story(html: str, page: PageSetup, work: Path) -> bytes:
    width, height = page.widthMm, page.heightMm
    if (page.orientation == "landscape") != (width > height):
        width, height = height, width
    media = fitz.Rect(0, 0, width * _MM_TO_PT, height * _MM_TO_PT)
    content = media + (page.marginLeftMm * _MM_TO_PT, page.marginTopMm * _MM_TO_PT,
                       -page.marginRightMm * _MM_TO_PT, -page.marginBottomMm * _MM_TO_PT)
    if content.is_empty:
        content = media

    out_pdf = work / "story.pdf"
    story = fitz.Story(html=html)
    writer = fitz.DocumentWriter(str(out_pdf))
    more, pages = 1, 0
    # The page cap stops content that can never fit from looping forever.
    while more and pages < _MAX_FALLBACK_PAGES:
        device = writer.begin_page(media)
        more, _ = story.place(content)
        story.draw(device)
        writer.end_page()
        pages += 1
    writer.close()
    return out_pdf.read_bytes()


def export_pdf(doc: DDoocsDocument) -> bytes:
    if doc.rawHtml is not None:
        html = html_codec.sanitize_raw_html_for_print(doc.rawHtml, for_headless_pdf=True)
        if not re.search(r"@page\b[^}]*\bsize\s*:", html, re.IGNORECASE):
            width, height = html_codec._page_size(doc.pageSetup)
            fallback = (f'<style data-ddoocs-page-fallback="true">'
                        f"@page {{ size: {html_codec._num(width)}mm {html_codec._num(height)}mm; }}</style>")
            head_end = re.search(r"</head\s*>", html, re.IGNORECASE)
            position = head_end.start() if head_end else 0
            html = html[:position] + fallback + html[position:]
    else:
        html = html_codec.export_html(doc, for_print=True)
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        pdf_bytes = _print_with_chrome(html, work) or _print_with_story(html, doc.pageSetup, work)

    with fitz.open(stream=pdf_bytes, filetype="pdf") as pdf:
        pdf.set_metadata({"title": doc.metadata.title or "", "author": doc.metadata.author or "",
                          "creator": "DDoocs Studio"})
        ast_bytes = json.dumps(doc.to_json_dict(), ensure_ascii=False).encode("utf-8")
        pdf.embfile_add(_SOURCE_NAME, ast_bytes, filename=_SOURCE_NAME)
        return pdf.tobytes(garbage=3, deflate=True)


# ====================================================================== import

def _font_family(name: str) -> str:
    name = re.sub(r"^[A-Z]{6}\+", "", name)  # subset prefix
    compact = re.sub(r"[\s\-_,]", "", name).lower()
    for key, family in _FONT_ALIASES:
        if key in compact:
            return family
    base = re.split(r"[-,]", name)[0]
    return re.sub(r"(PSMT|PS|MT)$", "", base).strip() or "Noto Sans KR"


def _span_style(span: dict[str, Any]) -> TextStyle:
    flags = span.get("flags", 0)
    return TextStyle(
        fontFamily=_font_family(span.get("font", "")),
        fontSizePt=round(span.get("size", 10.5), 1),
        bold=bool(flags & 16),
        italic=bool(flags & 2),
        color=f"#{span.get('color', 0) & 0xFFFFFF:06x}",
    )


def _block_inlines(block: dict[str, Any]) -> list[InlineNode]:
    """Joins the wrapped lines of a text block, merging spans of equal style."""
    inlines: list[InlineNode] = []
    for line in block.get("lines", []):
        spans = [s for s in line.get("spans", []) if s.get("text")]
        if not spans:
            continue
        if inlines and not inlines[-1].text[-1].isspace() and not spans[0]["text"][0].isspace():
            inlines[-1].text += " "
        for span in spans:
            style = _span_style(span)
            if inlines and inlines[-1].style == style:
                inlines[-1].text += span["text"]
            else:
                inlines.append(InlineNode(text=span["text"], style=style))
    if inlines:
        inlines[0].text = inlines[0].text.lstrip()
        inlines[-1].text = inlines[-1].text.rstrip()
    return [i for i in inlines if i.text]


def _align(rect: fitz.Rect, left: float, right: float) -> str:
    left_gap, right_gap = rect.x0 - left, right - rect.x1
    tolerance = max((right - left) * 0.03, 4.0)
    if left_gap > tolerance and abs(left_gap - right_gap) <= tolerance * 2:
        return "center"
    if right_gap <= tolerance and left_gap > (right - left) * 0.25:
        return "right"
    return "left"


def _is_justified(block: dict[str, Any]) -> bool:
    lines = block.get("lines", [])
    if len(lines) < 3:
        return False
    x0, x1 = block["bbox"][0], block["bbox"][2]
    return all(abs(line["bbox"][0] - x0) < 2 and abs(line["bbox"][2] - x1) < 2 for line in lines[:-1])


def _text_node(block: dict[str, Any], body_size: float, left: float, right: float) -> BlockNode | None:
    inlines = _block_inlines(block)
    if not inlines:
        return None
    align = _align(fitz.Rect(block["bbox"]), left, right)
    if align == "left" and _is_justified(block):
        align = "justify"
    node = BlockNode(type="paragraph", style=ParagraphStyle(align=align), inlines=inlines)

    ratio = max(i.style.fontSizePt for i in inlines) / body_size
    if ratio >= 1.2 and len(block.get("lines", [])) <= 3:
        node.type = "heading"
        node.level = 1 if ratio >= 1.8 else 2 if ratio >= 1.45 else 3
    return node


def _table_node(table: Any) -> BlockNode | None:
    texts = table.extract()
    boxes = [row.cells for row in table.rows]
    if not texts:
        return None

    # Column centre and width come from the narrowest (unmerged) box of each column.
    columns: list[tuple[float, float] | None] = []
    for c in range(max(len(r) for r in texts)):
        found = [r[c] for r in boxes if c < len(r) and r[c] is not None]
        if found:
            box = min(found, key=lambda b: b[2] - b[0])
            columns.append(((box[0] + box[2]) / 2, box[2] - box[0]))
        else:
            columns.append(None)

    rows: list[TableRowNode] = []
    origins: list[tuple[fitz.Rect, int, int, TableCellNode]] = []
    for r, values in enumerate(texts):
        row = TableRowNode(isHeader=r == 0)
        row_boxes = boxes[r] if r < len(boxes) else []
        present = [b for b in row_boxes if b is not None]
        middle = (min(b[1] for b in present) + min(b[3] for b in present)) / 2 if present else None
        for c, value in enumerate(values):
            box = row_boxes[c] if c < len(row_boxes) else None
            if value is None and box is None:
                # A missing cell is covered by a merged cell to the left or above.
                covered = None
                if middle is not None and columns[c] is not None:
                    point = fitz.Point(columns[c][0], middle)
                    covered = next((o for o in reversed(origins) if o[0].contains(point)), None)
                if covered is not None:
                    _, first_row, first_col, cell = covered
                    cell.colSpan = max(cell.colSpan, c - first_col + 1)
                    cell.rowSpan = max(cell.rowSpan, r - first_row + 1)
                    continue
                if row.cells:
                    row.cells[-1].colSpan += 1
                    continue
            cell = TableCellNode(blocks=[BlockNode(inlines=[InlineNode(text=value)] if value else [])])
            row.cells.append(cell)
            if box is not None:
                origins.append((fitz.Rect(box), r, c, cell))
        rows.append(row)

    widths = ([round(col[1] * _PT_TO_MM, 2) for col in columns]
              if all(col is not None and col[1] > 0 for col in columns) else None)
    return BlockNode(type="table", rows=rows, colWidthsMm=widths)


def _image_data_uri(pdf: fitz.Document, xref: int) -> str | None:
    info = pdf.extract_image(xref)
    if not info or not info.get("image"):
        return None
    kind = _WEB_IMAGES.get(info.get("ext", ""))
    smask = info.get("smask", 0)
    data = info["image"]
    # Masked, CMYK and non-web formats are re-encoded so browsers render them correctly.
    if smask or kind is None or info.get("colorspace", 3) > 3:
        pix = fitz.Pixmap(pdf, xref)
        if pix.colorspace is not None and pix.colorspace.n > 3:
            pix = fitz.Pixmap(fitz.csRGB, pix)
        if smask:
            pix = fitz.Pixmap(pix, fitz.Pixmap(pdf, smask))
        data, kind = pix.tobytes("png"), "png"
    return f"data:image/{kind};base64,{base64.b64encode(data).decode('ascii')}"


def _image_nodes(pdf: fitz.Document, page: fitz.Page, left: float, right: float,
                 warnings: list[str]) -> list[tuple[fitz.Rect, BlockNode]]:
    found: list[tuple[fitz.Rect, BlockNode]] = []
    for xref in dict.fromkeys(image[0] for image in page.get_images(full=True)):
        try:
            rects = [r for r in page.get_image_rects(xref) if r.width >= 1 and r.height >= 1]
            src = _image_data_uri(pdf, xref) if rects else None
        except Exception:  # MuPDF raises various types for damaged image streams
            warnings.append(f"{page.number + 1}쪽의 이미지 하나를 읽지 못해 제외했습니다.")
            continue
        if src is None:
            continue
        for rect in rects:
            found.append((rect, BlockNode(type="image", src=src, align=_align(rect, left, right),
                                          widthMm=round(rect.width * _PT_TO_MM, 2),
                                          heightMm=round(rect.height * _PT_TO_MM, 2))))
    return found


def _page_setup(pdf: fitz.Document) -> PageSetup:
    if not pdf.page_count:
        return PageSetup()
    rect = pdf[0].rect
    return PageSetup(widthMm=round(rect.width * _PT_TO_MM, 1),
                     heightMm=round(rect.height * _PT_TO_MM, 1),
                     orientation="landscape" if rect.width > rect.height else "portrait")


def _body_size(layouts: list[list[dict[str, Any]]]) -> float:
    """Median font size over all characters, i.e. the size of the body text."""
    sizes = [span["size"]
             for blocks in layouts for block in blocks
             for line in block.get("lines", []) for span in line.get("spans", [])
             for _ in span.get("text", "").strip()]
    return median(sizes) if sizes else 10.5


def _extract(pdf: fitz.Document, warnings: list[str]) -> list[BlockNode]:
    layouts = [[b for b in page.get_text("dict", sort=True)["blocks"] if b.get("type") == 0]
               for page in pdf]
    body_size = _body_size(layouts)
    blocks: list[BlockNode] = []
    has_text = False

    for page, text_blocks in zip(pdf, layouts):
        if page.number:
            blocks.append(BlockNode(type="page_break"))
        has_text = has_text or bool(page.get_text().strip())

        # Assumes symmetric side margins, taken from the leftmost text.
        left = min((b["bbox"][0] for b in text_blocks), default=page.rect.width * 0.1)
        right = max([b["bbox"][2] for b in text_blocks] + [page.rect.width - left])

        elements: list[tuple[fitz.Rect, BlockNode]] = []
        table_rects: list[fitz.Rect] = []
        try:
            for table in page.find_tables().tables:
                node = _table_node(table)
                if node is not None:
                    rect = fitz.Rect(table.bbox)
                    table_rects.append(rect)
                    elements.append((rect, node))
        except Exception:  # table detection is heuristic; its text is still extracted below
            warnings.append(f"{page.number + 1}쪽의 표를 인식하지 못해 일반 텍스트로 가져왔습니다.")

        for block in text_blocks:
            rect = fitz.Rect(block["bbox"])
            center = fitz.Point((rect.x0 + rect.x1) / 2, (rect.y0 + rect.y1) / 2)
            if any(area.contains(center) for area in table_rects):
                continue
            node = _text_node(block, body_size, left, right)
            if node is not None:
                elements.append((rect, node))

        elements += _image_nodes(pdf, page, left, right, warnings)
        elements.sort(key=lambda item: (item[0].y0, item[0].x0))
        blocks.extend(node for _, node in elements)

    if not has_text:
        warnings.append("텍스트가 없는 PDF(스캔본 등)입니다. 글자는 편집할 수 없습니다.")
    return blocks


def _embedded_document(pdf: fitz.Document, warnings: list[str]) -> DDoocsDocument | None:
    if _SOURCE_NAME not in pdf.embfile_names():
        return None
    try:
        data = json.load(io.BytesIO(pdf.embfile_get(_SOURCE_NAME)))
        return DDoocsDocument.model_validate(data)
    except ValueError:
        warnings.append("내장된 원본 데이터가 손상되어 PDF 내용에서 다시 추출했습니다.")
        return None


def import_pdf(data: bytes, title: str = "제목 없는 문서") -> tuple[DDoocsDocument, list[str]]:
    warnings: list[str] = []
    with fitz.open(stream=data, filetype="pdf") as pdf:
        if pdf.needs_pass:
            raise ValueError("암호가 설정된 PDF는 가져올 수 없습니다.")

        doc = _embedded_document(pdf, warnings)
        if doc is not None:
            doc.metadata.sourceFormat = "pdf"
            return doc, warnings

        metadata = Metadata(title=title, author=(pdf.metadata or {}).get("author") or "",
                            sourceFormat="pdf")
        doc = DDoocsDocument(metadata=metadata, pageSetup=_page_setup(pdf),
                             blocks=_extract(pdf, warnings))
    return doc, warnings
