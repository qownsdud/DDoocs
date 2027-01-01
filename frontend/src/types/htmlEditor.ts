import type { TableBorderPreset } from "../extensions/EnhancedTable";
import type { PageSetup, ParagraphStyle, TextStyle } from "./document";

export interface HtmlHeadingItem {
  index: number;
  level: number;
  text: string;
}

export interface HtmlSelectionRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface HtmlCellStats {
  sum: number;
  avg: number;
  min: number;
  max: number;
  count: number;
}

export interface HtmlContextMenuEvent {
  x: number;
  y: number;
  kind: "text" | "link" | "image" | "table";
  href: string | null;
  hasSelection: boolean;
}

export interface HtmlSlashState {
  open: boolean;
  query: string;
  x: number;
  y: number;
}

export interface HtmlTrackedChange {
  key: string;
  type: "insert" | "delete";
  author: string | null;
  text: string;
}

export interface HtmlActiveImage {
  src: string;
  alt: string;
  widthMm?: number;
  align?: "left" | "center" | "right";
}

export interface HtmlSelectionState {
  bold: boolean;
  italic: boolean;
  underline: boolean;
  strikethrough: boolean;
  superscript: boolean;
  subscript: boolean;
  align: ParagraphStyle["align"];
  fontFamily: string;
  fontSizePt: number;
  color: string;
  highlight: string | null;
  unorderedList: boolean;
  orderedList: boolean;
  blockTag: "p" | "h1" | "h2" | "h3" | "blockquote" | "pre";
  inTable: boolean;
  selectedChars: number;
  hasSelection: boolean;
  letterSpacingPct: number;
  charScalePct: number;
  lineHeight: number;
  spaceBeforePt: number;
  spaceAfterPt: number;
  indentLeftPt: number;
  indentFirstLinePt: number;
  taskList: boolean;
  inHeaderRow: boolean;
  canMergeCells: boolean;
  canSplitCell: boolean;
  selectedCellCount: number;
  f5Level: number;
  cellStats: HtmlCellStats | null;
  activeLink: { href: string; text: string } | null;
  selectedText: string;
  selectionRect: HtmlSelectionRect | null;
}

export interface HtmlDocMetrics {
  chars: number;
  charsNoSpace: number;
  words: number;
  bytes: number;
  pages: number;
  currentPage: number;
  headings: HtmlHeadingItem[];
}

export interface HtmlEditorController {
  getSelectionState: () => HtmlSelectionState;
  getMetrics: () => HtmlDocMetrics;
  subscribe: (listener: () => void) => () => void;
  focus: () => void;
  flush: () => string | null;
  exec: (command: string, value?: string) => boolean;
  setFontFamily: (font: string) => void;
  setFontSizePt: (pt: number) => void;
  setTextColor: (color: string | null) => void;
  setHighlightColor: (color: string | null) => void;
  setBlockTag: (tag: "p" | "h1" | "h2" | "h3" | "blockquote" | "pre") => void;
  setAlign: (align: ParagraphStyle["align"]) => void;
  insertImage: (
    src: string,
    alt?: string,
    opts?: { widthMm?: number; align?: "left" | "center" | "right" },
  ) => void;
  insertLink: (href: string, text?: string) => void;
  insertTable: (
    rows: number,
    cols: number,
    opts?: { withHeader?: boolean; borderPreset?: TableBorderPreset },
  ) => void;
  insertHtml: (html: string) => void;
  clearFormatting: () => void;
  scrollToHeading: (index: number) => void;
  scrollToPage: (page: number) => void;
  findMatches: (query: string, matchCase: boolean) => number;
  navigateFind: (delta: number) => { current: number; total: number };
  replaceCurrent: (replacement: string) => boolean;
  replaceAll: (query: string, replacement: string, matchCase: boolean) => number;
  clearFind: () => void;

  setLetterSpacingPct: (pct: number) => void;
  setCharScalePct: (pct: number) => void;
  applyTextStyle: (style: Partial<TextStyle>) => void;
  setLineHeight: (pct: number) => void;
  applyParagraphStyle: (style: Partial<ParagraphStyle>) => void;
  toggleTaskList: () => void;
  unlink: () => void;
  insertCallout: (icon?: string, text?: string) => void;
  insertSmartChip: (chipType: "date" | "status", text: string) => void;
  insertMath: (latex: string, mode: "inline" | "block", editTargetId?: string) => void;
  insertPageBreak: () => void;
  insertText: (text: string) => void;

  addRowBefore: () => void;
  addRowAfter: () => void;
  addColumnBefore: () => void;
  addColumnAfter: () => void;
  deleteRow: () => void;
  deleteColumn: () => void;
  deleteTable: () => void;
  mergeCells: () => void;
  splitCell: () => void;
  toggleHeaderRow: () => void;
  setCellBackground: (color: string | null) => void;
  setCellVerticalAlign: (align: "top" | "middle" | "bottom") => void;
  applyTableBorderPreset: (preset: TableBorderPreset) => void;
  insertParagraphAroundTable: (position: "before" | "after") => void;
  getTableCellStats: () => HtmlCellStats | null;

  addCommentMark: (commentId: string) => boolean;
  scrollToComment: (commentId: string) => void;
  removeCommentMark: (commentId: string) => void;
  getTrackedChanges: () => HtmlTrackedChange[];
  resolveTrackedChanges: (keys: string[], accept: boolean) => void;

  collapseSpaces: () => number;
  applyPageSetup: (setup: PageSetup) => void;
  getSlashState: () => HtmlSlashState | null;
  consumeSlashQuery: () => void;
  closeSlashMenu: () => void;
  getActiveImage: () => HtmlActiveImage | null;
  updateActiveImage: (patch: { widthMm?: number; align?: "left" | "center" | "right" }) => void;
  pastePlainText: (text: string) => void;
  undo: () => void;
  redo: () => void;
  canUndo: () => boolean;
  canRedo: () => boolean;
}
