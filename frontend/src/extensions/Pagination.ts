/**
 * Visual Pagination extension for TipTap / ProseMirror.
 *
 * Inserts non-editable spacer widget decorations between blocks, between wrapped
 * lines of textblocks that cross a page, and after explicit PageBreak nodes, so
 * content visually flows across discrete paper sheets matching `PageSetup`.
 *
 * Invariants:
 * 1. Never dispatch pagination updates while `view.composing` is true (protects Hangul IME).
 * 2. All pagination metadata transactions MUST set `addToHistory: false` and `skipTrackChanges: true`.
 * 3. Only dispatch when the computed break list differs by > 1.5px from the previous state
 *    to prevent layout thrashing loops.
 * 4. Spacer elements carry `data-ddoocs-page-spacer="true"` and are hidden under `@media print`.
 */
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey, type Transaction } from "@tiptap/pm/state";
import { TableMap } from "@tiptap/pm/tables";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

export interface PaginationConfig {
  /** Whether paged visual sheet separation is active (false in pageless or multi-column mode). */
  enabled: boolean;
  /** Full paper height in CSS px (heightMm * 96 / 25.4). */
  pageHeight: number;
  /** Top margin in CSS px. */
  marginTop: number;
  /** Bottom margin in CSS px. */
  marginBottom: number;
  /** Visual gap between separated paper sheets in CSS px (e.g. 24). */
  pageGap: number;
}

export interface PageBreakSpacer {
  /** ProseMirror document position where the spacer widget is inserted. */
  pos: number;
  /** Spacer height in CSS px (remaining page body + bottom margin + gap + top margin). */
  height: number;
  /** 1-based page number that begins right after this spacer. */
  nextPage: number;
  /** Whether triggered by an explicit `pageBreak` node (`true`) or automatic overflow (`false`). */
  explicit: boolean;
  /** Whether inserted inside a textblock to split wrapped lines across pages. */
  inline?: boolean;
  /** Whether inserted between table rows as a spacer `<tr>` element. */
  tableRow?: boolean;
  /** Number of columns spanned when `tableRow` is true. */
  colCount?: number;
}

export interface PaginationLayoutReport {
  totalPages: number;
  spacers: PageBreakSpacer[];
}

export const paginationPluginKey = new PluginKey<PaginationPluginState>("ddoocsPagination");

export interface PaginationPluginState {
  config: PaginationConfig;
  spacers: PageBreakSpacer[];
  decorations: DecorationSet;
}

export const DEFAULT_PAGINATION_CONFIG: PaginationConfig = {
  enabled: true,
  pageHeight: (297 * 96) / 25.4,
  marginTop: (20 * 96) / 25.4,
  marginBottom: (15 * 96) / 25.4,
  pageGap: 24,
};

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    pagination: {
      /** Updates paper geometry and triggers a layout recalculation when changed. */
      setPaginationConfig: (config: PaginationConfig) => ReturnType;
    };
  }
}

const MAX_PAGES = 200;

/** Glyph box of the character right after `pos`, in viewport px. */
function charRect(view: EditorView, pos: number) {
  return view.coordsAtPos(pos, 1);
}

function sameLine(a: { top: number; bottom: number }, b: { top: number; bottom: number }): boolean {
  const aMid = (a.top + a.bottom) / 2;
  const bMid = (b.top + b.bottom) / 2;
  return (aMid > b.top && aMid < b.bottom) || (bMid > a.top && bMid < a.bottom);
}

/** Runs `measure` with all spacers hidden, so coordinates describe the unpaginated flow. */
function withSpacersHidden<T>(view: EditorView, measure: () => T): T {
  const spacers = Array.from(view.dom.querySelectorAll<HTMLElement>('[data-ddoocs-page-spacer="true"]'));
  const previous = spacers.map((el) => el.style.display);
  // The shorter layout can clamp scroll offsets, so they are restored too.
  const scrolled: Array<[Element, number]> = [];
  for (let el = view.dom.parentElement; el; el = el.parentElement) {
    if (el.scrollTop > 0) scrolled.push([el, el.scrollTop]);
  }
  try {
    for (const el of spacers) el.style.display = "none";
    return measure();
  } finally {
    spacers.forEach((el, i) => {
      el.style.display = previous[i] || (el.tagName === "TR" ? "table-row" : "block");
    });
    for (const [el, top] of scrolled) {
      if (el.scrollTop !== top) el.scrollTop = top;
    }
  }
}

const LIST_TYPES = ["bulletList", "orderedList", "taskList"];

/** Whether no `rowSpan` cell continues from the previous row into `rowIndex`. */
function isSafeRowBoundary(map: TableMap, rowIndex: number): boolean {
  if (rowIndex <= 0) return true;
  for (let col = 0; col < map.width; col += 1) {
    if (map.map[(rowIndex - 1) * map.width + col] === map.map[rowIndex * map.width + col]) return false;
  }
  return true;
}

/** Vertical margins of an element including the ones collapsing through from its first/last child. */
function outerMargins(el: Element): { top: number; bottom: number } {
  const read = (node: Element | null, prop: "marginTop" | "marginBottom") =>
    node ? Number.parseFloat(getComputedStyle(node)[prop]) || 0 : 0;
  return {
    top: Math.max(read(el, "marginTop"), read(el.firstElementChild, "marginTop")),
    bottom: Math.max(read(el, "marginBottom"), read(el.lastElementChild, "marginBottom")),
  };
}

/** Computes spacer widget positions between blocks and between wrapped lines of long textblocks. */
export function measurePageBreaks(
  view: EditorView,
  config: PaginationConfig,
): PaginationLayoutReport {
  if (!config.enabled) return { totalPages: 1, spacers: [] };
  return withSpacersHidden(view, () => layoutPages(view, config));
}

function layoutPages(view: EditorView, config: PaginationConfig): PaginationLayoutReport {
  const rootRect = view.dom.getBoundingClientRect();
  const scale = (view.dom.offsetWidth > 0 ? rootRect.width / view.dom.offsetWidth : 1) || 1;
  const pageStride = config.pageHeight + config.pageGap;
  const contentHeight = Math.max(96, config.pageHeight - config.marginTop - config.marginBottom);
  const spacers: PageBreakSpacer[] = [];
  let addedShift = 0;
  let pageIndex = 0;
  let prevMarginBottom = 0;

  view.state.doc.forEach((node, offset) => {
    const dom = view.nodeDOM(offset);
    if (!(dom instanceof HTMLElement)) return;
    const rect = dom.getBoundingClientRect();
    const rawTop = (rect.top - rootRect.top) / scale;
    const rawBottom = (rect.bottom - rootRect.top) / scale;
    const style = getComputedStyle(dom);
    const marginTop = Number.parseFloat(style.marginTop) || 0;
    const marginBottom = Number.parseFloat(style.marginBottom) || 0;

    /** Moves the whole block to the top of the next page. */
    const pushBlock = () => {
      const nextPageIdx = pageIndex + 1;
      const marginCollapseDelta = Math.min(prevMarginBottom, marginTop);
      const height = Math.max(0, nextPageIdx * pageStride - (rawTop + addedShift) - marginCollapseDelta);
      spacers.push({ pos: offset, height, nextPage: nextPageIdx + 1, explicit: false, inline: false });
      addedShift += height + marginCollapseDelta;
      pageIndex = nextPageIdx;
    };

    if (node.type.name === "pageBreak") {
      const currentBottom = rawBottom + addedShift;
      const nextPageIdx = Math.max(pageIndex + 1, Math.floor(Math.max(0, currentBottom) / pageStride) + 1);
      const height = Math.max(0, nextPageIdx * pageStride - (currentBottom + marginBottom));
      spacers.push({
        pos: offset + node.nodeSize,
        height,
        nextPage: nextPageIdx + 1,
        explicit: true,
        inline: false,
      });
      addedShift += height;
      pageIndex = nextPageIdx;
      prevMarginBottom = 0;
      return;
    }

    if (rawBottom + addedShift <= pageIndex * pageStride + contentHeight + 0.5) {
      prevMarginBottom = marginBottom;
      return;
    }

    /** A block taller than a page still needs enough sheets underneath it. */
    const catchUp = (bottom: number) => {
      pageIndex = Math.max(
        pageIndex,
        Math.min(MAX_PAGES - 1, Math.floor(Math.max(0, bottom + addedShift - 0.5) / pageStride)),
      );
    };
    const overflows = (bottom: number) => bottom + addedShift > pageIndex * pageStride + contentHeight + 0.5;
    const belowPageTop = (top: number) => top + addedShift > pageIndex * pageStride + 1;
    const childRect = (pos: number) => {
      const el = view.nodeDOM(pos);
      if (!(el instanceof HTMLElement)) return null;
      const box = el.getBoundingClientRect();
      return { el, top: (box.top - rootRect.top) / scale, bottom: (box.bottom - rootRect.top) / scale };
    };

    if (LIST_TYPES.includes(node.type.name)) {
      let prevItemMargin = 0;
      node.forEach((_item, itemStart, index) => {
        const itemPos = offset + 1 + itemStart;
        const item = childRect(itemPos);
        if (!item) return;
        const margins = outerMargins(item.el);
        if (overflows(item.bottom) && pageIndex < MAX_PAGES - 1) {
          if (index === 0) {
            if (belowPageTop(rawTop)) pushBlock();
          } else if (belowPageTop(item.top)) {
            const nextPageIdx = pageIndex + 1;
            const collapse = Math.min(prevItemMargin, margins.top);
            const height = Math.max(0, nextPageIdx * pageStride - (item.top + addedShift) - collapse);
            spacers.push({
              pos: itemPos,
              height,
              nextPage: nextPageIdx + 1,
              explicit: false,
              inline: false,
              tableRow: false,
            });
            addedShift += height + collapse;
            pageIndex = nextPageIdx;
          }
        }
        catchUp(item.bottom);
        prevItemMargin = margins.bottom;
      });
      catchUp(rawBottom);
      prevMarginBottom = marginBottom;
      return;
    }

    if (node.type.name === "table") {
      const map = TableMap.get(node);
      const rows: Array<{ pos: number; index: number }> = [];
      node.forEach((_row, rowStart, index) => rows.push({ pos: offset + 1 + rowStart, index }));
      // Rows joined by a `rowSpan` move together.
      const starts = rows.filter((row) => isSafeRowBoundary(map, row.index));
      starts.forEach((start, i) => {
        const first = childRect(start.pos);
        const last = childRect(rows[(starts[i + 1]?.index ?? rows.length) - 1].pos);
        if (!first || !last) return;
        if (overflows(last.bottom) && pageIndex < MAX_PAGES - 1) {
          if (start.index === 0) {
            if (belowPageTop(rawTop)) pushBlock();
          } else if (belowPageTop(first.top)) {
            const nextPageIdx = pageIndex + 1;
            const height = Math.max(0, nextPageIdx * pageStride - (first.top + addedShift));
            spacers.push({
              pos: start.pos,
              height,
              nextPage: nextPageIdx + 1,
              explicit: false,
              tableRow: true,
              colCount: map.width,
            });
            addedShift += height;
            pageIndex = nextPageIdx;
          }
        }
        catchUp(last.bottom);
      });
      catchUp(rawBottom);
      prevMarginBottom = marginBottom;
      return;
    }

    if (node.isTextblock && node.content.size > 0) {
      const contentStart = offset + 1;
      const contentEnd = offset + node.nodeSize - 1;
      let lineHeightPx = Number.parseFloat(style.lineHeight);
      if (Number.isNaN(lineHeightPx)) lineHeightPx = (Number.parseFloat(style.fontSize) || 14.67) * 1.6;
      const halfLeading = (c: { top: number; bottom: number }) =>
        Math.max(0, (lineHeightPx - Math.max(0, (c.bottom - c.top) / scale)) / 2);
      let searchStart = contentStart;

      while (pageIndex < MAX_PAGES) {
        const pageBottomY = pageIndex * pageStride + contentHeight;
        if (rawBottom + addedShift <= pageBottomY + 0.5) break;

        let splitPos = contentEnd;
        let lineTop = 0;
        // `coordsAtPos` throws on positions it cannot map to the DOM.
        try {
          let lo = searchStart;
          let hi = contentEnd;
          while (lo < hi) {
            const mid = Math.floor((lo + hi) / 2);
            const c = charRect(view, mid);
            const lineBottom = (c.bottom - rootRect.top) / scale + addedShift + halfLeading(c);
            if (lineBottom > pageBottomY + 0.5) hi = mid;
            else lo = mid + 1;
          }
          splitPos = lo;
          // A tall glyph or inline atom can stop the search mid-line: walk back to the line start.
          if (splitPos < contentEnd) {
            let line = charRect(view, splitPos);
            while (splitPos > searchStart) {
              const before = charRect(view, splitPos - 1);
              if (!sameLine(before, line)) break;
              line = before;
              splitPos -= 1;
            }
            const first = charRect(view, splitPos);
            lineTop = (first.top - rootRect.top) / scale - halfLeading(first);
          }
        } catch {
          break;
        }

        if (splitPos <= contentStart) {
          // Not even the first line fits; a line taller than a whole page stays where it is.
          if (rawTop + addedShift <= pageIndex * pageStride + 1) break;
          pushBlock();
          prevMarginBottom = 0;
          continue;
        }
        if (splitPos <= searchStart || splitPos >= contentEnd) break;

        const nextPageIdx = pageIndex + 1;
        const height = Math.max(0, nextPageIdx * pageStride - (lineTop + addedShift));
        spacers.push({ pos: splitPos, height, nextPage: nextPageIdx + 1, explicit: false, inline: true });
        addedShift += height;
        pageIndex = nextPageIdx;
        searchStart = splitPos;
      }
      prevMarginBottom = marginBottom;
      return;
    }

    if (belowPageTop(rawTop)) pushBlock();
    catchUp(rawBottom);
    prevMarginBottom = marginBottom;
  });

  return { totalPages: Math.max(1, pageIndex + 1), spacers };
}

function createRowSpacer(spacer: PageBreakSpacer): HTMLTableRowElement {
  const tr = document.createElement("tr");
  tr.setAttribute("data-ddoocs-page-spacer", "true");
  tr.setAttribute("contenteditable", "false");
  tr.setAttribute("aria-hidden", "true");
  tr.style.display = "table-row";
  tr.style.height = `${spacer.height}px`;
  tr.style.pointerEvents = "none";
  tr.style.userSelect = "none";
  tr.style.border = "none";
  tr.style.background = "transparent";

  const td = document.createElement("td");
  td.colSpan = Math.max(1, spacer.colCount ?? 1);
  td.style.height = `${spacer.height}px`;
  td.style.padding = "0";
  td.style.border = "none";
  td.style.background = "transparent";
  tr.appendChild(td);
  return tr;
}

/** Builds ProseMirror `DecorationSet` from computed `PageBreakSpacer` records. */
export function buildSpacerDecorations(
  doc: EditorView["state"]["doc"],
  spacers: PageBreakSpacer[],
): DecorationSet {
  const decorations = spacers
    .filter((spacer) => spacer.pos >= 0 && spacer.pos <= doc.content.size)
    .map((spacer) =>
      Decoration.widget(
        spacer.pos,
        () => {
          if (spacer.tableRow) return createRowSpacer(spacer);
          // A `span` is valid inside a textblock, a `div` is not.
          const el = document.createElement(spacer.inline ? "span" : "div");
          el.setAttribute("data-ddoocs-page-spacer", "true");
          el.setAttribute("contenteditable", "false");
          el.setAttribute("aria-hidden", "true");
          el.style.height = `${spacer.height}px`;
          el.style.display = "block";
          el.style.width = "100%";
          el.style.pointerEvents = "none";
          el.style.userSelect = "none";
          if (spacer.inline) {
            el.style.textIndent = "0";
            el.style.lineHeight = "0";
          }
          return el;
        },
        {
          side: spacer.explicit ? 1 : -1,
          ignoreSelection: true,
          key: `spacer-${spacer.tableRow ? `r${spacer.colCount}` : spacer.inline ? "i" : "b"}-${spacer.nextPage}-${Math.round(spacer.height)}`,
          spacer,
        },
      ),
    );
  return DecorationSet.create(doc, decorations);
}

function spacersEqual(a: PageBreakSpacer[], b: PageBreakSpacer[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (spacer, i) =>
        spacer.pos === b[i].pos &&
        spacer.nextPage === b[i].nextPage &&
        spacer.explicit === b[i].explicit &&
        Boolean(spacer.inline) === Boolean(b[i].inline) &&
        Boolean(spacer.tableRow) === Boolean(b[i].tableRow) &&
        spacer.colCount === b[i].colCount &&
        Math.abs(spacer.height - b[i].height) <= 1.5,
    )
  );
}

/** Maps decorations through an edit and reads the spacer positions back from what is rendered. */
function mapSpacers(prev: PaginationPluginState, tr: Transaction): PaginationPluginState {
  const decorations = prev.decorations.map(tr.mapping, tr.doc);
  const spacers = decorations
    .find()
    .map((deco) => ({ ...(deco.spec.spacer as PageBreakSpacer), pos: deco.from }))
    .sort((a, b) => a.pos - b.pos);
  return { ...prev, spacers, decorations };
}

type PaginationMeta =
  | { type: "config"; config: PaginationConfig }
  | { type: "layout"; spacers: PageBreakSpacer[] };

export interface PaginationOptions {
  onLayoutChange?: (report: PaginationLayoutReport) => void;
}

export const Pagination = Extension.create<PaginationOptions>({
  name: "pagination",

  addOptions() {
    return {
      onLayoutChange: undefined,
    };
  },

  addCommands() {
    return {
      setPaginationConfig:
        (config: PaginationConfig) =>
        ({ tr, dispatch }) => {
          if (dispatch) {
            tr.setMeta(paginationPluginKey, { type: "config", config })
              .setMeta("addToHistory", false)
              .setMeta("skipTrackChanges", true);
          }
          return true;
        },
    };
  },

  addProseMirrorPlugins() {
    const options = this.options;
    // Survives `state.reconfigure` (document switch), which re-runs `init`.
    let lastConfig = DEFAULT_PAGINATION_CONFIG;
    let schedule = () => {};

    return [
      new Plugin<PaginationPluginState>({
        key: paginationPluginKey,
        state: {
          init: () => ({
            config: lastConfig,
            spacers: [],
            decorations: DecorationSet.empty,
          }),
          apply(tr, prev) {
            const meta = tr.getMeta(paginationPluginKey) as PaginationMeta | undefined;
            const next = tr.docChanged ? mapSpacers(prev, tr) : prev;
            if (meta?.type === "config") {
              lastConfig = meta.config;
              return meta.config.enabled
                ? { ...next, config: meta.config }
                : { config: meta.config, spacers: [], decorations: DecorationSet.empty };
            }
            if (meta?.type === "layout") {
              return { ...next, spacers: meta.spacers, decorations: buildSpacerDecorations(tr.doc, meta.spacers) };
            }
            return next;
          },
        },
        view(editorView) {
          let frame = 0;
          let destroyed = false;
          let reported: PaginationLayoutReport | null = null;

          const measure = () => {
            frame = 0;
            // Dispatching during an IME composition breaks Hangul input; compositionend reschedules.
            if (destroyed || editorView.composing) return;
            const prev = paginationPluginKey.getState(editorView.state);
            if (!prev) return;
            const report = measurePageBreaks(editorView, prev.config);
            if (!spacersEqual(prev.spacers, report.spacers)) {
              editorView.dispatch(
                editorView.state.tr
                  .setMeta(paginationPluginKey, { type: "layout", spacers: report.spacers })
                  .setMeta("addToHistory", false)
                  .setMeta("skipTrackChanges", true),
              );
            }
            if (
              !reported ||
              reported.totalPages !== report.totalPages ||
              !spacersEqual(reported.spacers, report.spacers)
            ) {
              reported = report;
              options.onLayoutChange?.(report);
            }
          };
          const request = () => {
            if (!destroyed && !frame) frame = requestAnimationFrame(measure);
          };
          schedule = request;

          const observer = new ResizeObserver(request);
          observer.observe(editorView.dom);
          document.fonts?.ready.then(request);
          request();

          return {
            update(view, prevState) {
              const prev = paginationPluginKey.getState(prevState);
              const next = paginationPluginKey.getState(view.state);
              if (
                !view.state.doc.eq(prevState.doc) ||
                prev?.config !== next?.config ||
                prev?.spacers !== next?.spacers
              ) {
                request();
              }
            },
            destroy() {
              destroyed = true;
              cancelAnimationFrame(frame);
              observer.disconnect();
            },
          };
        },
        props: {
          decorations(state) {
            return paginationPluginKey.getState(state)?.decorations ?? DecorationSet.empty;
          },
          handleDOMEvents: {
            compositionend: () => {
              // ProseMirror clears `composing` after this handler returns.
              requestAnimationFrame(() => schedule());
              return false;
            },
          },
        },
      }),
    ];
  },
});
