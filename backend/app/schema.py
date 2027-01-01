"""SSOT document AST. Field names mirror DocAst.java (camelCase JSON contract)."""
from __future__ import annotations

import uuid
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator


def _new_id() -> str:
    return str(uuid.uuid4())


class DocModel(BaseModel):
    def to_json_dict(self) -> dict[str, Any]:
        """JSON-ready dict without null fields (Gson keeps its own defaults for them)."""
        return self.model_dump(mode="json", exclude_none=True)


class BorderSpec(DocModel):
    style: Literal["solid", "double", "dashed", "dotted", "none"] = "solid"
    widthPt: float = 0.5
    color: str = "#334155"


class TextStyle(DocModel):
    fontFamily: str = "Noto Sans KR"
    fontSizePt: float = 10.5
    bold: bool = False
    italic: bool = False
    underline: bool = False
    strikethrough: bool = False
    superscript: bool = False
    subscript: bool = False
    color: str | None = "#1f2937"
    highlight: str | None = None
    letterSpacingPct: float = 0.0
    charScalePct: float = 100.0
    link: str | None = None
    commentId: str | None = None
    changeType: Literal["insert", "delete"] | None = None
    changeId: str | None = None
    changeAuthor: str | None = None


class InlineNode(DocModel):
    type: Literal["text", "math_inline", "smart_chip"] = "text"
    text: str = ""
    latex: str | None = None
    chipType: Literal["date", "status"] | None = None
    style: TextStyle = Field(default_factory=TextStyle)


class ParagraphStyle(DocModel):
    align: Literal["left", "center", "right", "justify", "distribute"] = "left"
    lineHeight: float = 160.0
    spaceBeforePt: float = 0.0
    spaceAfterPt: float = 0.0
    indentLeftPt: float = 0.0
    indentFirstLinePt: float = 0.0
    backgroundColor: str | None = None
    borderLeftColor: str | None = None
    borderBottomColor: str | None = None
    borderBottomWidthPt: float | None = None


class TableCellNode(DocModel):
    colSpan: int = Field(default=1, ge=1, le=64)
    rowSpan: int = Field(default=1, ge=1, le=64)
    widthMm: float | None = None
    backgroundColor: str | None = None
    verticalAlign: Literal["top", "middle", "bottom"] = "middle"
    borderTop: BorderSpec | None = None
    borderBottom: BorderSpec | None = None
    borderLeft: BorderSpec | None = None
    borderRight: BorderSpec | None = None
    paddingPt: float = 4.0
    blocks: list[BlockNode] = Field(default_factory=list)


class TableRowNode(DocModel):
    heightMm: float | None = None
    isHeader: bool = False
    cells: list[TableCellNode] = Field(default_factory=list)


class BlockNode(DocModel):
    id: str = Field(default_factory=_new_id)
    type: Literal[
        "paragraph", "heading", "list_item", "blockquote", "callout", "code_block",
        "table", "image", "horizontal_rule", "page_break", "math_block",
    ] = "paragraph"
    level: int | None = None
    listType: Literal["bullet", "ordered", "task"] | None = None
    listLevel: int | None = None
    checked: bool | None = None
    calloutIcon: str | None = None
    language: str | None = None
    latex: str | None = None
    style: ParagraphStyle = Field(default_factory=ParagraphStyle)
    inlines: list[InlineNode] = Field(default_factory=list)
    colWidthsMm: list[float] | None = None
    rows: list[TableRowNode] | None = None
    src: str | None = None
    widthMm: float | None = None
    heightMm: float | None = None
    align: Literal["left", "center", "right"] | None = None
    caption: str | None = None
    alt: str | None = None

    @field_validator("align", mode="before")
    @classmethod
    def _object_align(cls, value: Any) -> Any:
        # Java importers copy the paragraph alignment onto images, which may be "justify".
        return "left" if value in ("justify", "distribute") else value


TableCellNode.model_rebuild()
TableRowNode.model_rebuild()
BlockNode.model_rebuild()


class CommentReply(DocModel):
    id: str = Field(default_factory=_new_id)
    author: str = ""
    text: str = ""
    createdAt: str = ""


class CommentNode(DocModel):
    id: str = Field(default_factory=_new_id)
    author: str = ""
    text: str = ""
    createdAt: str = ""
    resolved: bool = False
    replies: list[CommentReply] = Field(default_factory=list)


class PageSetup(DocModel):
    paperSize: str = "A4"
    widthMm: float = 210.0
    heightMm: float = 297.0
    orientation: Literal["portrait", "landscape"] = "portrait"
    marginTopMm: float = 20.0
    marginBottomMm: float = 15.0
    marginLeftMm: float = 20.0
    marginRightMm: float = 20.0
    headerMm: float = 10.0
    footerMm: float = 10.0
    columns: int = 1
    columnGapMm: float = 7.0
    headerText: str = ""
    footerText: str = ""
    showPageNumbers: bool = False
    pageNumberFormat: str = "dash"
    watermarkText: str = ""
    showCropMarks: bool = True
    pageBorder: str = "none"


class Metadata(DocModel):
    title: str = "제목 없는 문서"
    author: str = ""
    sourceFormat: str = "html"
    createdAt: str = ""
    modifiedAt: str = ""


class DDoocsDocument(DocModel):
    version: str = "1.0"
    metadata: Metadata = Field(default_factory=Metadata)
    pageSetup: PageSetup = Field(default_factory=PageSetup)
    blocks: list[BlockNode] = Field(default_factory=list)
    comments: list[CommentNode] = Field(default_factory=list)
    rawHtml: str | None = None


class ParseHtmlRequest(DocModel):
    html: str
    title: str = "제목 없는 문서"


class ExportRequest(DocModel):
    document: DDoocsDocument
    format: Literal["html", "pdf", "doc", "docx", "hwp", "hwpx"]
    filename: str | None = None


class ImportResponse(DocModel):
    document: DDoocsDocument
    originalFormat: str
    warnings: list[str] = Field(default_factory=list)
    originalPdfBase64: str | None = None
