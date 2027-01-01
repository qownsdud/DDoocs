"""DDoocs Studio API server."""
from __future__ import annotations

import hmac
import logging
import os
import re
import shutil
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import quote

from fastapi import Depends, FastAPI, File, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel
from starlette.middleware.trustedhost import TrustedHostMiddleware

from app.schema import DDoocsDocument, ExportRequest, ImportResponse, ParseHtmlRequest
from app.services import dispatcher, html_codec, java_bridge

logger = logging.getLogger(__name__)

WORKSPACE_ROOT = Path(
    os.environ.get("DDOOCS_WORKSPACE_DIR") or Path(__file__).resolve().parents[2]
).resolve()
FRONTEND_DIST = Path(
    os.environ.get("DDOOCS_FRONTEND_DIST") or (WORKSPACE_ROOT / "frontend" / "dist")
).resolve()
EXCLUDED_DIRS = {"node_modules", ".git", ".venv", "build", "dist"}
EXCLUDED_PATHS = {WORKSPACE_ROOT / "java-bridge" / "lib"}
PROTECTED_SAVE_DIRS = tuple(
    WORKSPACE_ROOT / part for part in ("frontend/dist", "frontend/src", "backend/app", "java-bridge")
)
MAX_UPLOAD_BYTES = 50 * 1024 * 1024

app = FastAPI(title="DDoocs Studio API")
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"^https?://(127\.0\.0\.1|localhost)(:\d+)?$",
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["Content-Disposition"],
)
# Rejects foreign Host headers (DNS rebinding).
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost", "testserver"])


class OpenRequest(BaseModel):
    path: str


class SaveRequest(BaseModel):
    path: str
    format: str
    document: DDoocsDocument


def _verify_desktop_request(request: Request) -> None:
    """Allow arbitrary-path access only to the desktop shell that holds the token."""
    token = os.environ.get("DDOOCS_AUTH_TOKEN")
    if os.environ.get("DDOOCS_DESKTOP_MODE") != "1" or not token:
        raise HTTPException(status_code=403, detail="데스크톱 모드에서만 사용할 수 있습니다.")
    supplied = request.headers.get("X-DDoocs-Token") or ""
    # Compare bytes: compare_digest rejects non-ASCII str.
    if not hmac.compare_digest(supplied.encode("utf-8"), token.encode("utf-8")):
        raise HTTPException(status_code=401, detail="인증 토큰이 올바르지 않습니다.")


@contextmanager
def _http_errors() -> Iterator[None]:
    """Map codec/filesystem failures to JSON error responses."""
    try:
        yield
    except HTTPException:
        raise
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except Exception as exc:
        logger.exception("Request failed")
        raise HTTPException(status_code=500, detail=str(exc) or type(exc).__name__) from exc


def _resolve_workspace_path(raw_path: str) -> Path:
    try:
        resolved = (WORKSPACE_ROOT / raw_path).resolve()
        resolved.relative_to(WORKSPACE_ROOT)
    except (ValueError, OSError, RuntimeError) as exc:
        raise HTTPException(status_code=400, detail="작업 공간 밖의 경로는 사용할 수 없습니다.") from exc
    return resolved


@app.get("/api/health")
def health() -> dict:
    return {
        "status": "ok",
        "formats": ["html", "pdf", "doc", "docx", "hwp", "hwpx"],
        "javaBridge": java_bridge.JAR_PATH.is_file(),
        "chrome": bool(shutil.which("google-chrome") or shutil.which("chromium")),
        "desktopMode": os.environ.get("DDOOCS_DESKTOP_MODE") == "1",
    }


@app.post("/api/documents/import", response_model=ImportResponse)
def import_upload(file: UploadFile = File(...)) -> ImportResponse:
    with _http_errors():
        data = file.file.read(MAX_UPLOAD_BYTES + 1)
        if len(data) > MAX_UPLOAD_BYTES:
            raise HTTPException(status_code=413, detail="업로드 파일은 50MB를 넘을 수 없습니다.")
        return dispatcher.import_document(data, file.filename or "")


@app.post("/api/documents/export")
def export_download(req: ExportRequest) -> Response:
    with _http_errors():
        data, mime, ext = dispatcher.export_document(req.document, req.format)

    name = req.filename or req.document.metadata.title
    name = re.sub(r'[\x00-\x1f\x7f/\\:*?"<>|]', "_", name).strip() or "document"
    safe_name = name if name.lower().endswith(ext) else f"{name}{ext}"
    disposition = (
        f"attachment; filename=\"document{ext}\"; "
        f"filename*=UTF-8''{quote(safe_name, safe='', errors='replace')}"
    )
    return Response(content=data, media_type=mime, headers={"Content-Disposition": disposition})


@app.post("/api/documents/render-html")
def render_html(doc: DDoocsDocument) -> HTMLResponse:
    with _http_errors():
        if doc.rawHtml is not None:
            return HTMLResponse(content=html_codec.sanitize_raw_html_for_print(
                doc.rawHtml, for_headless_pdf=False))
        return HTMLResponse(content=html_codec.export_html(doc, for_print=True))


@app.post("/api/documents/parse-html", response_model=DDoocsDocument)
def parse_html(req: ParseHtmlRequest) -> DDoocsDocument:
    with _http_errors():
        return html_codec.import_html(req.html, title=req.title, preserve_raw=False)


@app.get("/api/workspace/files")
def list_workspace_files() -> dict:
    files = []
    # os.walk does not follow directory symlinks, so the scan stays inside the root.
    for current, dirs, names in os.walk(WORKSPACE_ROOT):
        base = Path(current)
        dirs[:] = sorted(
            d for d in dirs if d not in EXCLUDED_DIRS and base / d not in EXCLUDED_PATHS
        )
        for name in sorted(names):
            path = base / name
            ext = path.suffix.lower()
            if ext not in dispatcher.SUPPORTED_EXTENSIONS:
                continue
            try:
                if not path.resolve().is_relative_to(WORKSPACE_ROOT) or not path.is_file():
                    continue
                stat = path.stat()
            except (OSError, RuntimeError):
                continue
            files.append({
                "name": name,
                "path": path.relative_to(WORKSPACE_ROOT).as_posix(),
                "size": stat.st_size,
                "format": "html" if ext == ".htm" else ext[1:],
                "modifiedAt": datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc).isoformat(),
            })
    return {"root": str(WORKSPACE_ROOT), "files": files}


@app.post("/api/workspace/open", response_model=ImportResponse)
def open_workspace_file(req: OpenRequest) -> ImportResponse:
    with _http_errors():
        path = _resolve_workspace_path(req.path)
        if not path.is_file():
            raise HTTPException(status_code=404, detail=f"파일을 찾을 수 없습니다: {req.path}")
        return dispatcher.import_document(path.read_bytes(), path.name)


@app.post("/api/workspace/save")
def save_workspace_file(req: SaveRequest) -> dict:
    with _http_errors():
        fmt = req.format.lower()
        if fmt == "htm":
            fmt = "html"
        if fmt not in dispatcher.FORMAT_META:
            raise ValueError(f"지원하지 않는 파일 형식입니다: {req.format}")

        path = _resolve_workspace_path(req.path)
        if path.suffix.lower() not in dispatcher.SUPPORTED_EXTENSIONS:
            ext = dispatcher.FORMAT_META[fmt][1]
            # Re-validate: appending to the root itself would point outside of it.
            path = _resolve_workspace_path(str(path.with_name(path.name + ext)))
        if any(path.is_relative_to(d) for d in PROTECTED_SAVE_DIRS):
            raise ValueError(f"보호된 디렉터리에는 저장할 수 없습니다: {req.path}")
        if path.is_dir():
            raise ValueError(f"디렉터리에는 저장할 수 없습니다: {req.path}")

        data, _, _ = dispatcher.export_document(req.document, fmt)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return {
            "savedPath": path.relative_to(WORKSPACE_ROOT).as_posix(),
            "size": len(data),
            "format": fmt,
        }


@app.post(
    "/api/desktop/open-path",
    response_model=ImportResponse,
    dependencies=[Depends(_verify_desktop_request)],
)
def open_desktop_path(req: OpenRequest) -> ImportResponse:
    with _http_errors():
        path = Path(req.path)
        if not path.is_file():
            raise HTTPException(status_code=404, detail=f"파일을 찾을 수 없습니다: {req.path}")
        if path.suffix.lower() not in dispatcher.SUPPORTED_EXTENSIONS:
            raise ValueError(f"지원하지 않는 파일 형식입니다: {path.suffix}")
        return dispatcher.import_document(path.read_bytes(), path.name)


@app.post("/api/desktop/save-path", dependencies=[Depends(_verify_desktop_request)])
def save_desktop_path(req: SaveRequest) -> dict:
    with _http_errors():
        fmt = req.format.lower()
        if fmt == "htm":
            fmt = "html"
        if fmt not in dispatcher.FORMAT_META:
            raise ValueError(f"지원하지 않는 파일 형식입니다: {req.format}")

        target = Path(req.path)
        if target.suffix.lower() not in dispatcher.SUPPORTED_EXTENSIONS:
            target = target.with_name(target.name + dispatcher.FORMAT_META[fmt][1])
        if target.is_dir():
            raise ValueError(f"디렉터리에는 저장할 수 없습니다: {req.path}")

        data, _, _ = dispatcher.export_document(req.document, fmt)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        return {"savedPath": str(target), "size": len(data), "format": fmt}


if FRONTEND_DIST.is_dir():
    if (FRONTEND_DIST / "assets").is_dir():
        app.mount("/assets", StaticFiles(directory=FRONTEND_DIST / "assets"), name="assets")

    @app.get("/{full_path:path}", include_in_schema=False)
    def spa(full_path: str) -> FileResponse:
        if full_path == "api" or full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="Not Found")
        root = FRONTEND_DIST.resolve()
        try:
            candidate = (root / full_path).resolve()
            if candidate.is_relative_to(root) and candidate.is_file():
                return FileResponse(candidate)
        except (ValueError, OSError, RuntimeError):
            pass
        return FileResponse(root / "index.html")
