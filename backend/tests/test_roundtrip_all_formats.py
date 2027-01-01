"""6대 포맷(html/pdf/doc/docx/hwp/hwpx) 전수 라운드트립 테스트."""
from __future__ import annotations

import base64
import re
import shutil
import struct
import sys
import tempfile
import zlib
from collections.abc import Iterator
from pathlib import Path

import fitz
import pytest
from fastapi.testclient import TestClient

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from app.main import WORKSPACE_ROOT, app  # noqa: E402
from app.schema import (  # noqa: E402
    BlockNode, DDoocsDocument, InlineNode, Metadata, PageSetup, ParagraphStyle,
    TableCellNode, TableRowNode, TextStyle,
)
from app.services import dispatcher, html_codec, pdf_codec  # noqa: E402

FORMATS = ["html", "pdf", "doc", "docx", "hwp", "hwpx"]
TITLE = "DDoocs 통합 문서 테스트"
MAGIC = {
    "hwp": b"\xd0\xcf\x11\xe0",
    "hwpx": b"PK\x03\x04",
    "docx": b"PK\x03\x04",
    "pdf": b"%PDF-",
    "doc": b"{\\rtf1",
}


def _png_data_uri(size: int = 16) -> str:
    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data))

    scanlines = (b"\x00" + b"\x25\x63\xeb" * size) * size  # filter byte + RGB pixels
    png = (b"\x89PNG\r\n\x1a\n"
           + chunk(b"IHDR", struct.pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0))
           + chunk(b"IDAT", zlib.compress(scanlines))
           + chunk(b"IEND", b""))
    return "data:image/png;base64," + base64.b64encode(png).decode("ascii")


def _cell(text: str, **kwargs) -> TableCellNode:
    return TableCellNode(blocks=[BlockNode(inlines=[InlineNode(text=text)])], **kwargs)


@pytest.fixture
def sample_document() -> DDoocsDocument:
    spacing = {"letterSpacingPct": -5, "charScalePct": 92}
    return DDoocsDocument(
        metadata=Metadata(title=TITLE),
        pageSetup=PageSetup(
            paperSize="A4", orientation="portrait", marginTopMm=20, marginBottomMm=15,
            marginLeftMm=20, marginRightMm=20, headerText="DDoocs 머리말",
            footerText="DDoocs 꼬리말",
        ),
        blocks=[
            BlockNode(
                type="heading", level=1, style=ParagraphStyle(align="center"),
                inlines=[InlineNode(text=TITLE, style=TextStyle(
                    bold=True, color="#1e3a8a", fontSizePt=18, **spacing))],
            ),
            BlockNode(
                type="paragraph", style=ParagraphStyle(align="justify", lineHeight=180),
                inlines=[
                    InlineNode(text="가나다라마바사 자간장평 ", style=TextStyle(
                        italic=True, underline=True, highlight="#fef08a", **spacing)),
                    InlineNode(text="굵은빨강", style=TextStyle(
                        bold=True, strikethrough=True, color="#dc2626")),
                ],
            ),
            BlockNode(
                type="table", colWidthsMm=[80, 90],
                rows=[
                    TableRowNode(isHeader=True, cells=[
                        _cell("병합 헤더 셀", colSpan=2, backgroundColor="#dbeafe")]),
                    TableRowNode(cells=[_cell("항목 A"), _cell("1,234,567")]),
                ],
            ),
            BlockNode(type="image", src=_png_data_uri(), widthMm=20, heightMm=20, align="center"),
        ],
    )


def _walk(blocks: list[BlockNode]) -> Iterator[BlockNode]:
    """모든 블록을 표 셀 내부까지 순회한다."""
    for block in blocks:
        yield block
        for row in block.rows or []:
            for cell in row.cells:
                yield from _walk(cell.blocks)


def _text(blocks: list[BlockNode]) -> str:
    return "\n".join("".join(i.text for i in block.inlines) for block in _walk(blocks))


@pytest.mark.parametrize("fmt", FORMATS)
def test_magic_bytes(sample_document: DDoocsDocument, fmt: str) -> None:
    data, _, ext = dispatcher.export_document(sample_document, fmt)

    assert ext == f".{fmt}"
    if fmt == "html":
        head = data[:512].lower()
        assert b"<!doctype html>" in head or b"<html" in head
    else:
        assert data.startswith(MAGIC[fmt])


@pytest.mark.parametrize("fmt", FORMATS)
def test_roundtrip(sample_document: DDoocsDocument, fmt: str) -> None:
    data, _, ext = dispatcher.export_document(sample_document, fmt)
    response = dispatcher.import_document(data, f"roundtrip{ext}")
    blocks = response.document.blocks

    assert response.originalFormat == fmt

    text = _text(blocks)
    for expected in (TITLE, "가나다라마바사", "굵은빨강"):
        assert expected in text

    run = next(i for block in _walk(blocks) for i in block.inlines if "가나다라마바사" in i.text)
    assert run.style.letterSpacingPct == pytest.approx(-5, abs=1.5)
    assert run.style.charScalePct == pytest.approx(92, abs=2)

    table = next((b for b in blocks if b.type == "table"), None)
    assert table is not None and table.rows
    assert table.rows[0].cells[0].colSpan == 2
    table_text = _text([table])
    for expected in ("병합 헤더 셀", "항목 A", "1,234,567"):
        assert expected in table_text

    images = [b for b in _walk(blocks) if b.type == "image"]
    assert images
    assert (images[0].src or "").startswith("data:image/")


def test_foreign_pdf_without_embedded_source(sample_document: DDoocsDocument) -> None:
    exported = pdf_codec.export_pdf(sample_document)
    with fitz.open(stream=exported, filetype="pdf") as pdf:
        pdf.embfile_del("ddoocs-source.json")
        stripped = pdf.tobytes(garbage=3, deflate=True)

    with fitz.open(stream=stripped, filetype="pdf") as pdf:
        assert "ddoocs-source.json" not in pdf.embfile_names()
        raw_text = "".join(page.get_text() for page in pdf)
        assert any(page.get_fonts() for page in pdf)
    # 한글 글꼴이 정상 포함되어야 한글이 다시 추출된다.
    assert re.search(r"[가-힣]", raw_text)

    doc, warnings = pdf_codec.import_pdf(stripped)

    assert isinstance(warnings, list)
    assert doc.metadata.sourceFormat == "pdf"
    assert doc.blocks
    text = _text(doc.blocks)
    assert text.strip()
    assert "DDoocs" in text or "1,234,567" in text


# ====================================================================== API

@pytest.fixture(scope="module")
def client() -> Iterator[TestClient]:
    with TestClient(app) as test_client:
        yield test_client


def test_api_health(client: TestClient) -> None:
    response = client.get("/api/health")

    assert response.status_code == 200
    assert response.json()["javaBridge"] is True


@pytest.mark.parametrize("fmt", FORMATS)
def test_api_export(client: TestClient, sample_document: DDoocsDocument, fmt: str) -> None:
    response = client.post(
        "/api/documents/export",
        json={"document": sample_document.to_json_dict(), "format": fmt},
    )

    assert response.status_code == 200, response.text
    assert f".{fmt}" in response.headers["Content-Disposition"]
    assert response.content


@pytest.mark.parametrize("fmt", ["hwpx", "docx"])
def test_api_import(client: TestClient, sample_document: DDoocsDocument, fmt: str) -> None:
    data, mime, ext = dispatcher.export_document(sample_document, fmt)

    response = client.post("/api/documents/import", files={"file": (f"upload{ext}", data, mime)})

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["originalFormat"] == fmt
    text = _text(DDoocsDocument.model_validate(body["document"]).blocks)
    for expected in (TITLE, "가나다라마바사", "굵은빨강", "1,234,567"):
        assert expected in text


def test_api_workspace_save_and_open(client: TestClient, sample_document: DDoocsDocument) -> None:
    work = Path(tempfile.mkdtemp(prefix="pytest-workspace-", dir=WORKSPACE_ROOT))
    try:
        relative = (work / "saved.hwpx").relative_to(WORKSPACE_ROOT).as_posix()
        saved = client.post("/api/workspace/save", json={
            "path": relative, "format": "hwpx", "document": sample_document.to_json_dict(),
        })
        assert saved.status_code == 200, saved.text
        assert saved.json()["savedPath"] == relative
        assert (work / "saved.hwpx").stat().st_size == saved.json()["size"]

        opened = client.post("/api/workspace/open", json={"path": relative})
        assert opened.status_code == 200, opened.text
        document = DDoocsDocument.model_validate(opened.json()["document"])
        assert TITLE in _text(document.blocks)
    finally:
        shutil.rmtree(work, ignore_errors=True)


def test_api_workspace_rejects_path_traversal(
    client: TestClient, sample_document: DDoocsDocument,
) -> None:
    escape_path = "../../etc/passwd"

    opened = client.post("/api/workspace/open", json={"path": escape_path})
    saved = client.post("/api/workspace/save", json={
        "path": escape_path, "format": "html", "document": sample_document.to_json_dict(),
    })

    assert opened.status_code == 400
    assert saved.status_code == 400


def test_foreign_cv_html_preserves_css_flex_header_and_borders() -> None:
    from app.services.html_codec import import_html

    cv_html = """<!DOCTYPE html>
<html lang="ko">
<head>
<meta charset="utf-8">
<style>
  @page { size: A4; margin: 14mm 16mm; }
  body { font-family: "Noto Sans KR", sans-serif; color: #222; line-height: 1.5; }
  .header {
    display: flex;
    justify-content: space-between;
    align-items: flex-end;
    border-bottom: 2px solid #222;
    padding-bottom: 8px;
    margin-bottom: 12px;
  }
  .name { font-size: 20px; font-weight: 700; color: #111827; }
  .contact { font-size: 9.5pt; color: #475569; }
  h2 { font-size: 12pt; font-weight: 700; border-bottom: 1px solid #333; margin: 12px 0 6px; }
  .loc { font-style: italic; color: #64748b; }
</style>
</head>
<body>
  <div class="header">
    <div class="left">
      <div class="name">홍길동 Hong Gil Dong</div>
      <div>연구 인턴 지원서</div>
    </div>
    <div class="contact">
      <div>Seoul, Korea</div>
      <div>Tel: 010-1234-5678</div>
    </div>
  </div>
  <h2>관심 연구 분야</h2>
  <p>로봇 매니퓰레이션 및 강화학습</p>
  <div class="loc">Donam-dong, Seongbuk-gu, Seoul</div>
</body>
</html>"""

    doc = import_html(cv_html, title="CV 테스트")
    assert doc.pageSetup.marginTopMm == pytest.approx(14.0, abs=0.2)
    assert doc.pageSetup.marginLeftMm == pytest.approx(16.0, abs=0.2)

    # Flex header converted into a 2-column borderless table with bottom border & right-aligned contact cell.
    tables = [b for b in doc.blocks if b.type == "table"]
    assert len(tables) == 1
    row = tables[0].rows[0]
    assert len(row.cells) == 2
    assert row.cells[0].borderLeft.style == "none"
    assert row.cells[0].borderBottom.style == "solid"
    assert row.cells[0].borderBottom.color == "#222222"
    assert row.cells[1].blocks[0].style.align == "right"
    assert "홍길동" in _text(row.cells[0].blocks)
    assert "010-1234-5678" in _text(row.cells[1].blocks)

    # Section heading kept its stylesheet border-bottom.
    headings = [b for b in doc.blocks if b.type == "heading"]
    assert headings and headings[0].style.borderBottomColor == "#333333"
    assert headings[0].style.borderBottomWidthPt == pytest.approx(0.75, abs=0.1)

    # Stylesheet italic + muted gray applied to .loc.
    loc_blocks = [b for b in doc.blocks if "Seongbuk-gu" in _text([b])]
    assert loc_blocks
    loc_style = loc_blocks[0].inlines[0].style
    assert loc_style.italic is True
    assert loc_style.color == "#64748b"


# ====================================================================== print

def test_pdf_export_wraps_long_korean_and_page_break() -> None:
    def paragraph(text: str) -> BlockNode:
        return BlockNode(type="paragraph", inlines=[InlineNode(text=text)])

    doc = DDoocsDocument(blocks=[
        paragraph("자동 줄바꿈을 확인하는 긴 한글 문단입니다. " * 20),
        paragraph("ㅂ" * 120),
        BlockNode(type="page_break"),
        paragraph("두번째쪽문단"),
    ])

    with fitz.open(stream=pdf_codec.export_pdf(doc), filetype="pdf") as pdf:
        assert pdf.page_count >= 2
        for page in pdf:
            for block in page.get_text("dict")["blocks"]:
                for line in block.get("lines", []):
                    assert line["bbox"][2] <= page.rect.width
        assert "두번째쪽문단" in pdf[1].get_text()
        assert pdf[0].get_text().count("ㅂ") == 120


def test_api_render_html_for_print(client: TestClient, sample_document: DDoocsDocument) -> None:
    response = client.post("/api/documents/render-html", json=sample_document.to_json_dict())

    assert response.status_code == 200, response.text
    assert response.headers["content-type"].startswith("text/html")
    for expected in ("@page", "overflow-wrap:anywhere", "del[data-change-id]"):
        assert expected in response.text


@pytest.mark.parametrize("original", ["/usr/lib/original", None])
def test_chrome_env_strips_pyinstaller_ld_library_path(
    monkeypatch: pytest.MonkeyPatch, original: str | None,
) -> None:
    monkeypatch.setattr(sys, "frozen", True, raising=False)
    monkeypatch.setenv("LD_LIBRARY_PATH", "/tmp/_MEI123")
    if original is None:
        monkeypatch.delenv("LD_LIBRARY_PATH_ORIG", raising=False)
    else:
        monkeypatch.setenv("LD_LIBRARY_PATH_ORIG", original)

    assert pdf_codec._chrome_env().get("LD_LIBRARY_PATH") == original


# ====================================================================== rawHtml

def test_foreign_html_preserves_raw_html_while_own_omits_it() -> None:
    foreign = """<!DOCTYPE html>
<html lang="ko">
<head><meta charset="utf-8"><style>.page { width: 210mm; } .hdr { display: flex; }</style></head>
<body><div class="page"><div class="hdr">원본 CV</div></div></body>
</html>"""

    doc = html_codec.import_html(foreign)

    assert doc.rawHtml is not None
    for expected in (".page { width: 210mm; }", "display: flex", "원본 CV"):
        assert expected in doc.rawHtml

    own = DDoocsDocument(blocks=[BlockNode(type="paragraph", inlines=[InlineNode(text="자체 문서")])])
    reimported = html_codec.import_html(html_codec.export_html(own))

    assert reimported.rawHtml is None


def test_raw_html_export_html_pdf_docx_hwpx() -> None:
    foreign = """<!DOCTYPE html>
<html lang="ko">
<head><meta charset="utf-8">
<style>body { color: #112233; } .box { border: 1px solid red; }</style></head>
<body>
<script>alert(1)</script>
<div class="box">수정된 내용 12345</div>
<img src="https://example.com/pixel.png" onerror="alert(2)">
</body>
</html>"""
    edited = "편집 완료 98765"

    doc = html_codec.import_html(foreign)
    assert doc.rawHtml is not None
    doc.rawHtml = doc.rawHtml.replace("수정된 내용 12345", edited)

    data, _, _ = dispatcher.export_document(doc, "html")
    html = data.decode("utf-8")
    assert html == doc.rawHtml
    assert ".box { border: 1px solid red; }" in html
    assert edited in html

    data, _, _ = dispatcher.export_document(doc, "pdf")
    with fitz.open(stream=data, filetype="pdf") as pdf:
        assert edited in "".join(page.get_text() for page in pdf)
        assert "ddoocs-source.json" in pdf.embfile_names()

    for fmt in ("docx", "hwpx"):
        data, _, _ = dispatcher.export_document(doc, fmt)
        imported = dispatcher.import_document(data, f"out.{fmt}").document
        assert edited in _text(imported.blocks), fmt


def test_sanitize_raw_html_for_print_strips_scripts_and_headless_ssrf() -> None:
    raw = """<!DOCTYPE html>
<html>
<head>
<link rel="stylesheet" href="https://evil.example/a.css">
<style>@import url("https://evil.example/b.css"); .page { width: 210mm; }</style>
</head>
<body>
<script>alert(1)</script>
<div onclick="steal()">본문</div>
<a href="javascript:alert(2)">링크</a>
<img src="file:///etc/passwd">
<img src="https://evil.example/x.png">
<img src="data:image/png;base64,iVBORw0KGgo=">
</body>
</html>"""

    html = html_codec.sanitize_raw_html_for_print(raw, for_headless_pdf=True)

    lowered = html.lower()
    for forbidden in ("<script", "alert(", "onclick", "steal()", "javascript:", "<link",
                      "@import", "file:", "evil.example"):
        assert forbidden not in lowered, forbidden
    assert "data:image/png;base64,iVBORw0KGgo=" in html
    assert ".page { width: 210mm; }" in html
    assert lowered.startswith("<!doctype html>")


def test_sanitize_csp_refresh_svg_mxss_and_charset() -> None:
    raw = ('<html><head><meta http-equiv="Refresh" content="0;url=https://evil.example">'
           '</head><body><svg><style><img src=x onerror=alert(1)></style></svg></body></html>')

    for headless in (True, False):
        html = html_codec.sanitize_raw_html_for_print(raw, for_headless_pdf=headless)
        assert 'http-equiv="Content-Security-Policy"' in html
        assert "default-src 'none'" in html
        assert "evil.example" not in html
        assert "<img" not in html

    legacy = ('<meta charset="euc-kr"><meta http-equiv="Content-Type" '
              'content="text/html; charset=CP949"><p>charset=euc-kr</p>')
    assert html_codec.normalize_html_charset_utf8(legacy) == (
        '<meta charset="utf-8"><meta http-equiv="Content-Type" '
        'content="text/html; charset=utf-8"><p>charset=euc-kr</p>')


def test_api_render_raw_html_and_parse_html(client: TestClient) -> None:
    document = DDoocsDocument(
        rawHtml="<style>.cv-header{display:flex;}</style><script>bad()</script><p>미리보기</p>",
    )

    rendered = client.post("/api/documents/render-html", json=document.to_json_dict())

    assert rendered.status_code == 200, rendered.text
    assert ".cv-header{display:flex;}" in rendered.text
    assert "미리보기" in rendered.text
    assert "<script" not in rendered.text
    assert "bad()" not in rendered.text

    parsed = client.post("/api/documents/parse-html", json={
        "html": "<html><body><h1>제목</h1><p>본문</p></body></html>", "title": "변환됨",
    })

    assert parsed.status_code == 200, parsed.text
    body = parsed.json()
    assert body.get("rawHtml") is None
    assert body["metadata"]["title"] == "변환됨"
    text = _text(DDoocsDocument.model_validate(body).blocks)
    assert "제목" in text
    assert "본문" in text
