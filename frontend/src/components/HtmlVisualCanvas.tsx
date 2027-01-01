import { useEffect, useRef, useState } from "react";

import * as dom from "../html/domCommands";
import * as tables from "../html/tableEngine";
import type { EditorMode, PageSetup } from "../types/document";
import type {
  HtmlContextMenuEvent,
  HtmlDocMetrics,
  HtmlEditorController,
  HtmlHeadingItem,
  HtmlSelectionRect,
  HtmlSelectionState,
  HtmlSlashState,
} from "../types/htmlEditor";

export interface HtmlVisualCanvasProps {
  tabId: string;
  rawHtml: string;
  zoom: number;
  editorMode: EditorMode;
  onChangeRawHtml: (tabId: string, html: string) => void;
  onControllerReady: (controller: HtmlEditorController | null) => void;
  onPageMetrics: (currentPage: number, totalPages: number) => void;
  onZoomDelta: (delta: number) => void;
  onShortcut: (action: "save" | "saveAs" | "open" | "print" | "find" | "newTab") => void;
  onContextMenu?: (event: HtmlContextMenuEvent) => void;
  onEditMath?: (detail: { latex: string; mode: "inline" | "block"; id: string }) => void;
  onDetectedPageSetup?: (partial: Partial<PageSetup>) => void;
  /** Lets the slash menu consume navigation keys typed inside the iframe. */
  onSlashKey?: (key: "ArrowUp" | "ArrowDown" | "Enter" | "Escape") => boolean;
}

type Ref<T> = { current: T };
type LoadedState = { tabId: string; lastHtml: string } | null;
type TypingKind = "insert" | "delete" | null;

interface EngineEnv {
  iframeRef: Ref<HTMLIFrameElement | null>;
  containerRef: Ref<HTMLDivElement | null>;
  callbacksRef: Ref<HtmlVisualCanvasProps>;
  viewRef: Ref<{ scale: number; height: number }>;
  loadedRef: Ref<LoadedState>;
  doctypeRef: Ref<string>;
  origEditableRef: Ref<string | null>;
  /** When the last typing snapshot was taken. */
  lastTypingSnapRef: Ref<number>;
  setFrameHeight: (height: number) => void;
}

/** State bound to one loaded iframe document. */
interface Session {
  doc: Document;
  win: Window;
  tabId: string;
  /** Clean serialization at the last sync; equal output means nothing to emit. */
  baseline: string;
  dirty: boolean;
  composing: boolean;
  cleanups: Array<() => void>;
}

const A4_HEIGHT_PX = (297 * 96) / 25.4;
const SYNC_DELAY_MS = 200;
const MEASURE_DELAY_MS = 120;
const UNDO_LIMIT = 50;
const TYPING_SNAPSHOT_MS = 800;
/** Input types that always get their own undo entry. */
const DISCRETE_INPUT = /^(insertFromPaste|insertFromDrop|deleteByCut|deleteByDrag|format)/;
const PAGE_SELECTOR = ".page, [data-page]";
const HEADING_SELECTOR = "h1, h2, h3, h4";
const FIND_SELECTOR = "mark[data-ddoocs-find]";
const BLOCK_STYLE_SELECTOR = "p, h1, h2, h3, h4, h5, h6, li, blockquote, pre, td, th, div";
const FLASH_ATTR = "data-ddoocs-comment-flash";
const SUGGEST_AUTHOR = "사용자";
const EDITOR_CSS = `
[contenteditable]:focus { outline: none !important; }
mark[data-ddoocs-find="true"] { background: #fde047 !important; color: #111827 !important; border-radius: 2px; padding: 0; }
mark[data-ddoocs-find="active"] { background: #f97316 !important; color: #ffffff !important; border-radius: 2px; padding: 0; }
td[data-ddoocs-cell-selected="true"], th[data-ddoocs-cell-selected="true"] {
  background-color: rgba(59, 130, 246, 0.16) !important;
  outline: 1.5px solid #3b82f6 !important;
  outline-offset: -1px;
}
[data-ddoocs-comment-flash="true"] {
  outline: 2px solid #eab308 !important;
  border-radius: 2px;
}
`;

const EMPTY_SELECTION: HtmlSelectionState = {
  bold: false,
  italic: false,
  underline: false,
  strikethrough: false,
  superscript: false,
  subscript: false,
  align: "left",
  fontFamily: "",
  fontSizePt: 10.5,
  color: "#1f2937",
  highlight: null,
  unorderedList: false,
  orderedList: false,
  blockTag: "p",
  inTable: false,
  selectedChars: 0,
  hasSelection: false,
  letterSpacingPct: 0,
  charScalePct: 100,
  lineHeight: 160,
  spaceBeforePt: 0,
  spaceAfterPt: 0,
  indentLeftPt: 0,
  indentFirstLinePt: 0,
  taskList: false,
  inHeaderRow: false,
  canMergeCells: false,
  canSplitCell: false,
  selectedCellCount: 0,
  f5Level: 0,
  cellStats: null,
  activeLink: null,
  selectedText: "",
  selectionRect: null,
};

function rgbToHex(color: string): string {
  const value = color.trim();
  if (/^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(value)) {
    return value.length === 4 ? `#${[...value.slice(1)].map((c) => c + c).join("")}` : value;
  }
  const match = value.match(/^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i);
  if (!match) return "#1f2937";
  const hex = match
    .slice(1, 4)
    .map((part) => Math.min(255, Math.round(Number(part))).toString(16).padStart(2, "0"));
  return `#${hex.join("")}`;
}

function pxToPt(px: number): number {
  return Math.round(((px * 72) / 96) * 2) / 2;
}

function elementOf(node: Node | null | undefined): Element | null {
  if (!node) return null;
  // `instanceof Element` fails across the iframe realm.
  return node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
}

const cellOf = (node: Node | null | undefined) =>
  elementOf(node)?.closest<HTMLTableCellElement>("td, th") ?? null;

const isCellSelected = (cell: Element) => cell.hasAttribute(tables.CELL_SELECTED_ATTR);

function safeQueryCommandEnabled(doc: Document, command: string): boolean {
  try {
    return doc.queryCommandEnabled(command);
  } catch {
    return false;
  }
}

function unwrapFindMarks(root: Element): void {
  root.querySelectorAll(FIND_SELECTOR).forEach((mark) => {
    mark.replaceWith(...Array.from(mark.childNodes));
  });
}

function headingElements(doc: Document): HTMLElement[] {
  return Array.from(doc.body.querySelectorAll<HTMLElement>(HEADING_SELECTOR)).filter((el) =>
    el.textContent?.trim(),
  );
}

function createEngine(env: EngineEnv) {
  let session: Session | null = null;
  let lastRange: Range | null = null;
  let findMarks: HTMLElement[] = [];
  let findIndex = -1;
  let syncTimer: number | undefined;
  let measureTimer: number | undefined;
  let lastPages = "";
  const listeners = new Set<() => void>();
  const undoStackRef: Ref<string[]> = { current: [] };
  const redoStackRef: Ref<string[]> = { current: [] };
  let dragCellRef: { table: HTMLTableElement; start: HTMLTableCellElement } | null = null;
  let activeCellRef: HTMLTableCellElement | null = null;
  let activeImgRef: HTMLImageElement | null = null;
  let f5LevelRef = 0;
  let slashStateRef: HtmlSlashState | null = null;
  /** A slash the user dismissed; typing after it must not reopen the menu. */
  let dismissedSlash: { node: Node; start: number } | null = null;
  /** Direction of the typing run covered by the latest undo entry. */
  let typingKind: TypingKind = null;

  const notify = () => listeners.forEach((listener) => listener());
  const isViewMode = () => env.callbacksRef.current.editorMode === "view";

  const docTop = (el: Element, s: Session) => el.getBoundingClientRect().top + s.win.scrollY;

  const pageCount = (s: Session) => {
    const count = s.doc.body.querySelectorAll(PAGE_SELECTOR).length;
    return count || Math.max(1, Math.ceil((s.doc.body.scrollHeight || 1) / A4_HEIGHT_PX));
  };

  const visiblePage = (s: Session, pages: number) => {
    const container = env.containerRef.current;
    if (!container || container.scrollTop <= 0) return 1;
    if (container.scrollTop + container.clientHeight >= container.scrollHeight - 1) return pages;
    // Probe a third of the way down the viewport.
    const y = (container.scrollTop + container.clientHeight / 3) / env.viewRef.current.scale;
    const els = Array.from(s.doc.body.querySelectorAll(PAGE_SELECTOR));
    const page = els.length
      ? els.filter((el) => docTop(el, s) <= y).length
      : Math.floor(y / A4_HEIGHT_PX) + 1;
    return Math.min(pages, Math.max(1, page));
  };

  const emitPages = () => {
    const s = session;
    if (!s?.doc.body) return;
    const pages = pageCount(s);
    const current = visiblePage(s, pages);
    const key = `${current}/${pages}`;
    if (key === lastPages) return;
    lastPages = key;
    env.callbacksRef.current.onPageMetrics(current, pages);
  };

  const measureHeight = () => {
    const s = session;
    const iframe = env.iframeRef.current;
    if (!s?.doc.body || !iframe) return;
    // Measure against a viewport-sized frame so height can shrink and vh units cannot loop.
    // The fixed-size spacer keeps the outer scroll position stable meanwhile.
    const previous = iframe.style.height;
    const { scale, height } = env.viewRef.current;
    iframe.style.height = `${height / scale}px`;
    const measured = Math.max(
      s.doc.documentElement.scrollHeight || 0,
      s.doc.body.scrollHeight || 0,
      400,
    );
    iframe.style.height = previous;
    env.setFrameHeight(measured);
    emitPages();
  };

  const scheduleMeasure = () => {
    window.clearTimeout(measureTimer);
    measureTimer = window.setTimeout(measureHeight, MEASURE_DELAY_MS);
  };

  const applyEditable = (mode: EditorMode) => {
    const body = session?.doc.body;
    if (!body) return;
    const original = env.origEditableRef.current;
    if (mode !== "view") body.setAttribute("contenteditable", "true");
    else if (original === null) body.removeAttribute("contenteditable");
    else body.setAttribute("contenteditable", original);
  };

  const serializeCleanHtml = (s: Session) => {
    const clone = s.doc.documentElement.cloneNode(true) as HTMLElement;
    clone.querySelectorAll('style[data-ddoocs-editor-ui="true"]').forEach((el) => el.remove());
    unwrapFindMarks(clone);
    clone.normalize();
    for (const attr of [tables.CELL_SELECTED_ATTR, FLASH_ATTR]) {
      clone.querySelectorAll(`[${attr}]`).forEach((el) => el.removeAttribute(attr));
    }
    const body = clone.querySelector("body");
    const original = env.origEditableRef.current;
    if (original === null) body?.removeAttribute("contenteditable");
    else body?.setAttribute("contenteditable", original);
    const doctype = env.doctypeRef.current;
    return doctype ? `${doctype}\n${clone.outerHTML}` : clone.outerHTML;
  };

  const flush = (): string | null => {
    window.clearTimeout(syncTimer);
    const s = session;
    if (!s?.doc.body) return null;
    let html = serializeCleanHtml(s);
    s.dirty = false;
    if (html !== s.baseline) {
      s.baseline = html;
      env.loadedRef.current = { tabId: s.tabId, lastHtml: html };
      env.callbacksRef.current.onChangeRawHtml(s.tabId, html);
    } else if (env.loadedRef.current?.tabId === s.tabId) {
      // Untouched since the last sync: keep the source text byte-for-byte.
      html = env.loadedRef.current.lastHtml;
    }
    emitPages();
    notify();
    return html;
  };

  const flushIfDirty = () => {
    if (session?.dirty) flush();
  };

  const scheduleSync = () => {
    if (!session) return;
    session.dirty = true;
    window.clearTimeout(syncTimer);
    syncTimer = window.setTimeout(flushIfDirty, SYNC_DELAY_MS);
  };

  const resetTransient = () => {
    dragCellRef = null;
    activeCellRef = null;
    activeImgRef = null;
    f5LevelRef = 0;
    slashStateRef = null;
    dismissedSlash = null;
  };

  const detach = () => {
    window.clearTimeout(syncTimer);
    window.clearTimeout(measureTimer);
    const s = session;
    if (!s) return;
    session = null;
    s.cleanups.forEach((cleanup) => cleanup());
    lastRange = null;
    findMarks = [];
    findIndex = -1;
    lastPages = "";
    undoStackRef.current = [];
    redoStackRef.current = [];
    typingKind = null;
    resetTransient();
    env.callbacksRef.current.onControllerReady(null);
  };

  const rememberRange = () => {
    const s = session;
    const sel = s?.win.getSelection();
    if (!s || !sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (s.doc.body.contains(range.commonAncestorContainer)) lastRange = range.cloneRange();
  };

  const restoreSelection = () => {
    const s = session;
    if (!s?.doc.body) return;
    const range =
      lastRange && s.doc.body.contains(lastRange.startContainer) ? lastRange.cloneRange() : null;
    s.win.focus();
    if (!s.doc.body.contains(s.doc.activeElement)) s.doc.body.focus({ preventScroll: true });
    const sel = s.win.getSelection();
    if (range && sel) {
      sel.removeAllRanges();
      sel.addRange(range);
    }
  };

  /* ---------------- history ---------------- */

  const pushSnapshot = (stack: Ref<string[]>, html: string) => {
    if (stack.current[stack.current.length - 1] === html) return;
    stack.current.push(html);
    if (stack.current.length > UNDO_LIMIT) stack.current.shift();
  };

  const pushUndoSnapshot = (html = session?.doc.body.innerHTML) => {
    if (html === undefined) return;
    pushSnapshot(undoStackRef, html);
    redoStackRef.current = [];
    typingKind = null;
  };

  /** Called before a native edit; a continuous run in one direction shares an entry per interval. */
  const snapshotTyping = (kind: TypingKind) => {
    const now = Date.now();
    if (kind && kind === typingKind && now - env.lastTypingSnapRef.current < TYPING_SNAPSHOT_MS) return;
    pushUndoSnapshot();
    typingKind = kind;
    env.lastTypingSnapRef.current = now;
  };

  /** Runs a DOM edit so that it is undoable and marks the document dirty. */
  const withUndo = (fn: (s: Session) => void, restore = true) => {
    const s = session;
    if (!s?.doc.body || isViewMode()) return;
    if (restore) restoreSelection();
    const before = s.doc.body.innerHTML;
    fn(s);
    // No-op commands must neither add an entry nor drop the redo history.
    if (s.doc.body.innerHTML !== before) pushUndoSnapshot(before);
    rememberRange();
    scheduleSync();
    notify();
  };

  const stepHistory = (from: Ref<string[]>, to: Ref<string[]>, command: "undo" | "redo") => {
    const s = session;
    if (!s?.doc.body || isViewMode()) return;
    typingKind = null;
    let html = from.current.pop();
    // Skip entries taken ahead of an edit that ended up changing nothing.
    while (html === s.doc.body.innerHTML) html = from.current.pop();
    if (html === undefined) {
      s.doc.execCommand(command);
    } else {
      pushSnapshot(to, s.doc.body.innerHTML);
      s.doc.body.innerHTML = html;
      // Snapshots may carry editor-only state, and every old node reference is now stale.
      unwrapFindMarks(s.doc.body);
      tables.clearCellSelection(s.doc);
      findMarks = [];
      findIndex = -1;
      lastRange = null;
      resetTransient();
      scheduleMeasure();
    }
    scheduleSync();
    notify();
  };

  const undo = () => stepHistory(undoStackRef, redoStackRef, "undo");
  const redo = () => stepHistory(redoStackRef, undoStackRef, "redo");

  /* ---------------- native commands ---------------- */

  const setStyleWithCss = (doc: Document, enabled: boolean) => {
    try {
      doc.execCommand("styleWithCSS", false, String(enabled));
    } catch {
      // Unsupported engines keep their default markup.
    }
  };

  const exec = (command: string, value?: string): boolean => {
    const s = session;
    if (!s || (isViewMode() && command !== "copy" && command !== "selectAll")) return false;
    if (command === "undo" || command === "redo") {
      if (command === "undo") undo();
      else redo();
      return true;
    }
    restoreSelection();
    const sel = s.win.getSelection();
    if (sel && sel.rangeCount === 0) {
      sel.selectAllChildren(s.doc.body);
      sel.collapseToEnd();
    }
    setStyleWithCss(s.doc, true);
    const before = s.doc.body.innerHTML;
    const ok = s.doc.execCommand(command, false, value);
    // No-op commands (copy, selectAll, caret styles) must not drop the redo history.
    if (s.doc.body.innerHTML !== before) pushUndoSnapshot(before);
    scheduleSync();
    notify();
    return ok;
  };

  const applyFontSize = (s: Session, pt: number) => {
    const sel = s.win.getSelection();
    if (!sel || sel.isCollapsed) return;
    const existing = new Set(s.doc.body.querySelectorAll('font[size="7"]'));
    // The <font size="7"> marker is only produced with CSS styling off.
    setStyleWithCss(s.doc, false);
    s.doc.execCommand("fontSize", false, "7");
    const spans: HTMLSpanElement[] = [];
    s.doc.body.querySelectorAll('font[size="7"]').forEach((font) => {
      if (existing.has(font)) return;
      const span = s.doc.createElement("span");
      span.style.fontSize = `${pt}pt`;
      const face = font.getAttribute("face");
      const color = font.getAttribute("color");
      if (face) span.style.fontFamily = face;
      if (color) span.style.color = color;
      span.append(...Array.from(font.childNodes));
      font.replaceWith(span);
      spans.push(span);
    });
    if (spans.length) {
      const last = spans[spans.length - 1];
      const range = s.doc.createRange();
      range.setStart(spans[0], 0);
      range.setEnd(last, last.childNodes.length);
      sel.removeAllRanges();
      sel.addRange(range);
    }
  };

  /* ---------------- tables ---------------- */

  /** The cell holding the caret; the last clicked one only when there is no caret. */
  const currentCell = (): HTMLTableCellElement | null => {
    const s = session;
    if (!s) return null;
    const anchor = s.win.getSelection()?.anchorNode;
    if (anchor && anchor !== s.doc.body && s.doc.body.contains(anchor)) return cellOf(anchor);
    return activeCellRef?.isConnected ? activeCellRef : null;
  };

  const markedCells = () => (session ? tables.getSelectedCells(session.doc, null) : []);

  /** Drops a cell selection once the caret has left its table. */
  const dropStaleCellSelection = (doc: Document) => {
    const selected = doc.querySelector(`[${tables.CELL_SELECTED_ATTR}]`);
    if (!selected) return;
    const cell = currentCell();
    if (cell && cell.closest("table") === selected.closest("table")) return;
    tables.clearCellSelection(doc);
    f5LevelRef = 0;
  };

  const withCell = (fn: (cell: HTMLTableCellElement, s: Session) => void) => {
    withUndo((s) => {
      const cell = currentCell();
      if (cell) fn(cell, s);
    });
  };

  const mergeCells = () => {
    withUndo((s) => {
      const cells = markedCells();
      const table = cells[0]?.closest("table");
      if (!table) return;
      const master = tables.mergeCells(table, cells);
      if (!master) return;
      activeCellRef = master;
      s.win.getSelection()?.collapse(master, 0);
    });
  };

  const splitCell = () => {
    withUndo(() => {
      const cells = markedCells();
      const cell = cells.length === 1 ? cells[0] : currentCell();
      const table = cell?.closest("table");
      if (cell && table) tables.splitCell(table, cell);
    });
  };

  /* ---------------- floating UI anchors ---------------- */

  /** Converts iframe client coordinates into parent viewport coordinates. */
  const toViewport = (x: number, y: number) => {
    const frame = env.iframeRef.current?.getBoundingClientRect();
    const { scale } = env.viewRef.current;
    return { x: (frame?.left ?? 0) + x * scale, y: (frame?.top ?? 0) + y * scale };
  };

  const projectRect = (range: Range): HtmlSelectionRect | null => {
    const r = range.getBoundingClientRect();
    if (r.width === 0 && r.height === 0) return null;
    const { x: left, y: top } = toViewport(r.left, r.top);
    const { x: right, y: bottom } = toViewport(r.right, r.bottom);
    // A selection scrolled out of the canvas would anchor floating UI over the toolbar.
    const view = env.containerRef.current?.getBoundingClientRect();
    if (view && (bottom < view.top || top > view.bottom || right < view.left || left > view.right)) {
      return null;
    }
    return{ left, top, right, bottom, width: right - left, height: bottom - top };
  };

  const slashMatch = () => {
    const sel = session?.win.getSelection();
    const node = sel?.anchorNode;
    if (!sel?.isCollapsed || !node || node.nodeType !== Node.TEXT_NODE) return null;
    if (node.parentElement?.closest("pre, code, input")) return null;
    const end = sel.anchorOffset;
    const token = (node as Text).data.slice(0, end).match(/(?:^|\s)(\/[^\s/]*)$/)?.[1];
    return token ? { node: node as Text, start: end - token.length, end, token } : null;
  };

  /** Only typing opens the menu; caret moves just refresh or close an open one. */
  const updateSlash = (canOpen: boolean) => {
    const s = session;
    if (!s || (!canOpen && !slashStateRef)) return;
    const match = isViewMode() ? null : slashMatch();
    if (!match) dismissedSlash = null;
    const dismissed =
      match && dismissedSlash?.node === match.node && dismissedSlash.start === match.start;
    const range = match && !dismissed ? s.win.getSelection()?.getRangeAt(0) : undefined;
    let next: HtmlSlashState | null = null;
    if (match && range) {
      const r = range.getBoundingClientRect();
      next = { open: true, query: match.token.slice(1), ...toViewport(r.left, r.bottom) };
    }
    if (JSON.stringify(next) === JSON.stringify(slashStateRef)) return;
    slashStateRef = next;
    notify();
  };

  const closeSlashMenu = () => {
    const match = slashMatch();
    dismissedSlash = match ? { node: match.node, start: match.start } : null;
    slashStateRef = null;
    notify();
  };

  const consumeSlashQuery = () => {
    withUndo((s) => {
      const match = slashMatch();
      if (!match) return;
      const { node, start, end } = match;
      node.deleteData(start, end - start);
      const parent = node.parentElement;
      if (parent && !parent.textContent && !parent.querySelector("br, img")) {
        parent.appendChild(s.doc.createElement("br"));
      }
      s.win.getSelection()?.collapse(node, start);
    });
    slashStateRef = null;
    notify();
  };

  /* ---------------- suggest mode ---------------- */

  /** Marks the selected text as a suggested deletion, keeping its formatting and blocks. */
  const markDeletion = (s: Session): boolean => {
    const spans = dom.wrapSelectionWithSpan(s.doc, s.win, () => {});
    if (!spans.length) return false;
    const id = crypto.randomUUID();
    let last: Element | null = null;
    for (const span of spans) {
      // Text already suggested for deletion keeps its original mark.
      const marked = span.parentElement?.closest("del[data-change-id]");
      if (marked) {
        last = marked;
        span.replaceWith(...Array.from(span.childNodes));
        continue;
      }
      const del = s.doc.createElement("del");
      del.setAttribute("data-change-id", id);
      del.setAttribute("data-change-author", SUGGEST_AUTHOR);
      del.setAttribute("style", "color:#b91c1c;background:#fee2e2;text-decoration:line-through;");
      del.append(...Array.from(span.childNodes));
      span.replaceWith(del);
      last = del;
    }
    if (last) s.win.getSelection()?.collapse(last, last.childNodes.length);
    return true;
  };

  const suggestInsert = (s: Session, text: string) => {
    const sel = s.win.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const before = s.doc.body.innerHTML;
    const replaced = !sel.isCollapsed && markDeletion(s);
    const range = sel.getRangeAt(0);
    const node = range.startContainer;
    const offset = range.startOffset;
    const isText = node.nodeType === Node.TEXT_NODE;
    const own = `ins[data-change-id][data-change-author="${SUGGEST_AUTHOR}"]`;
    const inside = isText && elementOf(node)?.closest(own);
    // A caret just behind an insertion continues it.
    let previous: Node | null = null;
    if (!isText) previous = node.childNodes[offset - 1] ?? null;
    else if (offset === 0) previous = node.previousSibling;
    const adjacent =
      previous?.nodeType === Node.ELEMENT_NODE && (previous as Element).matches(own)
        ? (previous as Element)
        : null;

    // Coalesced typing shares one undo entry.
    if (replaced || !(inside || adjacent)) pushUndoSnapshot(before);
    else redoStackRef.current = [];

    if (inside) {
      (node as Text).insertData(offset, text);
      sel.collapse(node, offset + text.length);
    } else if (adjacent) {
      const added = s.doc.createTextNode(text);
      adjacent.appendChild(added);
      sel.collapse(added, added.length);
    } else {
      const del = elementOf(node)?.closest("del[data-change-id]");
      if (del) {
        range.setStartAfter(del);
        range.collapse(true);
      }
      const ins = s.doc.createElement("ins");
      ins.setAttribute("data-change-id", crypto.randomUUID());
      ins.setAttribute("data-change-author", SUGGEST_AUTHOR);
      ins.setAttribute("style", "color:#15803d;background:#dcfce7;text-decoration:underline;");
      ins.textContent = text;
      range.insertNode(ins);
      sel.collapse(ins.firstChild, text.length);
    }
    rememberRange();
    scheduleSync();
    notify();
  };

  /* ---------------- queries ---------------- */

  const getSelectionState = (): HtmlSelectionState => {
    const s = session;
    if (!s?.doc.body) return { ...EMPTY_SELECTION };
    const { doc, win } = s;
    const state = (command: string) => {
      try {
        return doc.queryCommandState(command);
      } catch {
        return false;
      }
    };
    const sel = win.getSelection();
    const el = elementOf(sel?.anchorNode) ?? doc.body;
    const cs = win.getComputedStyle(el);
    const background = cs.backgroundColor;
    const highlighted =
      el !== doc.body &&
      el !== doc.documentElement &&
      background !== "transparent" &&
      !/^rgba\(.*,\s*0\)$/.test(background);
    const block = el.closest("h1, h2, h3, blockquote, pre, p");
    // Paragraph properties live on the block, not on inline descendants.
    const blockCs = win.getComputedStyle(el.closest(BLOCK_STYLE_SELECTOR) ?? el);
    const toPt = (value: string) => Math.round(((parseFloat(value) || 0) * 72) / 96);
    const fontPx = parseFloat(cs.fontSize) || 16;
    const linePx = parseFloat(cs.lineHeight);
    const spacing = el.closest("[data-letter-spacing-pct]")?.getAttribute("data-letter-spacing-pct");
    const charScale = el.closest("[data-char-scale-pct]")?.getAttribute("data-char-scale-pct");
    const cell = currentCell();
    const table = cell?.closest("table") ?? null;
    const cells = markedCells();
    const link = el.closest("a[href]");
    const selectedText = sel?.toString() ?? "";
    return {
      bold: state("bold"),
      italic: state("italic"),
      underline: state("underline"),
      strikethrough: state("strikethrough"),
      superscript: state("superscript"),
      subscript: state("subscript"),
      align:
        blockCs.textAlign === "justify" && blockCs.textAlignLast === "justify"
          ? "distribute"
          : state("justifyCenter")
            ? "center"
            : state("justifyRight")
              ? "right"
              : state("justifyFull")
                ? "justify"
                : "left",
      fontFamily: cs.fontFamily.split(",")[0].trim().replace(/^["']|["']$/g, ""),
      fontSizePt: pxToPt(parseFloat(cs.fontSize)),
      color: rgbToHex(cs.color),
      highlight: highlighted ? rgbToHex(background) : null,
      unorderedList: state("insertUnorderedList"),
      orderedList: state("insertOrderedList"),
      blockTag: (block?.tagName.toLowerCase() ?? "p") as HtmlSelectionState["blockTag"],
      inTable: Boolean(el.closest("table")),
      selectedChars: selectedText.length,
      hasSelection: Boolean(sel && !sel.isCollapsed),
      letterSpacingPct: spacing
        ? Number(spacing)
        : Math.round(((parseFloat(cs.letterSpacing) || 0) / fontPx) * 100),
      charScalePct: charScale ? Number(charScale) : 100,
      lineHeight: Number.isFinite(linePx) ? Math.round((linePx / fontPx) * 100) : 160,
      spaceBeforePt: toPt(blockCs.marginTop),
      spaceAfterPt: toPt(blockCs.marginBottom),
      indentLeftPt: toPt(blockCs.paddingLeft),
      indentFirstLinePt: toPt(blockCs.textIndent),
      taskList: Boolean(el.closest('ul[data-type="taskList"]')),
      inHeaderRow: Boolean(cell && (cell.tagName === "TH" || cell.closest("thead"))),
      canMergeCells: Boolean(table && tables.canMergeCells(table, cells)),
      canSplitCell: tables.canSplitCell(cell),
      selectedCellCount: cells.length,
      f5Level: f5LevelRef,
      cellStats: cells.length ? tables.computeHtmlCellsStats(cells) : null,
      activeLink: link
        ? { href: link.getAttribute("href") ?? "", text: link.textContent ?? "" }
        : null,
      selectedText,
      selectionRect:
        sel && !sel.isCollapsed && sel.rangeCount > 0 ? projectRect(sel.getRangeAt(0)) : null,
    };
  };

  const getMetrics = (): HtmlDocMetrics => {
    const s = session;
    if (!s?.doc.body) {
      return {
        chars: 0,
        charsNoSpace: 0,
        words: 0,
        bytes: 0,
        pages: 1,
        currentPage: 1,
        headings: [],
      };
    }
    const text = s.doc.body.innerText || s.doc.body.textContent || "";
    const pages = pageCount(s);
    const headings: HtmlHeadingItem[] = headingElements(s.doc).map((el, index) => ({
      index,
      level: Number(el.tagName[1]),
      text: el.textContent?.trim() ?? "",
    }));
    return {
      chars: text.length,
      charsNoSpace: text.replace(/\s+/g, "").length,
      words: text.trim() ? text.trim().split(/\s+/).length : 0,
      bytes: new TextEncoder().encode(text).length,
      pages,
      currentPage: visiblePage(s, pages),
      headings,
    };
  };

  /* ---------------- navigation, find & replace ---------------- */

  const scrollContainer = (top: number) => {
    env.containerRef.current?.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  };

  const scrollToHeading = (index: number) => {
    const s = session;
    if (!s?.doc.body) return;
    const el = headingElements(s.doc)[index];
    if (el) scrollContainer(docTop(el, s) * env.viewRef.current.scale);
  };

  const scrollToPage = (page: number) => {
    const s = session;
    if (!s?.doc.body) return;
    const target = Math.min(pageCount(s), Math.max(1, page));
    const el = s.doc.body.querySelectorAll(PAGE_SELECTOR)[target - 1];
    const top = el ? docTop(el, s) : (target - 1) * A4_HEIGHT_PX;
    scrollContainer(top * env.viewRef.current.scale);
  };

  const activateMark = (index: number) => {
    findIndex = index;
    findMarks.forEach((mark, i) => {
      mark.setAttribute("data-ddoocs-find", i === index ? "active" : "true");
    });
    const mark = findMarks[index];
    const container = env.containerRef.current;
    if (session && mark && container) {
      const top = docTop(mark, session) * env.viewRef.current.scale;
      scrollContainer(top - container.clientHeight / 2);
    }
  };

  /** Drops marks that user edits have since removed from the document. */
  const pruneMarks = () => {
    findMarks = findMarks.filter((mark) => mark.isConnected);
    if (findIndex >= findMarks.length) findIndex = findMarks.length - 1;
  };

  const clearFind = () => {
    if (session?.doc.body) {
      unwrapFindMarks(session.doc.body);
      session.doc.body.normalize();
    }
    findMarks = [];
    findIndex = -1;
    notify();
  };

  const findMatches = (query: string, matchCase: boolean): number => {
    clearFind();
    const s = session;
    if (!s?.doc.body || !query) return 0;
    const { doc } = s;
    const pattern = new RegExp(
      query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      matchCase ? "g" : "gi",
    );
    const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
    const nodes: Text[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (!node.parentElement?.closest(`script, style, noscript, ${FIND_SELECTOR}`)) {
        nodes.push(node as Text);
      }
    }
    for (const node of nodes) {
      const matches = Array.from(node.data.matchAll(pattern));
      const marks: HTMLElement[] = [];
      for (let i = matches.length - 1; i >= 0; i -= 1) {
        const start = matches[i].index ?? 0;
        node.splitText(start + matches[i][0].length);
        const middle = node.splitText(start);
        const mark = doc.createElement("mark");
        mark.setAttribute("data-ddoocs-find", "true");
        middle.replaceWith(mark);
        mark.append(middle);
        marks.unshift(mark);
      }
      findMarks.push(...marks);
    }
    if (findMarks.length) activateMark(0);
    measureHeight();
    notify();
    return findMarks.length;
  };

  const navigateFind = (delta: number) => {
    pruneMarks();
    const total = findMarks.length;
    if (!total) return { current: 0, total: 0 };
    activateMark((((findIndex + delta) % total) + total) % total);
    notify();
    return { current: findIndex + 1, total };
  };

  const replaceCurrent = (replacement: string): boolean => {
    pruneMarks();
    const s = session;
    const mark = findMarks[findIndex];
    if (!s || !mark || isViewMode()) return false;
    pushUndoSnapshot();
    mark.replaceWith(s.doc.createTextNode(replacement));
    findMarks.splice(findIndex, 1);
    if (findMarks.length) activateMark(findIndex % findMarks.length);
    else findIndex = -1;
    scheduleSync();
    notify();
    return true;
  };

  const replaceAll = (query: string, replacement: string, matchCase: boolean): number => {
    const s = session;
    if (!s || isViewMode()) return 0;
    const count = findMatches(query, matchCase);
    if (!count) return 0;
    pushUndoSnapshot();
    findMarks.forEach((mark) => mark.replaceWith(s.doc.createTextNode(replacement)));
    s.doc.body.normalize();
    findMarks = [];
    findIndex = -1;
    scheduleSync();
    notify();
    return count;
  };

  /* ---------------- controller ---------------- */

  const controller: HtmlEditorController = {
    getSelectionState,
    getMetrics,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    focus: restoreSelection,
    flush,
    exec,
    setFontFamily: (font) => {
      exec("fontName", font);
    },
    setFontSizePt: (pt) => withUndo((s) => applyFontSize(s, pt)),
    setTextColor: (color) => {
      if (color === null) withUndo((s) => dom.applyTextStyle(s.doc, s.win, { color: null }));
      else exec("foreColor", color);
    },
    setHighlightColor: (color) => {
      exec("hiliteColor", color ?? "transparent");
    },
    setBlockTag: (tag) => {
      exec("formatBlock", tag);
    },
    setAlign: (align) => {
      if (align === "distribute") {
        withUndo((s) => dom.applyParagraphStyle(s.doc, s.win, { align }));
        return;
      }
      const commands = {
        left: "justifyLeft",
        center: "justifyCenter",
        right: "justifyRight",
        justify: "justifyFull",
      };
      const s = session;
      if (!s || isViewMode()) return;
      exec(commands[align]);
      dom.getSelectedBlockElements(s.doc, s.win).forEach((el) => {
        el.style.textAlignLast = "";
      });
    },
    insertImage: (src, alt, opts) => {
      withUndo((s) => dom.insertImageHtml(s.doc, s.win, src, alt, opts));
    },
    insertLink: (href, text) => {
      withUndo((s) => dom.insertLinkHtml(s.doc, s.win, href, text));
    },
    insertTable: (rows, cols, opts) => {
      withUndo((s) =>
        dom.insertTableHtml(
          s.doc,
          s.win,
          rows,
          cols,
          opts?.withHeader ?? true,
          opts?.borderPreset ?? "all",
        ),
      );
    },
    insertHtml: (html) => {
      withUndo((s) => dom.insertHtmlAtSelection(s.doc, s.win, html));
    },
    clearFormatting: () => {
      exec("removeFormat");
    },
    scrollToHeading,
    scrollToPage,
    findMatches,
    navigateFind,
    replaceCurrent,
    replaceAll,
    clearFind,

    setLetterSpacingPct: (letterSpacingPct) => {
      withUndo((s) => dom.applyTextStyle(s.doc, s.win, { letterSpacingPct }));
    },
    setCharScalePct: (charScalePct) => {
      withUndo((s) => dom.applyTextStyle(s.doc, s.win, { charScalePct }));
    },
    applyTextStyle: (style) => {
      withUndo((s) => dom.applyTextStyle(s.doc, s.win, style));
    },
    setLineHeight: (lineHeight) => {
      withUndo((s) => dom.applyParagraphStyle(s.doc, s.win, { lineHeight }));
    },
    applyParagraphStyle: (style) => {
      withUndo((s) => dom.applyParagraphStyle(s.doc, s.win, style));
    },
    toggleTaskList: () => {
      withUndo((s) => dom.toggleTaskList(s.doc, s.win));
    },
    unlink: () => {
      withUndo((s) => dom.unlinkSelection(s.doc, s.win));
    },
    insertCallout: (icon, text) => {
      withUndo((s) => dom.insertCallout(s.doc, s.win, icon, text));
    },
    insertSmartChip: (chipType, text) => {
      withUndo((s) => dom.insertSmartChip(s.doc, s.win, chipType, text));
    },
    insertMath: (latex, mode, editTargetId) => {
      withUndo((s) => dom.insertMath(s.doc, s.win, latex, mode, editTargetId));
    },
    insertPageBreak: () => {
      withUndo((s) => dom.insertPageBreak(s.doc, s.win));
    },
    insertText: (text) => {
      exec("insertText", text);
    },

    addRowBefore: () => withCell((cell) => tables.addRow(cell, "before")),
    addRowAfter: () => withCell((cell) => tables.addRow(cell, "after")),
    addColumnBefore: () => withCell((cell) => tables.addColumn(cell, "before")),
    addColumnAfter: () => withCell((cell) => tables.addColumn(cell, "after")),
    deleteRow: () => withCell(tables.deleteRow),
    deleteColumn: () => withCell(tables.deleteColumn),
    deleteTable: () => withCell(tables.deleteTable),
    mergeCells,
    splitCell,
    toggleHeaderRow: () => withCell(tables.toggleHeaderRow),
    setCellBackground: (color) => {
      withUndo((s) =>
        tables.setCellBackground(tables.getSelectedCells(s.doc, currentCell()), color),
      );
    },
    setCellVerticalAlign: (align) => {
      withUndo((s) =>
        tables.setCellVerticalAlign(tables.getSelectedCells(s.doc, currentCell()), align),
      );
    },
    applyTableBorderPreset: (preset) => {
      withCell((cell) => {
        const table = cell.closest("table");
        if (table) tables.applyTableBorderPreset(table, markedCells(), preset);
      });
    },
    insertParagraphAroundTable: (position) => {
      withCell((cell, s) => {
        const table = cell.closest("table");
        if (!table) return;
        const paragraph = tables.insertParagraphAroundTable(s.doc, table, position);
        s.win.getSelection()?.collapse(paragraph, 0);
      });
    },
    getTableCellStats: () =>
      session
        ? tables.computeHtmlCellsStats(tables.getSelectedCells(session.doc, currentCell()))
        : null,

    addCommentMark: (commentId) => {
      let added = false;
      withUndo((s) => {
        added = dom.addCommentMark(s.doc, s.win, commentId);
      });
      return added;
    },
    scrollToComment: (commentId) => {
      const s = session;
      const container = env.containerRef.current;
      const el = s ? dom.scrollToComment(s.doc, commentId) : null;
      if (!s || !el || !container) return;
      scrollContainer(docTop(el, s) * env.viewRef.current.scale - container.clientHeight / 2);
      el.setAttribute(FLASH_ATTR, "true");
      const timer = window.setTimeout(() => el.removeAttribute(FLASH_ATTR), 1500);
      s.cleanups.push(() => window.clearTimeout(timer));
    },
    removeCommentMark: (commentId) => {
      withUndo((s) => dom.removeCommentMark(s.doc, commentId), false);
    },
    getTrackedChanges: () => (session ? dom.collectTrackedChanges(session.doc) : []),
    resolveTrackedChanges: (keys, accept) => {
      withUndo((s) => dom.resolveTrackedChanges(s.doc, keys, accept), false);
    },

    collapseSpaces: () => {
      let count = 0;
      withUndo((s) => {
        count = dom.collapseSpacesInHtml(s.doc);
      }, false);
      return count;
    },
    applyPageSetup: (setup) => {
      if (!session) return;
      dom.applyPageSetupStyle(session.doc, setup);
      scheduleSync();
      measureHeight();
      notify();
    },
    getSlashState: () => slashStateRef,
    consumeSlashQuery,
    closeSlashMenu,
    getActiveImage: () => dom.getActiveImage(activeImgRef?.isConnected ? activeImgRef : null),
    updateActiveImage: (patch) => {
      const img = activeImgRef;
      if (img?.isConnected) withUndo(() => dom.updateActiveImage(img, patch), false);
    },
    pastePlainText: (text) => {
      exec("insertText", text);
    },
    undo,
    redo,
    canUndo: () =>
      undoStackRef.current.length > 0 ||
      Boolean(session && safeQueryCommandEnabled(session.doc, "undo")),
    canRedo: () =>
      redoStackRef.current.length > 0 ||
      Boolean(session && safeQueryCommandEnabled(session.doc, "redo")),
  };

  /* ---------------- document lifecycle ---------------- */

  const handleLoad = () => {
    const iframe = env.iframeRef.current;
    const loaded = env.loadedRef.current;
    const doc = iframe?.contentDocument;
    const win = iframe?.contentWindow;
    // Ignore the initial about:blank load.
    if (!loaded || !doc || !win || !doc.body || doc.URL !== "about:srcdoc") return;
    if (session?.doc === doc) return;
    detach();

    env.origEditableRef.current = doc.body.getAttribute("contenteditable");
    let head: HTMLHeadElement | null = doc.head;
    if (!head) {
      head = doc.createElement("head");
      doc.documentElement.insertBefore(head, doc.body);
    }
    const style = doc.createElement("style");
    style.setAttribute("data-ddoocs-editor-ui", "true");
    style.textContent = EDITOR_CSS;
    head.appendChild(style);

    // The source may not expose its doctype to the text match; fall back to the parsed one.
    const { doctype } = doc;
    if (!env.doctypeRef.current && doctype) {
      const publicId = doctype.publicId ? ` PUBLIC "${doctype.publicId}"` : "";
      const systemId = doctype.systemId ? ` "${doctype.systemId}"` : "";
      env.doctypeRef.current = `<!DOCTYPE ${doctype.name}${publicId}${systemId}>`;
    }

    const s: Session = {
      doc,
      win,
      tabId: loaded.tabId,
      baseline: "",
      dirty: false,
      composing: false,
      cleanups: [],
    };
    session = s;
    applyEditable(env.callbacksRef.current.editorMode);
    s.baseline = serializeCleanHtml(s);

    const listen = (
      target: EventTarget,
      type: string,
      listener: (event: Event) => void,
      options?: AddEventListenerOptions,
    ) => {
      target.addEventListener(type, listener, options);
      s.cleanups.push(() => target.removeEventListener(type, listener, options));
    };

    listen(doc, "click", (event) => {
      const target = elementOf(event.target as Node);
      activeImgRef = target?.tagName === "IMG" ? (target as HTMLImageElement) : null;
      const mathEl = target?.closest<HTMLElement>('[data-type="math"]');
      if (!isViewMode() && mathEl?.dataset.mathId) {
        env.callbacksRef.current.onEditMath?.({
          latex: mathEl.dataset.latex ?? "",
          mode: mathEl.dataset.mode === "block" ? "block" : "inline",
          id: mathEl.dataset.mathId,
        });
      }
      const anchor = target?.closest("a[href]");
      if (!anchor) return;
      event.preventDefault();
      const { ctrlKey, metaKey } = event as MouseEvent;
      if (!ctrlKey && !metaKey && !isViewMode()) return;
      const url = anchor.getAttribute("href")?.trim() ?? "";
      if (/^(https?|mailto):/i.test(url)) window.open(url, "_blank", "noopener,noreferrer");
    });

    listen(doc, "mousedown", (event) => {
      const e = event as MouseEvent;
      const cell = cellOf(e.target as Node);
      const table = cell?.closest("table");
      dragCellRef = null;
      if (e.button === 2 && cell && isCellSelected(cell)) return;
      f5LevelRef = 0;
      if (e.button === 0 && e.shiftKey && cell && table && activeCellRef?.closest("table") === table) {
        e.preventDefault();
        tables.selectCellRect(table, activeCellRef, cell);
      } else {
        tables.clearCellSelection(doc);
        activeCellRef = cell;
        if (e.button === 0 && cell && table) dragCellRef = { table, start: cell };
      }
      notify();
    });

    listen(doc, "mousemove", (event) => {
      const e = event as MouseEvent;
      if (!dragCellRef || !(e.buttons & 1)) return;
      const { table, start } = dragCellRef;
      let hovered = cellOf(e.target as Node);
      // Climb out of tables nested inside the dragged one.
      while (hovered && hovered.closest("table") !== table) {
        hovered = cellOf(hovered.closest("table")?.parentElement);
      }
      if (!hovered) return;
      if (hovered === start) {
        if (!isCellSelected(start)) return;
        tables.clearCellSelection(doc);
      } else {
        e.preventDefault();
        const sel = win.getSelection();
        if (sel && !sel.isCollapsed) sel.collapse(start, 0);
        tables.selectCellRect(table, start, hovered);
      }
      notify();
    });

    listen(doc, "mouseup", () => {
      dragCellRef = null;
    });

    listen(doc, "contextmenu", (event) => {
      const e = event as MouseEvent;
      e.preventDefault();
      const target = elementOf(e.target as Node);
      const anchor = target?.closest("a[href]");
      const cell = cellOf(target);
      activeImgRef = target?.tagName === "IMG" ? (target as HTMLImageElement) : null;
      if (cell) {
        activeCellRef = cell;
        if (!isCellSelected(cell)) tables.clearCellSelection(doc);
      }
      const sel = win.getSelection();
      notify();
      env.callbacksRef.current.onContextMenu?.({
        ...toViewport(e.clientX, e.clientY),
        kind: anchor ? "link" : activeImgRef ? "image" : cell ? "table" : "text",
        href: anchor?.getAttribute("href") ?? null,
        hasSelection: Boolean(sel && !sel.isCollapsed),
      });
    });

    listen(doc, "change", (event) => {
      const input = event.target as HTMLInputElement;
      if (input.tagName !== "INPUT" || input.type !== "checkbox") return;
      if (isViewMode()) {
        input.checked = input.hasAttribute("checked");
        return;
      }
      // The attribute still holds the previous state here.
      pushUndoSnapshot();
      if (input.checked) input.setAttribute("checked", "");
      else input.removeAttribute("checked");
      scheduleSync();
      notify();
    });

    listen(doc, "beforeinput", (event) => {
      const e = event as InputEvent;
      const mode = env.callbacksRef.current.editorMode;
      if (mode === "edit" && !s.composing && !e.inputType.startsWith("history")) {
        const direction = e.inputType.startsWith("delete") ? "delete" : "insert";
        snapshotTyping(DISCRETE_INPUT.test(e.inputType) ? null : direction);
      }
      if (mode !== "suggest" || s.composing) return;
      if (e.inputType === "insertText" && e.data) {
        e.preventDefault();
        suggestInsert(s, e.data);
      } else if (e.inputType === "deleteContentBackward" || e.inputType === "deleteContentForward") {
        const sel = win.getSelection();
        if (!sel || sel.isCollapsed) return;
        const before = doc.body.innerHTML;
        // Selections without text (e.g. only an image) keep the native behaviour.
        if (!markDeletion(s)) return;
        e.preventDefault();
        pushUndoSnapshot(before);
        rememberRange();
        scheduleSync();
        notify();
      }
    });

    listen(
      doc,
      "wheel",
      (event) => {
        const wheel = event as WheelEvent;
        if (!wheel.ctrlKey && !wheel.metaKey) return;
        wheel.preventDefault();
        env.callbacksRef.current.onZoomDelta(wheel.deltaY < 0 ? 10 : -10);
      },
      { passive: false },
    );

    /** Slash-menu and table keys; returns true when the key was consumed. */
    const handleEditorKey = (e: KeyboardEvent): boolean => {
      const { key } = e;
      if (
        slashStateRef?.open &&
        !e.isComposing &&
        (key === "ArrowUp" || key === "ArrowDown" || key === "Enter" || key === "Escape")
      ) {
        return env.callbacksRef.current.onSlashKey?.(key) ?? false;
      }
      const cell = currentCell();
      const table = cell?.closest("table");
      if (!cell || !table) return false;
      if (key === "F5") {
        f5LevelRef = (f5LevelRef % 3) + 1;
        activeCellRef = cell;
        tables.selectF5Cells(table, cell, f5LevelRef as 1 | 2 | 3);
        notify();
        return true;
      }
      const count = markedCells().length;
      if (key === "Escape" && count > 0) {
        tables.clearCellSelection(doc);
        f5LevelRef = 0;
        notify();
        return true;
      }
      if (count < 2 || e.ctrlKey || e.metaKey || e.altKey || isViewMode()) return false;
      // `code` covers a Hangul layout, where `key` is not a Latin letter.
      if (key.toLowerCase() === "m" || e.code === "KeyM") mergeCells();
      else if (key.toLowerCase() === "s" || e.code === "KeyS") splitCell();
      else return false;
      return true;
    };

    listen(doc, "keydown", (event) => {
      const e = event as KeyboardEvent;
      dropStaleCellSelection(doc);
      // Ahead of the slash menu, which would otherwise take the Enter.
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        e.preventDefault();
        controller.insertPageBreak();
        return;
      }
      if (handleEditorKey(e)) {
        e.preventDefault();
        return;
      }
      if (!e.ctrlKey && !e.metaKey) return;
      let key = e.key.toLowerCase();
      // A Hangul layout can report jamo or be mid-composition; fall back to the physical key.
      if ((e.isComposing || !/^[a-z]$/.test(key)) && /^Key[A-Z]$/.test(e.code)) {
        key = e.code.slice(3).toLowerCase();
      }
      if (key === "z" || key === "y") {
        const isRedo = key === "y" || e.shiftKey;
        // With an empty stack the native history handles the key.
        if ((isRedo ? redoStackRef : undoStackRef).current.length === 0) return;
        e.preventDefault();
        if (isRedo) redo();
        else undo();
        return;
      }
      const actions: Record<string, Parameters<HtmlVisualCanvasProps["onShortcut"]>[0]> = {
        s: e.shiftKey ? "saveAs" : "save",
        o: "open",
        p: "print",
        f: "find",
        h: "find",
        n: "newTab",
      };
      const action = actions[key];
      if (!action) return;
      e.preventDefault();
      env.callbacksRef.current.onShortcut(action);
    });

    // A dropped file would otherwise navigate the frame away from the document.
    const blockFileDrop = (event: Event) => {
      if ((event as DragEvent).dataTransfer?.types.includes("Files")) event.preventDefault();
    };
    listen(doc, "dragover", blockFileDrop);
    listen(doc, "drop", blockFileDrop);

    const trackSelection = () => {
      const sel = win.getSelection();
      if (!sel || sel.rangeCount === 0) return;
      const range = sel.getRangeAt(0);
      if (!doc.body.contains(range.commonAncestorContainer)) return;
      lastRange = range.cloneRange();
      updateSlash(false);
      notify();
    };
    // Registered first so the notification below reflects the cleared state.
    listen(doc, "selectionchange", () => dropStaleCellSelection(doc));
    listen(doc, "selectionchange", trackSelection);
    listen(doc, "mouseup", trackSelection);
    listen(doc, "keyup", trackSelection);
    // Keeps the Shift+Click anchor in step with keyboard caret movement.
    listen(doc, "keyup", () => {
      activeCellRef = currentCell();
    });

    listen(doc, "compositionstart", () => {
      // The DOM is still untouched here, unlike in the composition's `beforeinput`.
      if (env.callbacksRef.current.editorMode === "edit") snapshotTyping("insert");
      s.composing = true;
    });
    listen(doc, "compositionend", () => {
      s.composing = false;
      scheduleSync();
    });
    listen(doc, "input", (event) => {
      // Fresh edits invalidate the redo history; native undo/redo must not.
      if (!(event as InputEvent).inputType?.startsWith("history")) redoStackRef.current = [];
      updateSlash(true);
      // Stay dirty while composing so an explicit flush or blur still picks it up.
      if (s.composing) s.dirty = true;
      else scheduleSync();
    });
    listen(win, "blur", flushIfDirty);
    listen(win, "resize", scheduleMeasure);
    // Late-loading images do not mutate the DOM.
    listen(doc, "load", scheduleMeasure, { capture: true });

    const resizeObserver = new ResizeObserver(scheduleMeasure);
    resizeObserver.observe(doc.documentElement);
    const mutationObserver = new MutationObserver(scheduleMeasure);
    mutationObserver.observe(doc.body, { childList: true, subtree: true, characterData: true });
    s.cleanups.push(
      () => resizeObserver.disconnect(),
      () => mutationObserver.disconnect(),
    );

    measureHeight();
    void doc.fonts?.ready.then(() => {
      if (session === s) measureHeight();
    });
    env.callbacksRef.current.onControllerReady(controller);
    const detected = dom.detectPageSetupFromHtml(doc, win);
    if (detected) env.callbacksRef.current.onDetectedPageSetup?.(detected);
    notify();
  };

  /** Floating UI is positioned in parent viewport coordinates, so it must follow scrolling. */
  const handleScroll = () => {
    emitPages();
    if (slashStateRef) updateSlash(false);
    const sel = session?.win.getSelection();
    if (sel && !sel.isCollapsed) notify();
  };

  return {
    handleLoad,
    detach,
    flushIfDirty,
    applyEditable,
    measureHeight,
    emitPages,
    handleScroll,
    tabId: () => session?.tabId ?? null,
  };
}

export default function HtmlVisualCanvas(props: HtmlVisualCanvasProps) {
  const { tabId, rawHtml, zoom, editorMode } = props;
  const containerRef = useRef<HTMLDivElement>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const callbacksRef = useRef<HtmlVisualCanvasProps>(props);
  const loadedRef = useRef<LoadedState>(null);
  const doctypeRef = useRef<string>("<!DOCTYPE html>");
  const origEditableRef = useRef<string | null>(null);
  const lastTypingSnapRef = useRef<number>(0);

  const [size, setSize] = useState({ width: 960, height: 800 });
  const [frameHeight, setFrameHeight] = useState(400);

  const baseWidth = Math.max(size.width, 920);
  const scale = Math.max(0.25, zoom / 100);
  const effectiveHeight = Math.max(frameHeight, size.height / scale);
  const viewRef = useRef({ scale, height: size.height });

  const [engine] = useState(() =>
    createEngine({
      iframeRef,
      containerRef,
      callbacksRef,
      viewRef,
      loadedRef,
      doctypeRef,
      origEditableRef,
      lastTypingSnapRef,
      setFrameHeight: (height) =>
        setFrameHeight((previous) => (Math.abs(previous - height) >= 1 ? height : previous)),
    }),
  );

  useEffect(() => {
    callbacksRef.current = props;
  });

  // Declared before the srcdoc effect so the load listener is always in place.
  useEffect(() => {
    const container = containerRef.current;
    const iframe = iframeRef.current;
    if (!container || !iframe) return;

    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      callbacksRef.current.onZoomDelta(event.deltaY < 0 ? 10 : -10);
    };
    let frame = 0;
    const onScroll = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        engine.handleScroll();
      });
    };
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) setSize({ width, height });
    });

    observer.observe(container);
    container.addEventListener("wheel", onWheel, { passive: false });
    container.addEventListener("scroll", onScroll, { passive: true });
    iframe.addEventListener("load", engine.handleLoad);

    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      container.removeEventListener("wheel", onWheel);
      container.removeEventListener("scroll", onScroll);
      iframe.removeEventListener("load", engine.handleLoad);
      engine.flushIfDirty();
      engine.detach();
      // Force a reload if the effects run again (StrictMode).
      loadedRef.current = null;
    };
  }, [engine]);

  useEffect(() => {
    const iframe = iframeRef.current;
    const loaded = loadedRef.current;
    if (!iframe || (loaded && loaded.tabId === tabId && loaded.lastHtml === rawHtml)) return;

    // Keep pending edits of the tab being left; an external change to the same tab wins.
    if (engine.tabId() !== tabId) engine.flushIfDirty();
    engine.detach();

    // Comments such as `<!-- saved from url=... -->` may precede the doctype.
    const match = rawHtml.match(/^(?:\s|<!--[\s\S]*?-->)*(<!DOCTYPE[^>]*>)/i);
    doctypeRef.current = match ? match[1] : "";
    loadedRef.current = { tabId, lastHtml: rawHtml };
    iframe.srcdoc = rawHtml;
  }, [engine, tabId, rawHtml]);

  useEffect(() => {
    engine.applyEditable(editorMode);
  }, [engine, editorMode]);

  useEffect(() => {
    viewRef.current = { scale, height: size.height };
    engine.measureHeight();
  }, [engine, scale, size.height, baseWidth]);

  return (
    <div
      ref={containerRef}
      className="relative min-h-0 flex-1 overflow-auto bg-[#eef1f5] dark:bg-[#0f172a] [.theme-sepia_&]:bg-[#e9e0cf]"
    >
      <div
        style={{
          width: baseWidth * scale,
          height: effectiveHeight * scale,
          margin: "0 auto",
          position: "relative",
        }}
      >
        <iframe
          ref={iframeRef}
          title="HTML 원본 비주얼 편집기"
          sandbox="allow-same-origin"
          scrolling="no"
          style={{
            width: baseWidth,
            height: effectiveHeight,
            transform: `scale(${scale})`,
            transformOrigin: "top left",
            border: 0,
            display: "block",
            backgroundColor: "#ffffff",
          }}
        />
      </div>
    </div>
  );
}
