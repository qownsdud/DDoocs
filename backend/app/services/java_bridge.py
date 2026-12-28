"""Subprocess wrapper around the Java HWP/HWPX/DOC bridge."""
from __future__ import annotations

import json
import os
import subprocess
import tempfile
from pathlib import Path

from app.schema import BlockNode, DDoocsDocument

ROOT_DIR = Path(__file__).resolve().parents[3]
BRIDGE_DIR = Path(os.environ.get("DDOOCS_JAVA_BRIDGE_DIR") or ROOT_DIR / "java-bridge")
JAR_PATH = BRIDGE_DIR / "build" / "ddoocs-bridge.jar"
if (BRIDGE_DIR / "ddoocs-bridge.jar").is_file():
    # Flat layout used by the packaged desktop app.
    JAR_PATH = BRIDGE_DIR / "ddoocs-bridge.jar"
LIB_DIR = BRIDGE_DIR / "lib"
MAIN_CLASS = "com.ddoocs.bridge.Main"


def run_bridge(command: str, input_path: Path, output_path: Path, timeout: int = 60) -> None:
    classpath = os.pathsep.join([str(JAR_PATH), str(LIB_DIR / "*")])
    args = [
        "java", "-Dfile.encoding=UTF-8", "-cp", classpath, MAIN_CLASS,
        command, str(input_path), str(output_path),
    ]
    try:
        result = subprocess.run(args, capture_output=True, timeout=timeout, check=False)
    except FileNotFoundError as exc:
        raise RuntimeError("Java runtime not found on PATH") from exc
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(f"Java bridge '{command}' timed out after {timeout}s") from exc

    stderr = result.stderr.decode("utf-8", errors="replace").strip()
    if result.returncode != 0:
        raise RuntimeError(f"Java bridge '{command}' failed (exit {result.returncode}): {stderr}")
    if not Path(output_path).is_file():
        raise RuntimeError(f"Java bridge '{command}' produced no output: {stderr}")


def _is_blank_paragraph(block: BlockNode) -> bool:
    return block.type == "paragraph" and all(
        inline.type == "text" and not inline.text.strip() for inline in block.inlines
    )


def _import(command: str, suffix: str, data: bytes, strip_section_paragraph: bool) -> DDoocsDocument:
    with tempfile.TemporaryDirectory() as tmp:
        source = Path(tmp) / f"input{suffix}"
        target = Path(tmp) / "output.json"
        source.write_bytes(data)
        run_bridge(command, source, target)
        doc = DDoocsDocument.model_validate(json.loads(target.read_text(encoding="utf-8")))

    # HWP/HWPX keep section controls in a leading empty paragraph.
    if strip_section_paragraph and len(doc.blocks) > 1 and _is_blank_paragraph(doc.blocks[0]):
        del doc.blocks[0]
    return doc


def _export(command: str, suffix: str, doc: DDoocsDocument) -> bytes:
    with tempfile.TemporaryDirectory() as tmp:
        source = Path(tmp) / "input.json"
        target = Path(tmp) / f"output{suffix}"
        source.write_text(json.dumps(doc.to_json_dict(), ensure_ascii=False), encoding="utf-8")
        run_bridge(command, source, target)
        return target.read_bytes()


def import_hwp(data: bytes) -> DDoocsDocument:
    return _import("import-hwp", ".hwp", data, strip_section_paragraph=True)


def export_hwp(doc: DDoocsDocument) -> bytes:
    return _export("export-hwp", ".hwp", doc)


def import_hwpx(data: bytes) -> DDoocsDocument:
    return _import("import-hwpx", ".hwpx", data, strip_section_paragraph=True)


def export_hwpx(doc: DDoocsDocument) -> bytes:
    return _export("export-hwpx", ".hwpx", doc)


def import_doc_binary(data: bytes) -> DDoocsDocument:
    return _import("import-doc", ".doc", data, strip_section_paragraph=False)
