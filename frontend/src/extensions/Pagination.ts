/**
 * Visual Pagination extension for TipTap / ProseMirror.
 *
 * Inserts non-editable spacer widget decorations between blocks (and after
 * explicit PageBreak nodes) so content visually flows across discrete paper
 * sheets matching `PageSetup` dimensions, margins, and inter-page gaps.
 *
 * Invariants:
 * 1. Never dispatch pagination updates while `view.composing` is true (protects Hangul IME).
 * 2. All pagination metadata transactions MUST set `addToHistory: false` and `skipTrackChanges: true`.
 * 3. Only dispatch when the computed break list differs by > 1.5px from the previous state
 *    to prevent layout thrashing loops.
 * 4. Spacer elements carry `data-ddoocs-page-spacer="true"` and are hidden under `@media print`.
 */
import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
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

/** Computes spacer widget positions from live top-level block DOM measurements. */
export function measurePageBreaks(
  view: EditorView,
  config: PaginationConfig,
): PaginationLayoutReport {
  if (!config.enabled) return { totalPages: 1, spacers: [] };

  const contentHeight = Math.max(96, config.pageHeight - config.marginTop - config.marginBottom);
  const bridge = config.marginBottom + config.pageGap + config.marginTop;
  const spacers: PageBreakSpacer[] = [];
  let page = 1;
  let cursorY = 0;
  let prevMarginBottom = 0;

  const rootRect = view.dom.getBoundingClientRect();
  const scale = view.dom.offsetWidth > 0 ? rootRect.width / view.dom.offsetWidth : 1;

  view.state.doc.forEach((node, offset) => {
    const dom = view.nodeDOM(offset);
    let blockHeight = 0;
    let marginTop = 0;
    let marginBottom = 0;
    // Use sub-pixel rect height divided by zoom scale to avoid integer rounding drift from offsetHeight.
    if (dom instanceof HTMLElement) {
      const style = getComputedStyle(dom);
      blockHeight = dom.getBoundingClientRect().height / (scale || 1);
      marginTop = Number.parseFloat(style.marginTop) || 0;
      marginBottom = Number.parseFloat(style.marginBottom) || 0;
    }

    if (node.type.name === "pageBreak") {
      const remaining = Math.max(0, contentHeight - cursorY - blockHeight);
      spacers.push({ pos: offset + node.nodeSize, height: remaining + bridge, nextPage: page + 1, explicit: true });
      page += 1;
      cursorY = 0;
      prevMarginBottom = 0;
      return;
    }

    const gap = Math.max(prevMarginBottom, marginTop);
    if (cursorY > 0 && cursorY + gap + blockHeight > contentHeight + 0.5) {
      // The spacer blocks margin collapsing on both sides:
      // cursorY + prevMarginBottom + H + marginTop = contentHeight + marginBottom + pageGap + marginTop(page).
      // Allow negative remaining when prevMarginBottom enters the bottom margin area
      // so Page 2's first block still lands at the exact top margin line.
      const remaining = contentHeight - cursorY - prevMarginBottom;
      const rawHeight = remaining + config.marginBottom + config.pageGap + config.marginTop - marginTop;
      spacers.push({
        pos: offset,
        height: Math.max(0, rawHeight),
        nextPage: page + 1,
        explicit: false,
      });
      page += 1;
      cursorY = Math.max(0, marginTop - config.marginTop) + blockHeight;
    } else {
      cursorY += gap + blockHeight;
    }
    prevMarginBottom = marginBottom;

    // A block taller than a page still needs enough sheets underneath it.
    if (cursorY > contentHeight + 0.5) {
      const extraPages = Math.floor((cursorY - 0.5) / contentHeight);
      page += extraPages;
      cursorY -= extraPages * contentHeight;
    }
  });

  return { totalPages: Math.max(1, page), spacers };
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
          const el = document.createElement("div");
          el.setAttribute("data-ddoocs-page-spacer", "true");
          el.setAttribute("contenteditable", "false");
          el.setAttribute("aria-hidden", "true");
          el.style.height = `${spacer.height}px`;
          el.style.display = "block";
          el.style.width = "100%";
          el.style.pointerEvents = "none";
          el.style.userSelect = "none";
          return el;
        },
        {
          side: spacer.explicit ? 1 : -1,
          ignoreSelection: true,
          key: `spacer-${spacer.nextPage}-${Math.round(spacer.height)}`,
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
        Math.abs(spacer.height - b[i].height) <= 1.5,
    )
  );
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
            const next = tr.docChanged ? { ...prev, decorations: prev.decorations.map(tr.mapping, tr.doc) } : prev;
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
