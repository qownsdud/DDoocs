/**
 * Pure DOM rich editing helpers for the native HTML engine.
 * `doc`/`win` usually belong to an iframe, so elements are detected by
 * nodeType/tagName rather than `instanceof`.
 */
import katex from "katex";
import type { TableBorderPreset } from "../extensions/EnhancedTable";
import type { PageSetup, ParagraphStyle, TextStyle } from "../types/document";
import type { HtmlActiveImage, HtmlTrackedChange } from "../types/htmlEditor";

const BLOCK_SELECTOR = "p,h1,h2,h3,h4,h5,h6,li,blockquote,pre,td,th,div";
const STRUCTURAL_SELECTOR = `${BLOCK_SELECTOR},ul,ol,table,section,article,header,footer,main,aside,nav,figure`;
const SPLITTABLE_SELECTOR = "p,h1,h2,h3,h4,h5,h6,pre";
const RAW_TEXT_SELECTOR = "style,script,noscript";
const STRUCTURAL_PARENTS = new Set(["TABLE", "THEAD", "TBODY", "TFOOT", "TR", "COLGROUP", "UL", "OL"]);
const REUSABLE_SPAN_ATTRS = new Set(["style", "data-letter-spacing-pct", "data-char-scale-pct"]);
const PX_TO_MM = 25.4 / 96;

/* ------------------------------------------------------------------ */
/* Internal helpers                                                     */
/* ------------------------------------------------------------------ */

function isElement(node: Node | null | undefined): node is HTMLElement {
  return !!node && node.nodeType === 1;
}

function elementOf(node: Node | null): HTMLElement | null {
  if (!node) return null;
  return isElement(node) ? node : node.parentElement;
}

function getRange(doc: Document, win: Window): Range | null {
  const selection = win.getSelection();
  if (!doc.body || !selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  return doc.body.contains(range.commonAncestorContainer) ? range : null;
}

function setRange(win: Window, range: Range): void {
  const selection = win.getSelection();
  if (!selection) return;
  selection.removeAllRanges();
  selection.addRange(range);
}

function placeCaret(doc: Document, win: Window, target: Node, atEnd = false): void {
  const range = doc.createRange();
  range.selectNodeContents(target);
  range.collapse(!atEnd);
  setRange(win, range);
}

function unwrap(el: Element): void {
  const parent = el.parentNode;
  if (!parent) return;
  while (el.firstChild) parent.insertBefore(el.firstChild, el);
  parent.removeChild(el);
}

function attrSelector(name: string, value: string): string {
  return `[${name}="${value.replace(/["\\]/g, "\\$&")}"]`;
}

interface TextSlice {
  node: Text;
  start: number;
  end: number;
}

/** Snapshot of the non-empty text slices covered by `range`. */
function textSlices(doc: Document, range: Range): TextSlice[] {
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  const slices: TextSlice[] = [];
  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    const node = current as Text;
    const parent = node.parentElement;
    if (!parent || parent.closest(RAW_TEXT_SELECTOR) || !range.intersectsNode(node)) continue;
    const start = node === range.startContainer ? range.startOffset : 0;
    const end = node === range.endContainer ? range.endOffset : node.length;
    if (end > start) slices.push({ node, start, end });
  }
  return slices;
}

function isReusableSpan(el: HTMLElement): boolean {
  return (
    el.tagName === "SPAN" &&
    el.childNodes.length === 1 &&
    Array.from(el.attributes).every((attr) => REUSABLE_SPAN_ATTRS.has(attr.name))
  );
}

function wrapSlices(
  doc: Document,
  win: Window,
  applyStyle: (span: HTMLSpanElement) => void,
  reuseSpans: boolean,
): HTMLSpanElement[] {
  const range = getRange(doc, win);
  if (!range || range.collapsed) return [];

  const slices = textSlices(doc, range).filter(({ node }) => {
    const parent = node.parentElement;
    if (!parent || parent.closest('[contenteditable="false"]')) return false;
    // Wrapping inter-row/inter-item whitespace would break table and list structure.
    return !(STRUCTURAL_PARENTS.has(parent.tagName) && node.data.trim() === "");
  });

  const spans: HTMLSpanElement[] = [];
  for (const { node, start, end } of slices) {
    let target = node;
    if (end < target.length) target.splitText(end);
    if (start > 0) target = target.splitText(start);
    const parent = target.parentElement;
    if (!parent) continue;
    let span: HTMLSpanElement;
    if (reuseSpans && isReusableSpan(parent)) {
      span = parent as HTMLSpanElement;
    } else {
      span = doc.createElement("span");
      parent.insertBefore(span, target);
      span.appendChild(target);
    }
    applyStyle(span);
    spans.push(span);
  }

  const first = spans[0];
  const last = spans[spans.length - 1];
  if (first && last) {
    const next = doc.createRange();
    next.setStart(first.firstChild ?? first, 0);
    const tail = last.lastChild ?? last;
    next.setEnd(tail, tail.nodeType === 3 ? (tail as Text).length : tail.childNodes.length);
    setRange(win, next);
  }
  return spans;
}

/** Decorations currently in effect on `el`, including those propagated from ancestors. */
function activeDecorations(doc: Document, win: Window, el: HTMLElement): { underline: boolean; strike: boolean } {
  let underline = false;
  let strike = false;
  for (let node: HTMLElement | null = el; node && node !== doc.body; node = node.parentElement) {
    const line = `${win.getComputedStyle(node).textDecorationLine} ${node.style.textDecoration}`;
    underline ||= line.includes("underline");
    strike ||= line.includes("line-through");
  }
  return { underline, strike };
}

function isLayoutWrapper(el: HTMLElement): boolean {
  if (el.classList.contains("page") || el.classList.contains("page-content")) return true;
  return el.tagName === "DIV" && el.querySelector(STRUCTURAL_SELECTOR) !== null;
}

function closestBlock(doc: Document, node: Node): HTMLElement | null {
  const block = elementOf(node)?.closest<HTMLElement>(BLOCK_SELECTOR) ?? null;
  if (!block || block === doc.body || !doc.body.contains(block) || isLayoutWrapper(block)) return null;
  return block;
}

const BLOCK_TAGS = /^(ADDRESS|ARTICLE|ASIDE|BLOCKQUOTE|DIV|DL|FIGURE|FOOTER|H[1-6]|HEADER|HR|MAIN|NAV|OL|P|PRE|SECTION|TABLE|UL)$/;

function hasVisibleContent(el: Element): boolean {
  return (el.textContent ?? "") !== "" || el.querySelector("img,br,input,table,[data-type]") !== null;
}

/** Replaces the selection with `html` and returns the inserted top-level nodes. */
function insertFragment(doc: Document, win: Window, html: string): Node[] {
  if (!doc.body) return [];
  let range = getRange(doc, win);
  if (!range) {
    const contents = doc.querySelectorAll<HTMLElement>(".page-content");
    range = doc.createRange();
    range.selectNodeContents(contents[contents.length - 1] ?? doc.body);
    range.collapse(false);
  }

  const locked = elementOf(range.startContainer)?.closest('[contenteditable="false"]');
  if (locked && locked !== doc.body && doc.body.contains(locked)) {
    range.setStartAfter(locked);
    range.collapse(true);
  }

  range.deleteContents();
  const fragment = range.createContextualFragment(html);
  const nodes = Array.from(fragment.childNodes);
  if (nodes.length === 0) return nodes;

  const host = elementOf(range.startContainer)?.closest<HTMLElement>(SPLITTABLE_SELECTOR) ?? null;
  const insertsBlock = nodes.some((node) => isElement(node) && BLOCK_TAGS.test(node.tagName));

  if (insertsBlock && host && host !== doc.body && host.parentNode && doc.body.contains(host)) {
    // A paragraph cannot contain blocks: split it around the inserted content.
    const tailRange = doc.createRange();
    tailRange.setStart(range.startContainer, range.startOffset);
    tailRange.setEnd(host, host.childNodes.length);
    const tail = host.cloneNode(false) as HTMLElement;
    tail.removeAttribute("id");
    tail.appendChild(tailRange.extractContents());
    host.after(fragment, ...(hasVisibleContent(tail) ? [tail] : []));
    if (!hasVisibleContent(host)) host.remove();
  } else {
    range.insertNode(fragment);
  }

  const last = nodes[nodes.length - 1];
  if (last?.parentNode) {
    const caret = doc.createRange();
    caret.setStartAfter(last);
    caret.collapse(true);
    setRange(win, caret);
  }
  return nodes;
}

/* ------------------------------------------------------------------ */
/* Strings / URLs                                                       */
/* ------------------------------------------------------------------ */

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

export function sanitizeUrl(url: string, allowDataImage = false): string | null {
  const trimmed = url.trim();
  // Browsers ignore control characters and whitespace inside a scheme.
  const compact = trimmed.replace(/[\u0000-\u0020]/g, "");
  if (!compact) return null;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(compact)?.[1]?.toLowerCase();
  if (!scheme) return trimmed;
  if (["http", "https", "mailto", "tel"].includes(scheme)) return trimmed;
  if (allowDataImage && /^data:image\//i.test(compact)) return trimmed;
  return null;
}

/* ------------------------------------------------------------------ */
/* Text style                                                           */
/* ------------------------------------------------------------------ */

export function wrapSelectionWithSpan(
  doc: Document,
  win: Window,
  applyStyle: (span: HTMLSpanElement) => void,
): HTMLSpanElement[] {
  return wrapSlices(doc, win, applyStyle, false);
}

export function applyTextStyle(doc: Document, win: Window, style: Partial<TextStyle>): void {
  const range = getRange(doc, win);
  if (!range || Object.keys(style).length === 0) return;

  const apply = (span: HTMLSpanElement): void => {
    const css = span.style;
    if (style.fontFamily !== undefined) css.fontFamily = style.fontFamily;
    if (style.bold !== undefined) css.fontWeight = style.bold ? "700" : "400";
    if (style.italic !== undefined) css.fontStyle = style.italic ? "italic" : "normal";
    if (style.underline !== undefined || style.strikethrough !== undefined) {
      const current = activeDecorations(doc, win, span);
      const lines: string[] = [];
      if (style.underline ?? current.underline) lines.push("underline");
      if (style.strikethrough ?? current.strike) lines.push("line-through");
      css.textDecoration = lines.join(" ") || "none";
    }
    if (style.color !== undefined) css.color = style.color ?? "inherit";
    if (style.highlight !== undefined) css.backgroundColor = style.highlight ?? "transparent";
    if (style.letterSpacingPct !== undefined) {
      const pct = style.letterSpacingPct;
      css.letterSpacing = `${pct / 100}em`;
      span.setAttribute("data-letter-spacing-pct", String(pct));
    }
    if (style.charScalePct !== undefined) {
      const pct = style.charScalePct;
      if (Math.abs(pct - 100) < 0.1) {
        css.transform = "";
        css.transformOrigin = "";
        css.display = "";
      } else {
        css.display = "inline-block";
        css.transform = `scaleX(${pct / 100})`;
        css.transformOrigin = "left center";
      }
      span.setAttribute("data-char-scale-pct", String(pct));
    }
    if (style.superscript !== undefined || style.subscript !== undefined) {
      const align = style.superscript ? "super" : style.subscript ? "sub" : "baseline";
      css.verticalAlign = align;
      css.fontSize = align === "baseline" ? "" : "smaller";
    }
    // Applied last so an explicit size wins over the super/subscript shrink.
    if (style.fontSizePt !== undefined) css.fontSize = `${style.fontSizePt}pt`;
  };

  if (range.collapsed) {
    const supported = [
      style.letterSpacingPct,
      style.charScalePct,
      style.fontSizePt,
      style.fontFamily,
      style.color,
      style.highlight,
    ].some((value) => value !== undefined);
    const span = elementOf(range.startContainer)?.closest<HTMLSpanElement>("span");
    if (supported && span && doc.body.contains(span) && !span.closest('[contenteditable="false"]')) apply(span);
    return;
  }

  const spans = wrapSlices(doc, win, apply, true);
  if (style.link === undefined) return;
  if (style.link === null) {
    unlinkSelection(doc, win);
    return;
  }
  const href = sanitizeUrl(style.link);
  if (!href) return;
  for (const span of spans) {
    const existing = span.closest("a");
    const anchor = existing ?? doc.createElement("a");
    anchor.setAttribute("href", href);
    anchor.setAttribute("target", "_blank");
    anchor.setAttribute("rel", "noopener noreferrer");
    if (!existing) {
      span.replaceWith(anchor);
      anchor.appendChild(span);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Paragraph style                                                      */
/* ------------------------------------------------------------------ */

export function getSelectedBlockElements(doc: Document, win: Window): HTMLElement[] {
  const range = getRange(doc, win);
  if (!range) return [];

  if (range.collapsed) {
    const container = range.startContainer;
    const child = isElement(container) ? container.childNodes[range.startOffset] : undefined;
    const block = closestBlock(doc, container) ?? (child ? closestBlock(doc, child) : null);
    return block ? [block] : [];
  }

  const found = new Set<HTMLElement>();
  for (const { node } of textSlices(doc, range)) {
    if (node.data.trim() === "" && STRUCTURAL_PARENTS.has(node.parentElement?.tagName ?? "")) continue;
    const block = closestBlock(doc, node);
    if (block) found.add(block);
  }
  // Blocks without text (empty lines, image-only paragraphs).
  doc.body.querySelectorAll<HTMLElement>(BLOCK_SELECTOR).forEach((el) => {
    if (el.textContent === "" && !el.querySelector(STRUCTURAL_SELECTOR) && !isLayoutWrapper(el) && range.intersectsNode(el)) {
      found.add(el);
    }
  });
  return Array.from(found).sort((a, b) =>
    a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1,
  );
}

export function applyParagraphStyle(doc: Document, win: Window, style: Partial<ParagraphStyle>): void {
  for (const el of getSelectedBlockElements(doc, win)) {
    const css = el.style;
    if (style.align !== undefined) {
      const distribute = style.align === "distribute";
      css.textAlign = distribute ? "justify" : style.align;
      css.textAlignLast = distribute ? "justify" : "";
    }
    if (style.lineHeight !== undefined) css.lineHeight = `${style.lineHeight}%`;
    if (style.spaceBeforePt !== undefined) css.marginTop = `${style.spaceBeforePt}pt`;
    if (style.spaceAfterPt !== undefined) css.marginBottom = `${style.spaceAfterPt}pt`;
    if (style.indentLeftPt !== undefined) css.paddingLeft = `${style.indentLeftPt}pt`;
    if (style.indentFirstLinePt !== undefined) css.textIndent = `${style.indentFirstLinePt}pt`;
    if (style.backgroundColor !== undefined) css.backgroundColor = style.backgroundColor ?? "";
    if (style.borderLeftColor !== undefined) {
      css.borderLeft = style.borderLeftColor ? `3px solid ${style.borderLeftColor}` : "";
    }
    if (style.borderBottomColor !== undefined) {
      css.borderBottom = style.borderBottomColor
        ? `${style.borderBottomWidthPt ?? 1}pt solid ${style.borderBottomColor}`
        : "";
    }
  }
}

/* ------------------------------------------------------------------ */
/* Task list                                                            */
/* ------------------------------------------------------------------ */

function createTaskItem(doc: Document): { li: HTMLLIElement; span: HTMLSpanElement } {
  const li = doc.createElement("li");
  const label = doc.createElement("label");
  label.setAttribute("style", "display:inline-flex;align-items:center;gap:6px;");
  const checkbox = doc.createElement("input");
  checkbox.setAttribute("type", "checkbox");
  checkbox.setAttribute("style", "margin:0;cursor:pointer;");
  const span = doc.createElement("span");
  label.append(checkbox, span);
  li.appendChild(label);
  return { li, span };
}

function createTaskList(doc: Document): HTMLUListElement {
  const ul = doc.createElement("ul");
  ul.setAttribute("data-type", "taskList");
  ul.setAttribute("style", "list-style:none;padding-left:0;margin:6px 0;");
  return ul;
}

export function toggleTaskList(doc: Document, win: Window): void {
  const range = getRange(doc, win);
  if (!range) return;

  const item = elementOf(range.startContainer)?.closest<HTMLElement>('ul[data-type="taskList"] > li');
  const list = item?.parentElement;
  if (item && list) {
    const content = item.cloneNode(true) as HTMLElement;
    content.querySelectorAll('input[type="checkbox"]').forEach((input) => input.remove());
    content.querySelectorAll(":scope > label").forEach(unwrap);
    content.querySelectorAll(":scope > span, :scope > div").forEach(unwrap);
    const nodes: Node[] = [];
    let paragraph: HTMLParagraphElement | null = null;
    for (const child of Array.from(content.childNodes)) {
      if (isElement(child) && BLOCK_TAGS.test(child.tagName)) {
        nodes.push(child);
        paragraph = null;
        continue;
      }
      if (!paragraph) {
        paragraph = doc.createElement("p");
        nodes.push(paragraph);
      }
      paragraph.appendChild(child);
    }
    if (nodes.length === 0) nodes.push(doc.createElement("p"));
    const first = nodes[0] as HTMLElement;
    if (!hasVisibleContent(first)) first.appendChild(doc.createElement("br"));
    list.after(...nodes);
    // `list.after` put the paragraph directly behind the list; trailing items go after it.
    const rest = list.cloneNode(false) as Element;
    rest.removeAttribute("id");
    while (item.nextElementSibling) rest.appendChild(item.nextElementSibling);
    if (rest.firstElementChild) (nodes[nodes.length - 1] as ChildNode).after(rest);
    item.remove();
    if (!list.firstElementChild) list.remove();
    placeCaret(doc, win, first, hasVisibleContent(first) && first.textContent !== "");
    return;
  }

  const blocks = getSelectedBlockElements(doc, win);
  if (blocks.length === 0) {
    const inserted = insertFragment(doc, win, '<ul data-type="taskList" style="list-style:none;padding-left:0;margin:6px 0;"></ul>');
    const ul = inserted.find(isElement);
    if (!ul) return;
    const { li, span } = createTaskItem(doc);
    span.appendChild(doc.createElement("br"));
    ul.appendChild(li);
    placeCaret(doc, win, span);
    return;
  }

  let ul: HTMLUListElement | null = null;
  let caretTarget: HTMLSpanElement | null = null;
  for (const block of blocks) {
    if (block.closest('ul[data-type="taskList"]')) continue;
    const { li, span } = createTaskItem(doc);
    while (block.firstChild) span.appendChild(block.firstChild);
    if (!span.firstChild) span.appendChild(doc.createElement("br"));

    if (block.tagName === "TD" || block.tagName === "TH") {
      const cellList = createTaskList(doc);
      cellList.appendChild(li);
      block.appendChild(cellList);
      ul = null;
    } else {
      const parentList = block.tagName === "LI" ? block.parentElement : null;
      // The anchor is the node the new list takes the place of.
      const anchor: Element = parentList ?? block;
      const adjacent = ul && (anchor.previousElementSibling === ul || block.previousElementSibling === ul);
      if (!ul || !adjacent) {
        ul = createTaskList(doc);
        if (parentList) parentList.after(ul);
        else block.before(ul);
      }
      ul.appendChild(li);
      if (parentList) {
        // Items after `block` stay in a list following the task list.
        const rest = parentList.cloneNode(false) as Element;
        rest.removeAttribute("id");
        while (block.nextElementSibling) rest.appendChild(block.nextElementSibling);
        if (rest.firstElementChild) ul.after(rest);
        block.remove();
        if (!parentList.firstElementChild) parentList.remove();
      } else {
        block.remove();
      }
    }
    caretTarget = span;
  }
  if (caretTarget) placeCaret(doc, win, caretTarget, caretTarget.textContent !== "");
}

/* ------------------------------------------------------------------ */
/* Insertions                                                           */
/* ------------------------------------------------------------------ */

export function insertHtmlAtSelection(doc: Document, win: Window, html: string): void {
  insertFragment(doc, win, html);
}

export function insertCallout(doc: Document, win: Window, icon = "💡", text = "강조할 내용을 입력하세요."): void {
  insertHtmlAtSelection(
    doc,
    win,
    `<div data-type="callout" style="display:flex;gap:10px;align-items:flex-start;padding:12px 14px;margin:10px 0;border-left:4px solid #3b82f6;background:#f1f5f9;border-radius:4px;"><span contenteditable="false" style="user-select:none;line-height:1.4;">${escapeHtml(icon)}</span><div style="flex:1;min-width:0;"><p style="margin:0;">${escapeHtml(text)}</p></div></div>`,
  );
}

export function insertSmartChip(doc: Document, win: Window, chipType: "date" | "status", text: string): void {
  const colors = chipType === "date" ? "#e0f2fe;color:#0369a1" : "#dcfce7;color:#15803d";
  insertHtmlAtSelection(
    doc,
    win,
    `<span data-type="smartChip" data-chip-type="${chipType}" contenteditable="false" style="display:inline-block;padding:1px 8px;border-radius:9999px;font-size:0.9em;font-weight:500;background:${colors};">${escapeHtml(text)}</span>&nbsp;`,
  );
}

export function ensureKatexStyles(doc: Document): void {
  if (!doc.head || doc.head.querySelector('style[data-ddoocs-katex="true"]')) return;
  const rules: string[] = [];
  for (const sheet of Array.from(window.document.styleSheets)) {
    try {
      const base = sheet.href ?? window.document.baseURI;
      for (const rule of Array.from(sheet.cssRules)) {
        const text = rule.cssText;
        const isFont = text.startsWith("@font-face") && text.includes("KaTeX");
        if (!isFont && !text.includes(".katex")) continue;
        // Relative font URLs must keep resolving against the source stylesheet.
        rules.push(
          text.replace(/url\((["']?)(?!data:)([^"')]+)\1\)/g, (match, _quote: string, url: string) => {
            try {
              return `url("${new URL(url, base).href}")`;
            } catch {
              return match;
            }
          }),
        );
      }
    } catch {
      // Cross-origin stylesheet: its rules are not readable.
    }
  }
  if (rules.length === 0) return;
  const style = doc.createElement("style");
  style.setAttribute("data-ddoocs-katex", "true");
  style.textContent = rules.join("\n");
  doc.head.appendChild(style);
}

export function insertMath(
  doc: Document,
  win: Window,
  latex: string,
  mode: "inline" | "block",
  editTargetId?: string,
): void {
  ensureKatexStyles(doc);
  const rendered = katex.renderToString(latex, { throwOnError: false, displayMode: mode === "block" });
  const css = `cursor:pointer;${mode === "block" ? "display:block;text-align:center;margin:10px 0;" : "display:inline-block;padding:0 2px;"}`;

  const target = editTargetId ? doc.querySelector(attrSelector("data-math-id", editTargetId)) : null;
  if (target) {
    target.setAttribute("data-latex", latex);
    target.setAttribute("data-mode", mode);
    target.setAttribute("style", css);
    target.innerHTML = rendered;
    return;
  }
  insertHtmlAtSelection(
    doc,
    win,
    `<span data-type="math" data-math-id="${crypto.randomUUID()}" data-mode="${mode}" data-latex="${escapeHtml(latex)}" contenteditable="false" style="${css}">${rendered}</span>`,
  );
}

/** True for a fragment or element holding nothing but whitespace and empty wrappers. */
function isBlankContent(node: ParentNode & Node): boolean {
  return (node.textContent ?? "").trim() === "" && node.querySelector("img,br,hr,input,table,[data-type]") === null;
}

/** Moves everything behind the caret out of `content` and returns it. */
function extractPageTail(doc: Document, range: Range, content: HTMLElement): DocumentFragment {
  const block = closestBlock(doc, range.endContainer);
  const tailRange = doc.createRange();
  tailRange.setStart(range.endContainer, range.endOffset);
  tailRange.setEnd(content, content.childNodes.length);
  const tail = tailRange.extractContents();
  // A split at a block edge leaves an empty shell on one side of the break.
  if (block && content.contains(block) && isBlankContent(block)) block.appendChild(doc.createElement("br"));
  while (tail.firstElementChild && isBlankContent(tail.firstElementChild) && !tail.firstElementChild.matches("br,img,hr,input,table,[data-type]")) {
    tail.firstElementChild.remove();
  }
  return tail;
}

export function insertPageBreak(doc: Document, win: Window): void {
  const pages = doc.querySelectorAll<HTMLElement>(".page");
  if (pages.length > 0) {
    const range = getRange(doc, win);
    const start = range ? elementOf(range.startContainer) : null;
    const page = start?.closest<HTMLElement>(".page") || pages[pages.length - 1];
    if (!page) return;
    const section = doc.createElement("section");
    section.className = "page";
    section.innerHTML = '<div class="page-content"></div>';
    const next = section.firstElementChild as HTMLElement;
    const content = range ? elementOf(range.endContainer)?.closest<HTMLElement>(".page-content") : null;
    if (range && content && page.contains(content)) next.appendChild(extractPageTail(doc, range, content));
    if (isBlankContent(next)) next.innerHTML = "<p><br></p>";
    page.after(section);
    // Descend to the first editable position so typing stays inside a block.
    let target: Element = next;
    while (
      target.firstElementChild &&
      !target.firstElementChild.matches('br,img,hr,input,[contenteditable="false"]')
    ) {
      target = target.firstElementChild;
    }
    placeCaret(doc, win, target);
    return;
  }
  const nodes = insertFragment(
    doc,
    win,
    '<div data-type="pageBreak" contenteditable="false" style="page-break-after:always;break-after:page;border-top:1px dashed #94a3b8;margin:16px 0;height:1px;"></div><p><br></p>',
  );
  const paragraph = nodes[nodes.length - 1];
  if (paragraph) placeCaret(doc, win, paragraph);
}

function tableBorderCss(preset: TableBorderPreset, firstRow: boolean, lastRow: boolean, firstCol: boolean, lastCol: boolean): string {
  const thin = "0.5pt solid #475569";
  const outer = "1pt solid #334155";
  const govThick = "1.5pt solid #1e3a8a";
  const govInner = "0.5pt solid #cbd5e1";
  const sides: [string, boolean, boolean][] = [
    ["top", true, firstRow],
    ["bottom", true, lastRow],
    ["left", false, firstCol],
    ["right", false, lastCol],
  ];
  return sides
    .map(([side, horizontal, onEdge]) => {
      let border = "none";
      if (preset === "all") border = thin;
      else if (preset === "gov" && horizontal) border = onEdge ? govThick : govInner;
      else if (preset === "horizontal" && horizontal) border = thin;
      else if (preset === "outer" && onEdge) border = outer;
      return `border-${side}:${border};`;
    })
    .join("");
}

export function insertTableHtml(
  doc: Document,
  win: Window,
  rows: number,
  cols: number,
  withHeader = true,
  borderPreset: TableBorderPreset = "all",
): void {
  const clamp = (n: number, max: number) => Math.min(max, Math.max(1, Math.floor(n) || 1));
  const rowCount = clamp(rows, 20);
  const colCount = clamp(cols, 12);

  const renderRow = (row: number): string => {
    const header = withHeader && row === 0;
    const tag = header ? "th" : "td";
    const cells = Array.from({ length: colCount }, (_, col) => {
      const borders = tableBorderCss(borderPreset, row === 0, row === rowCount - 1, col === 0, col === colCount - 1);
      const headerCss = header ? "background-color:#f1f5f9;font-weight:700;text-align:center;" : "";
      return `<${tag} style="${borders}padding:4pt;vertical-align:middle;${headerCss}"><br></${tag}>`;
    });
    return `<tr>${cells.join("")}</tr>`;
  };

  const all = Array.from({ length: rowCount }, (_, row) => renderRow(row));
  const head = withHeader ? `<thead>${all[0]}</thead>` : "";
  const body = (withHeader ? all.slice(1) : all).join("");
  insertHtmlAtSelection(
    doc,
    win,
    `<table style="width:100%;border-collapse:collapse;table-layout:fixed;margin:8px 0;">${head}${body ? `<tbody>${body}</tbody>` : ""}</table><p><br></p>`,
  );
}

export function insertImageHtml(
  doc: Document,
  win: Window,
  src: string,
  alt = "",
  opts?: { widthMm?: number; align?: "left" | "center" | "right" },
): void {
  const safe = sanitizeUrl(src, true);
  if (!safe) return;
  let css = opts?.widthMm ? `width:${opts.widthMm}mm;max-width:100%;height:auto;` : "max-width:100%;height:auto;";
  if (opts?.align === "center") css += "display:block;margin:8px auto;";
  else if (opts?.align === "right") css += "display:block;margin:8px 0 8px auto;";
  else if (opts?.align === "left") css += "display:block;margin:8px auto 8px 0;";
  insertHtmlAtSelection(doc, win, `<img src="${escapeHtml(safe)}" alt="${escapeHtml(alt)}" style="${css}" />`);
}

/* ------------------------------------------------------------------ */
/* Links                                                                */
/* ------------------------------------------------------------------ */

function setLinkAttributes(anchor: Element, href: string): void {
  anchor.setAttribute("href", href);
  anchor.setAttribute("target", "_blank");
  anchor.setAttribute("rel", "noopener noreferrer");
}

export function insertLinkHtml(doc: Document, win: Window, href: string, text?: string): void {
  const safe = sanitizeUrl(href, false);
  if (!safe) return;
  const range = getRange(doc, win);

  if (range) {
    const startLink = elementOf(range.startContainer)?.closest("a");
    const endLink = elementOf(range.endContainer)?.closest("a");
    if (startLink && startLink === endLink) {
      setLinkAttributes(startLink, safe);
      if (text && text !== startLink.textContent) startLink.textContent = text;
      return;
    }
  }

  if (range && !range.collapsed && !text) {
    const spans = wrapSelectionWithSpan(doc, win, () => {});
    if (spans.length > 0) {
      const anchors = spans.map((span) => {
        const existing = span.closest("a");
        const anchor = existing ?? doc.createElement("a");
        setLinkAttributes(anchor, safe);
        if (existing) {
          unwrap(span);
        } else {
          while (span.firstChild) anchor.appendChild(span.firstChild);
          span.replaceWith(anchor);
        }
        return anchor;
      });
      const first = anchors[0];
      const last = anchors[anchors.length - 1];
      if (first && last) {
        const next = doc.createRange();
        next.setStart(first, 0);
        next.setEnd(last, last.childNodes.length);
        setRange(win, next);
      }
    } else {
      const anchor = doc.createElement("a");
      setLinkAttributes(anchor, safe);
      anchor.appendChild(range.extractContents());
      range.insertNode(anchor);
    }
    return;
  }

  insertHtmlAtSelection(
    doc,
    win,
    `<a href="${escapeHtml(safe)}" target="_blank" rel="noopener noreferrer">${escapeHtml(text || safe)}</a>`,
  );
}

export function unlinkSelection(doc: Document, win: Window): void {
  const range = getRange(doc, win);
  if (!range) return;
  const anchors = new Set<Element>();
  for (const node of [range.startContainer, range.endContainer]) {
    const anchor = elementOf(node)?.closest("a");
    if (anchor) anchors.add(anchor);
  }
  if (!range.collapsed) {
    doc.body.querySelectorAll("a").forEach((anchor) => {
      if (range.intersectsNode(anchor)) anchors.add(anchor);
    });
  }
  anchors.forEach(unwrap);
}

/* ------------------------------------------------------------------ */
/* Images                                                               */
/* ------------------------------------------------------------------ */

export function getActiveImage(el: Element | null): HtmlActiveImage | null {
  if (!el || el.tagName !== "IMG") return null;
  const img = el as HTMLImageElement;
  const image: HtmlActiveImage = { src: img.getAttribute("src") ?? "", alt: img.getAttribute("alt") ?? "" };

  const width = img.style.width;
  const value = Number.parseFloat(width);
  if (Number.isFinite(value)) {
    if (width.endsWith("mm")) image.widthMm = value;
    else if (width.endsWith("px")) image.widthMm = Math.round(value * PX_TO_MM * 10) / 10;
  }

  const { display, marginLeft, marginRight } = img.style;
  if (display === "block") {
    if (marginLeft === "auto" && marginRight === "auto") image.align = "center";
    else if (marginLeft === "auto") image.align = "right";
    else if (marginRight === "auto") image.align = "left";
  }
  return image;
}

export function updateActiveImage(
  img: HTMLImageElement,
  patch: { widthMm?: number; align?: "left" | "center" | "right" },
): void {
  if (patch.widthMm !== undefined && patch.widthMm > 0) {
    img.style.width = `${patch.widthMm}mm`;
    img.style.maxWidth = "100%";
    img.style.height = "auto";
  }
  if (patch.align) {
    img.style.display = "block";
    img.style.margin =
      patch.align === "center" ? "8px auto" : patch.align === "right" ? "8px 0 8px auto" : "8px auto 8px 0";
  }
}

/* ------------------------------------------------------------------ */
/* Comments                                                             */
/* ------------------------------------------------------------------ */

export function addCommentMark(doc: Document, win: Window, commentId: string): boolean {
  const spans = wrapSelectionWithSpan(doc, win, (span) => {
    span.setAttribute("data-comment-id", commentId);
    span.setAttribute("style", "background:rgba(254,240,138,0.55);border-bottom:2px solid #eab308;");
  });
  return spans.length > 0;
}

export function scrollToComment(doc: Document, commentId: string): HTMLElement | null {
  return doc.querySelector<HTMLElement>(attrSelector("data-comment-id", commentId));
}

export function removeCommentMark(doc: Document, commentId: string): void {
  doc.querySelectorAll(attrSelector("data-comment-id", commentId)).forEach(unwrap);
  doc.body?.normalize();
}

/* ------------------------------------------------------------------ */
/* Cleanup / tracked changes                                            */
/* ------------------------------------------------------------------ */

export function collapseSpacesInHtml(doc: Document): number {
  if (!doc.body) return 0;
  const walker = doc.createTreeWalker(doc.body, NodeFilter.SHOW_TEXT);
  let count = 0;
  for (let current = walker.nextNode(); current; current = walker.nextNode()) {
    const node = current as Text;
    if (node.parentElement?.closest(`pre,code,${RAW_TEXT_SELECTOR}`)) continue;
    const next = node.data.replace(/[ \u00a0]{2,}/g, () => {
      count += 1;
      return " ";
    });
    if (next !== node.data) node.data = next;
  }
  return count;
}

const TRACKED_SELECTOR = "ins[data-change-id],del[data-change-id]";

function changeKey(el: Element): string {
  return `${el.tagName === "INS" ? "insert" : "delete"}:${el.getAttribute("data-change-id") ?? ""}`;
}

export function collectTrackedChanges(doc: Document): HtmlTrackedChange[] {
  const changes = new Map<string, HtmlTrackedChange>();
  doc.querySelectorAll(TRACKED_SELECTOR).forEach((el) => {
    const key = changeKey(el);
    const existing = changes.get(key);
    if (existing) {
      existing.text += el.textContent ?? "";
      return;
    }
    changes.set(key, {
      key,
      type: el.tagName === "INS" ? "insert" : "delete",
      author: el.getAttribute("data-change-author") ?? el.getAttribute("data-author"),
      text: el.textContent ?? "",
    });
  });
  return Array.from(changes.values());
}

export function resolveTrackedChanges(doc: Document, keys: string[], accept: boolean): void {
  const wanted = new Set(keys);
  doc.querySelectorAll(TRACKED_SELECTOR).forEach((el) => {
    if (!wanted.has(changeKey(el))) return;
    const keep = (el.tagName === "INS") === accept;
    if (keep) unwrap(el);
    else el.remove();
  });
  doc.body?.normalize();
}

/* ------------------------------------------------------------------ */
/* Page setup                                                           */
/* ------------------------------------------------------------------ */

export function applyPageSetupStyle(doc: Document, setup: PageSetup): void {
  if (!doc.head) return;
  let style = doc.head.querySelector<HTMLStyleElement>('style[data-ddoocs-page-setup="true"]');
  if (!style) {
    style = doc.createElement("style");
    style.setAttribute("data-ddoocs-page-setup", "true");
    doc.head.appendChild(style);
  }

  const short = Math.min(setup.widthMm, setup.heightMm);
  const long = Math.max(setup.widthMm, setup.heightMm);
  const landscape = setup.orientation === "landscape";
  const w = landscape ? long : short;
  const h = landscape ? short : long;
  const margins = `${setup.marginTopMm}mm ${setup.marginRightMm}mm ${setup.marginBottomMm}mm ${setup.marginLeftMm}mm`;
  const hasPage = doc.querySelector(".page") !== null;

  style.textContent = [
    `@page { size: ${w}mm ${h}mm; margin: ${hasPage ? "0" : margins}; }`,
    hasPage
      ? `.page { box-sizing: border-box; width: ${w}mm !important; min-height: ${h}mm; padding: ${margins} !important; }`
      : `body { padding: ${margins} !important; }`,
  ].join("\n");
}

export function detectPageSetupFromHtml(doc: Document, win: Window): Partial<PageSetup> | null {
  // Without an explicit paper element the body only reflects the viewport and scroll height.
  const el = doc.querySelector<HTMLElement>(".page");
  if (!el) return null;
  const computed = win.getComputedStyle(el);

  const toMm = (value: string): number | null => {
    const px = Number.parseFloat(value);
    return value.trim().endsWith("px") && Number.isFinite(px) ? Math.round(px * PX_TO_MM * 2) / 2 : null;
  };
  const size = (value: string): number | null => {
    const mm = toMm(value);
    return mm !== null && mm >= 50 && mm <= 1200 ? mm : null;
  };

  const result: Partial<PageSetup> = {};
  const width = size(computed.width);
  // min-height states the paper height; the used height grows with the content.
  const height = size(computed.minHeight) ?? size(computed.height);
  if (width !== null) result.widthMm = width;
  if (height !== null) result.heightMm = height;
  if (width !== null && height !== null) result.orientation = width > height ? "landscape" : "portrait";

  const margins = [
    ["marginTopMm", computed.paddingTop],
    ["marginRightMm", computed.paddingRight],
    ["marginBottomMm", computed.paddingBottom],
    ["marginLeftMm", computed.paddingLeft],
  ] as const;
  for (const [key, value] of margins) {
    const mm = toMm(value);
    if (mm !== null) result[key] = Math.min(80, Math.max(0, mm));
  }

  return Object.keys(result).length > 0 ? result : null;
}
