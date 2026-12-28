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
from app.services import dispatcher, pdf_codec  # noqa: E402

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
