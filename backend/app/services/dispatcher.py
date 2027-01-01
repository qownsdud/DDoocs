"""Format detection and routing between the codecs and the Java bridge."""
from __future__ import annotations

import base64
import io
import zipfile
from pathlib import Path

from app.schema import DDoocsDocument, ImportResponse, Metadata
from app.services import doc_codec, docx_codec, html_codec, java_bridge, pdf_codec

SUPPORTED_EXTENSIONS = {".html", ".htm", ".pdf", ".doc", ".docx", ".hwp", ".hwpx"}

FORMAT_META: dict[str, tuple[str, str]] = {
    "html": ("text/html; charset=utf-8", ".html"),
    "pdf": ("application/pdf", ".pdf"),
    "doc": ("application/msword", ".doc"),
    "docx": ("application/vnd.openxmlformats-officedocument.wordprocessingml.document", ".docx"),
    "hwp": ("application/x-hwp", ".hwp"),
    "hwpx": ("application/hwp+zip", ".hwpx"),
}

_DEFAULT_TITLE = Metadata().title
_OLE2_PREFIX = b"\xd0\xcf\x11\xe0"


def _is_hwpx_package(data: bytes) -> bool:
    if not data.startswith(b"PK\x03\x04"):
        return False
    try:
        with zipfile.ZipFile(io.BytesIO(data)) as archive:
            return "Contents/header.xml" in archive.namelist()
    except zipfile.BadZipFile:
        return False


def import_document(data: bytes, filename: str) -> ImportResponse:
    ext = Path(filename).suffix.lower()
    title = Path(filename).stem or _DEFAULT_TITLE
    warnings: list[str] = []
    pdf_b64: str | None = None

    # Magic bytes win over the extension where they are unambiguous.
    if data.startswith(b"%PDF-") or ext == ".pdf":
        fmt = "pdf"
        doc, warnings = pdf_codec.import_pdf(data, title)
        pdf_b64 = base64.b64encode(data).decode("ascii")
    elif ext == ".hwp" and data.startswith(_OLE2_PREFIX):
        fmt = "hwp"
        doc = java_bridge.import_hwp(data)
    elif ext == ".hwpx" or _is_hwpx_package(data):
        fmt = "hwpx"
        doc = java_bridge.import_hwpx(data)
    elif ext == ".hwp":
        fmt = "hwp"
        doc = java_bridge.import_hwp(data)
    elif ext == ".docx":
        fmt = "docx"
        doc = docx_codec.import_docx(data, title)
    elif ext == ".doc":
        fmt = "doc"
        doc = doc_codec.import_doc(data, title)
    elif ext in (".html", ".htm"):
        fmt = "html"
        doc = html_codec.import_html(data, title)
    else:
        raise ValueError(f"지원하지 않는 파일 형식입니다: {ext}")

    if filename and doc.metadata.title in ("", _DEFAULT_TITLE):
        doc.metadata.title = title

    return ImportResponse(
        document=doc, originalFormat=fmt, warnings=warnings, originalPdfBase64=pdf_b64,
    )


def export_document(doc: DDoocsDocument, fmt: str) -> tuple[bytes, str, str]:
    fmt = fmt.lower()
    if fmt == "htm":
        fmt = "html"

    # Office codecs only read blocks, so they are rebuilt from the (possibly edited) raw HTML.
    if doc.rawHtml is not None and fmt in ("docx", "doc", "hwp", "hwpx"):
        effective = html_codec.import_html(doc.rawHtml, title=doc.metadata.title, preserve_raw=False)
        effective.metadata.title = doc.metadata.title
        effective.comments = doc.comments
        effective.pageSetup = doc.pageSetup
        if doc.metadata.author:
            effective.metadata.author = doc.metadata.author
        doc = effective

    if fmt == "html":
        # A source declaring EUC-KR/CP949 must not keep that label on UTF-8 bytes.
        html = (html_codec.normalize_html_charset_utf8(doc.rawHtml) if doc.rawHtml is not None
                else html_codec.export_html(doc))
        data = html.encode("utf-8")
    elif fmt == "pdf":
        data = pdf_codec.export_pdf(doc)
    elif fmt == "docx":
        data = docx_codec.export_docx(doc)
    elif fmt == "doc":
        data = doc_codec.export_doc(doc)
    elif fmt == "hwp":
        data = java_bridge.export_hwp(doc)
    elif fmt == "hwpx":
        data = java_bridge.export_hwpx(doc)
    else:
        raise ValueError(f"지원하지 않는 파일 형식입니다: {fmt}")

    mime_type, ext = FORMAT_META[fmt]
    return data, mime_type, ext
