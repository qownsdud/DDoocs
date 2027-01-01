import { useEffect, useRef, useState } from "react";

import type { EditorMode } from "../types/document";
import type {
  HtmlDocMetrics,
  HtmlEditorController,
  HtmlHeadingItem,
  HtmlSelectionState,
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
}

type Ref<T> = { current: T };
type LoadedState = { tabId: string; lastHtml: string } | null;

interface EngineEnv {
  iframeRef: Ref<HTMLIFrameElement | null>;
  containerRef: Ref<HTMLDivElement | null>;
  callbacksRef: Ref<HtmlVisualCanvasProps>;
  viewRef: Ref<{ scale: number; height: number }>;
  loadedRef: Ref<LoadedState>;
  doctypeRef: Ref<string>;
  origEditableRef: Ref<string | null>;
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
const PAGE_SELECTOR = ".page, [data-page]";
const HEADING_SELECTOR = "h1, h2, h3, h4";
const FIND_SELECTOR = "mark[data-ddoocs-find]";
const EDITOR_CSS = `
[contenteditable]:focus { outline: none !important; }
mark[data-ddoocs-find="true"] { background: #fde047 !important; color: #111827 !important; border-radius: 2px; padding: 0; }
mark[data-ddoocs-find="active"] { background: #f97316 !important; color: #ffffff !important; border-radius: 2px; padding: 0; }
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

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function isSafeUrl(url: string, allowDataImage = false): string | null {
  const trimmed = url.trim();
  // Browsers ignore embedded whitespace/control characters inside a scheme.
  const compact = trimmed.replace(/[\u0000-\u0020]/g, "").toLowerCase();
  if (!compact) return null;
  const scheme = compact.match(/^([a-z][a-z0-9+.-]*):/)?.[1];
  if (!scheme || ["http", "https", "mailto", "tel"].includes(scheme)) return trimmed;
  return allowDataImage && compact.startsWith("data:image/") ? trimmed : null;
}

function elementOf(node: Node | null | undefined): Element | null {
  if (!node) return null;
  // `instanceof Element` fails across the iframe realm.
  return node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement;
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
    env.callbacksRef.current.onControllerReady(null);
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
    restoreSelection();
    const sel = s.win.getSelection();
    if (sel && sel.rangeCount === 0) {
      sel.selectAllChildren(s.doc.body);
      sel.collapseToEnd();
    }
    setStyleWithCss(s.doc, true);
    const ok = s.doc.execCommand(command, false, value);
    scheduleSync();
    notify();
    return ok;
  };

  const setFontSizePt = (pt: number) => {
    const s = session;
    if (!s || isViewMode()) return;
    restoreSelection();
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
      lastRange = range.cloneRange();
    }
    scheduleSync();
    notify();
  };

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
    return {
      bold: state("bold"),
      italic: state("italic"),
      underline: state("underline"),
      strikethrough: state("strikethrough"),
      superscript: state("superscript"),
      subscript: state("subscript"),
      align: state("justifyCenter")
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
      selectedChars: (sel?.toString() ?? "").length,
      hasSelection: Boolean(sel && !sel.isCollapsed),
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
    findMarks.forEach((mark) => mark.replaceWith(s.doc.createTextNode(replacement)));
    s.doc.body.normalize();
    findMarks = [];
    findIndex = -1;
    scheduleSync();
    notify();
    return count;
  };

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
    setFontSizePt,
    setTextColor: (color) => {
      exec("foreColor", color);
    },
    setHighlightColor: (color) => {
      exec("hiliteColor", color ?? "transparent");
    },
    setBlockTag: (tag) => {
      exec("formatBlock", tag);
    },
    setAlign: (align) => {
      const commands = {
        left: "justifyLeft",
        center: "justifyCenter",
        right: "justifyRight",
        justify: "justifyFull",
      };
      exec(commands[align]);
    },
    insertImage: (src, alt = "") => {
      const safeSrc = isSafeUrl(src, true);
      if (!safeSrc) return;
      exec(
        "insertHTML",
        `<img src="${escapeHtml(safeSrc)}" alt="${escapeHtml(alt)}" style="max-width:100%;height:auto;" />`,
      );
    },
    insertLink: (href, text) => {
      const safeHref = isSafeUrl(href);
      if (!safeHref) return;
      if (!text && lastRange && !lastRange.collapsed) {
        exec("createLink", safeHref);
        return;
      }
      exec(
        "insertHTML",
        `<a href="${escapeHtml(safeHref)}" target="_blank" rel="noopener noreferrer">${escapeHtml(text || safeHref)}</a>`,
      );
    },
    insertTable: (rows, cols) => {
      const rowCount = Math.min(20, Math.max(1, Math.floor(rows) || 1));
      const colCount = Math.min(12, Math.max(1, Math.floor(cols) || 1));
      const cell = '<td style="border:1px solid #cbd5e1;padding:6px 8px;"><br></td>';
      const row = `<tr>${cell.repeat(colCount)}</tr>`;
      exec(
        "insertHTML",
        `<table style="width:100%;border-collapse:collapse;margin:8px 0;"><tbody>${row.repeat(rowCount)}</tbody></table>`,
      );
    },
    insertHtml: (html) => {
      exec("insertHTML", html);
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
  };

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
      const anchor = elementOf(event.target as Node)?.closest("a[href]");
      if (!anchor) return;
      event.preventDefault();
      const { ctrlKey, metaKey } = event as MouseEvent;
      if (!ctrlKey && !metaKey && !isViewMode()) return;
      const url = anchor.getAttribute("href")?.trim() ?? "";
      if (/^(https?|mailto):/i.test(url)) window.open(url, "_blank", "noopener,noreferrer");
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

    listen(doc, "keydown", (event) => {
      const e = event as KeyboardEvent;
      if (!e.ctrlKey && !e.metaKey) return;
      let key = e.key.toLowerCase();
      // A Hangul layout can report jamo or be mid-composition; fall back to the physical key.
      if ((e.isComposing || !/^[a-z]$/.test(key)) && /^Key[A-Z]$/.test(e.code)) {
        key = e.code.slice(3).toLowerCase();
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
      notify();
    };
    listen(doc, "selectionchange", trackSelection);
    listen(doc, "mouseup", trackSelection);
    listen(doc, "keyup", trackSelection);

    listen(doc, "compositionstart", () => {
      s.composing = true;
    });
    listen(doc, "compositionend", () => {
      s.composing = false;
      scheduleSync();
    });
    listen(doc, "input", () => {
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
    notify();
  };

  return {
    handleLoad,
    detach,
    flushIfDirty,
    applyEditable,
    measureHeight,
    emitPages,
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
        engine.emitPages();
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
