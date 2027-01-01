/**
 * SSOT document AST. Mirrors backend/app/schema.py (camelCase JSON contract).
 * The backend omits null fields from JSON, so nullable fields are optional here.
 */

export type DocumentFormat = "html" | "pdf" | "doc" | "docx" | "hwp" | "hwpx";

export interface BorderSpec {
  style: "solid" | "double" | "dashed" | "dotted" | "none";
  widthPt: number;
  color: string;
}

export interface TextStyle {
  fontFamily: string;
  fontSizePt: number;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strikethrough: boolean;
  superscript: boolean;
  subscript: boolean;
  color?: string | null;
  highlight?: string | null;
  letterSpacingPct: number;
  charScalePct: number;
  link?: string | null;
  commentId?: string | null;
  changeType?: "insert" | "delete" | null;
  changeId?: string | null;
  changeAuthor?: string | null;
}

export interface InlineNode {
  type: "text" | "math_inline" | "smart_chip";
  text: string;
  latex?: string | null;
  chipType?: "date" | "status" | null;
  style: TextStyle;
}

export interface ParagraphStyle {
  align: "left" | "center" | "right" | "justify" | "distribute";
  lineHeight: number;
  spaceBeforePt: number;
  spaceAfterPt: number;
  indentLeftPt: number;
  indentFirstLinePt: number;
  backgroundColor?: string | null;
  borderLeftColor?: string | null;
  borderBottomColor?: string | null;
  borderBottomWidthPt?: number | null;
}

export interface TableCellNode {
  colSpan: number;
  rowSpan: number;
  widthMm?: number | null;
  backgroundColor?: string | null;
  verticalAlign: "top" | "middle" | "bottom";
  borderTop?: BorderSpec | null;
  borderBottom?: BorderSpec | null;
  borderLeft?: BorderSpec | null;
  borderRight?: BorderSpec | null;
  paddingPt: number;
  blocks: BlockNode[];
}

export interface TableRowNode {
  heightMm?: number | null;
  isHeader: boolean;
  cells: TableCellNode[];
}

export type BlockType =
  | "paragraph"
  | "heading"
  | "list_item"
  | "blockquote"
  | "callout"
  | "code_block"
  | "table"
  | "image"
  | "horizontal_rule"
  | "page_break"
  | "math_block";

export interface BlockNode {
  id: string;
  type: BlockType;
  level?: number | null;
  listType?: "bullet" | "ordered" | "task" | null;
  listLevel?: number | null;
  checked?: boolean | null;
  calloutIcon?: string | null;
  language?: string | null;
  latex?: string | null;
  style: ParagraphStyle;
  inlines: InlineNode[];
  colWidthsMm?: number[] | null;
  rows?: TableRowNode[] | null;
  src?: string | null;
  widthMm?: number | null;
  heightMm?: number | null;
  align?: "left" | "center" | "right" | null;
  caption?: string | null;
  alt?: string | null;
}

export interface CommentReply {
  id: string;
  author: string;
  text: string;
  createdAt: string;
}

export interface CommentNode {
  id: string;
  author: string;
  text: string;
  createdAt: string;
  resolved: boolean;
  replies: CommentReply[];
}

export interface PageSetup {
  paperSize: string;
  widthMm: number;
  heightMm: number;
  orientation: "portrait" | "landscape";
  marginTopMm: number;
  marginBottomMm: number;
  marginLeftMm: number;
  marginRightMm: number;
  headerMm: number;
  footerMm: number;
  columns: number;
  columnGapMm: number;
  headerText: string;
  footerText: string;
  showPageNumbers: boolean;
  pageNumberFormat: string;
  watermarkText: string;
  showCropMarks: boolean;
  pageBorder: string;
}

export interface Metadata {
  title: string;
  author: string;
  sourceFormat: string;
  createdAt: string;
  modifiedAt: string;
}

export interface DDoocsDocument {
  version: string;
  metadata: Metadata;
  pageSetup: PageSetup;
  blocks: BlockNode[];
  comments: CommentNode[];
  rawHtml?: string | null;
}

export interface ImportResponse {
  document: DDoocsDocument;
  originalFormat: string;
  warnings: string[];
  originalPdfBase64?: string | null;
}

export type EditorMode = "edit" | "suggest" | "view";

export type EditorTheme = "light" | "dark" | "sepia";

export type AppView = "lobby" | "editor";

export interface RecentDocEntry {
  id: string;
  title: string;
  format: DocumentFormat;
  path?: string | null;
  isDesktopPath?: boolean;
  updatedAt: string;
  pinned: boolean;
  charCount: number;
  snapshotDoc?: DDoocsDocument;
}

export interface DesktopBridge {
  isDesktop: boolean;
  authToken: string;
  openFileDialog: () => Promise<string[]>;
  saveFileDialog: (defaultName: string, format: DocumentFormat) => Promise<string | null>;
  printHtml?: (html: string) => Promise<boolean>;
  onRequestClose?: (callback: () => void) => () => void;
  confirmClose?: () => void;
  onOpenExternalFile: (callback: (filePath: string) => void) => () => void;
}

declare global {
  interface Window {
    ddoocsDesktop?: DesktopBridge;
  }
}

export type PaperSizeKey = "A4" | "Letter" | "B5" | "Legal";

/** Portrait dimensions in millimetres. B5 is the JIS size. */
export const PAPER_SIZES_MM: Record<PaperSizeKey, { widthMm: number; heightMm: number }> = {
  A4: { widthMm: 210, heightMm: 297 },
  Letter: { widthMm: 215.9, heightMm: 279.4 },
  B5: { widthMm: 182, heightMm: 257 },
  Legal: { widthMm: 215.9, heightMm: 355.6 },
};

export const DEFAULT_PAGE_SETUP: Readonly<PageSetup> = {
  paperSize: "A4",
  widthMm: 210,
  heightMm: 297,
  orientation: "portrait",
  marginTopMm: 20,
  marginBottomMm: 15,
  marginLeftMm: 20,
  marginRightMm: 20,
  headerMm: 10,
  footerMm: 10,
  columns: 1,
  columnGapMm: 7,
  headerText: "",
  footerText: "",
  showPageNumbers: false,
  pageNumberFormat: "dash",
  watermarkText: "",
  showCropMarks: true,
  pageBorder: "none",
};

export const DEFAULT_TEXT_STYLE: Readonly<TextStyle> = {
  fontFamily: "Noto Sans KR",
  fontSizePt: 10.5,
  bold: false,
  italic: false,
  underline: false,
  strikethrough: false,
  superscript: false,
  subscript: false,
  color: "#1f2937",
  letterSpacingPct: 0,
  charScalePct: 100,
};

export const DEFAULT_PARAGRAPH_STYLE: Readonly<ParagraphStyle> = {
  align: "left",
  lineHeight: 160,
  spaceBeforePt: 0,
  spaceAfterPt: 0,
  indentLeftPt: 0,
  indentFirstLinePt: 0,
};

/** A new document holding one empty paragraph. */
export function createEmptyDocument(
  title: string = "제목 없는 문서",
  sourceFormat: DocumentFormat = "html",
): DDoocsDocument {
  const now = new Date().toISOString();
  return {
    version: "1.0",
    metadata: { title, author: "", sourceFormat, createdAt: now, modifiedAt: now },
    pageSetup: { ...DEFAULT_PAGE_SETUP },
    blocks: [
      {
        id: crypto.randomUUID(),
        type: "paragraph",
        style: { ...DEFAULT_PARAGRAPH_STYLE },
        inlines: [],
      },
    ],
    comments: [],
  };
}

export interface FormatMeta {
  label: string;
  description: string;
  extensions: string[];
  /** Tailwind classes for the format badge. */
  badgeClass: string;
}

export const FORMAT_LABELS: Record<DocumentFormat, FormatMeta> = {
  hwpx: {
    label: "HWPX",
    description: "한글 개방형 문서",
    extensions: [".hwpx"],
    badgeClass: "bg-sky-100 text-sky-800 dark:bg-sky-900 dark:text-sky-200",
  },
  hwp: {
    label: "HWP",
    description: "한글 문서",
    extensions: [".hwp"],
    badgeClass: "bg-cyan-100 text-cyan-800 dark:bg-cyan-900 dark:text-cyan-200",
  },
  docx: {
    label: "DOCX",
    description: "Word 문서",
    extensions: [".docx"],
    badgeClass: "bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200",
  },
  doc: {
    label: "DOC",
    description: "Word 97-2003 문서",
    extensions: [".doc"],
    badgeClass: "bg-indigo-100 text-indigo-800 dark:bg-indigo-900 dark:text-indigo-200",
  },
  pdf: {
    label: "PDF",
    description: "PDF 문서",
    extensions: [".pdf"],
    badgeClass: "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200",
  },
  html: {
    label: "HTML",
    description: "웹 문서",
    extensions: [".html", ".htm"],
    badgeClass: "bg-orange-100 text-orange-800 dark:bg-orange-900 dark:text-orange-200",
  },
};
