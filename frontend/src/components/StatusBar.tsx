import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { CellSelection, isInTable } from "@tiptap/pm/tables";
import { Minus, Plus } from "lucide-react";
import { useEffect, useMemo, useReducer, useState } from "react";
import { computeSelectedCellsStats } from "../extensions/EnhancedTable";
import { useEditorStore, type ViewLayout } from "../store/useEditorStore";
import type { EditorMode } from "../types/document";
import type { HtmlEditorController } from "../types/htmlEditor";

export interface StatusBarProps {
  editor: Editor | null;
  currentPage: number;
  totalPages: number;
  f5Level: number;
  onOpenWordCount?: () => void;
  /** Set while the HTML visual canvas is the active editor. */
  htmlController?: HtmlEditorController | null;
}

const ZOOM_STEP = 10;
const CHARS_PER_MANUSCRIPT_PAGE = 200;

const MODES: Record<EditorMode, { label: string; className: string }> = {
  edit: { label: "편집", className: "bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200" },
  suggest: { label: "제안", className: "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200" },
  view: { label: "읽기", className: "bg-slate-200 text-slate-700 dark:bg-slate-700 dark:text-slate-200" },
};

const LAYOUTS: ReadonlyArray<{ layout: ViewLayout; label: string }> = [
  { layout: "pageless", label: "연속 보기" },
  { layout: "paged", label: "쪽 보기" },
];

function leafText(node: PMNode): string {
  switch (node.type.name) {
    case "hardBreak":
      return "\n";
    case "smartChip":
      return node.attrs.text ?? "";
    case "mathInline":
    case "mathBlock":
      return node.attrs.latex ?? "";
    default:
      return "";
  }
}

function countText(doc: PMNode | undefined) {
  const text = doc ? doc.textBetween(0, doc.content.size, "\n", leafText) : "";
  const chars = [...text.replace(/\n/g, "")].length;
  return {
    chars,
    charsNoSpace: [...text.replace(/\s/g, "")].length,
    words: text.split(/\s+/).filter(Boolean).length,
    manuscript: chars / CHARS_PER_MANUSCRIPT_PAGE,
    bytes: new TextEncoder().encode(text).length,
  };
}

const format = (n: number) => n.toLocaleString("ko-KR", { maximumFractionDigits: 4 });

const BADGE = "rounded-md bg-slate-100/90 px-1.5 py-0.5 text-slate-500 dark:bg-slate-800 dark:text-slate-400 [.theme-sepia_&]:bg-[#e9dfc6]";
const BUTTON =
  "inline-flex h-5 min-w-5 items-center justify-center rounded px-1 hover:bg-slate-100 dark:hover:bg-slate-700 [.theme-sepia_&]:hover:bg-[#e9dfc6]";

export default function StatusBar({
  editor,
  currentPage,
  totalPages,
  f5Level,
  onOpenWordCount,
  htmlController = null,
}: StatusBarProps) {
  const { editorMode, viewLayout, zoom, setViewLayout, setZoom } = useEditorStore();
  const [, rerender] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    if (!editor) return;
    editor.on("transaction", rerender);
    // Values may have changed between the first render and this subscription.
    rerender();
    return () => {
      editor.off("transaction", rerender);
    };
  }, [editor]);

  useEffect(() => (htmlController ? htmlController.subscribe(rerender) : undefined), [htmlController]);
  const htmlMetrics = htmlController ? htmlController.getMetrics() : null;
  const htmlSel = htmlController ? htmlController.getSelectionState() : null;

  // Recounted only when the document changes, not on every cursor move.
  const doc = editor?.state.doc;
  const docCounts = useMemo(() => countText(doc), [doc]);
  const counts = htmlMetrics
    ? { ...htmlMetrics, manuscript: htmlMetrics.chars / CHARS_PER_MANUSCRIPT_PAGE }
    : docCounts;
  const displayCurrentPage = htmlMetrics?.currentPage ?? currentPage;
  const displayTotalPages = htmlMetrics?.pages ?? totalPages;

  const selection = editor?.state.selection;
  let selectedChars = htmlSel?.selectedChars ?? 0;
  if (!htmlSel && selection && !selection.empty) {
    // A CellSelection has one range per cell; from/to alone would miss cells.
    for (const { $from, $to } of selection.ranges) {
      const text = selection.$from.doc.textBetween($from.pos, $to.pos, "\n", leafText);
      selectedChars += [...text.replace(/\n/g, "")].length;
    }
  }

  const [jump, setJump] = useState<string | null>(null);
  const jumpToPage = () => {
    const page = Math.trunc(Number(jump));
    setJump(null);
    if (page >= 1) {
      const target = Math.min(page, displayTotalPages);
      if (htmlController) htmlController.scrollToPage(target);
      else window.dispatchEvent(new CustomEvent("ddoocs:jump-page", { detail: target }));
    }
  };

  const textAttrs: Record<string, any> = editor?.getAttributes("textStyle") ?? {};
  const blockAttrs: Record<string, any> =
    editor?.getAttributes(editor.isActive("heading") ? "heading" : "paragraph") ?? {};
  const inTable = !!editor && isInTable(editor.state);
  const cellStats =
    editor && editor.state.selection instanceof CellSelection ? computeSelectedCellsStats(editor) : null;
  const mode = MODES[editorMode];

  return (
    <footer
      className="flex shrink-0 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-t border-slate-200/80 bg-[#f8fafc] px-3.5 py-1 text-[11px] tabular-nums text-slate-500 print:hidden dark:border-slate-800 dark:bg-slate-950 dark:text-slate-400 [.theme-sepia_&]:border-[#d9ccab] [.theme-sepia_&]:bg-[#efe5ce] [.theme-sepia_&]:text-[#5b4636]"
    >
      <div className="flex flex-wrap items-center gap-x-3">
        <span className="relative">
          <button
            type="button"
            title="쪽 이동"
            aria-expanded={jump !== null}
            className={BUTTON}
            onClick={() => setJump(jump === null ? String(displayCurrentPage) : null)}
          >
            {displayCurrentPage} / {displayTotalPages}쪽
          </button>
          {jump !== null && (
            <span className="absolute bottom-full left-0 z-30 mb-1 flex items-center gap-1 whitespace-nowrap rounded-md border border-slate-200 bg-white p-1.5 shadow-lg dark:border-slate-700 dark:bg-slate-900">
              <input
                autoFocus
                type="number"
                min={1}
                max={displayTotalPages}
                aria-label="이동할 쪽 번호"
                value={jump}
                onFocus={(event) => event.target.select()}
                onChange={(event) => setJump(event.target.value)}
                onBlur={() => setJump(null)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing) return;
                  if (event.key === "Enter") jumpToPage();
                  else if (event.key === "Escape") setJump(null);
                }}
                className="w-16 rounded border border-slate-300 bg-transparent px-1 py-0.5 outline-none focus:border-blue-500 dark:border-slate-600"
              />
              쪽으로 이동 (Enter)
            </span>
          )}
        </span>
        <button
          type="button"
          title={selectedChars ? "선택한 글자 / 전체 글자 (공백 포함)" : "공백 포함 / 공백 제외"}
          className={BUTTON}
          onClick={() => onOpenWordCount?.()}
        >
          {selectedChars
            ? `선택 ${format(selectedChars)} / ${format(counts.chars)}자`
            : `글자 ${format(counts.chars)} / ${format(counts.charsNoSpace)}`}
        </button>
        <span>단어 {format(counts.words)}</span>
        <button
          type="button"
          title="200자 원고지 (공백 포함 글자 수 기준)"
          className={BUTTON}
          onClick={() => onOpenWordCount?.()}
        >
          원고지 {counts.manuscript.toFixed(1)}매
        </button>
        <span title="UTF-8">{format(counts.bytes)} bytes</span>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        {htmlController ? (
          <span className="rounded bg-emerald-100 px-1.5 py-0.5 font-semibold text-emerald-800 dark:bg-emerald-950/70 dark:text-emerald-300">
            HTML 원본 비주얼
          </span>
        ) : (
          <>
            <span className={BADGE}>자간 {textAttrs.letterSpacingPct ?? 0}%</span>
            <span className={BADGE}>장평 {textAttrs.charScalePct ?? 100}%</span>
            <span className={BADGE}>줄간격 {blockAttrs.lineHeight ?? 160}%</span>
            {inTable && (
              <span
                className={
                  f5Level > 0
                    ? "rounded bg-blue-600 px-1.5 py-0.5 font-semibold text-white"
                    : BADGE
                }
              >
                F5 셀 블록{f5Level > 0 ? ` ${f5Level}단계` : ""}
              </span>
            )}
            {cellStats && (
              <span className={`${BADGE} font-semibold`} title={`숫자 셀 ${cellStats.count}개`}>
                SUM {format(cellStats.sum)}
              </span>
            )}
          </>
        )}
      </div>

      <div className="flex items-center gap-2">
        <span className={`rounded px-1.5 py-0.5 font-semibold ${mode.className}`}>{mode.label}</span>
        <div role="group" aria-label="보기 방식" className="flex items-center gap-0.5">
          {LAYOUTS.map(({ layout, label }) => (
            <button
              key={layout}
              type="button"
              aria-pressed={viewLayout === layout}
              onClick={() => setViewLayout(layout)}
              className={`${BUTTON} ${
                viewLayout === layout ? "bg-blue-100 text-blue-700 dark:bg-blue-900/60 dark:text-blue-200" : ""
              }`}
            >
              {label}
            </button>
          ))}
        </div>
        <div className="flex items-center gap-1">
          <button type="button" aria-label="축소" title="축소" className={BUTTON} onClick={() => setZoom(zoom - ZOOM_STEP)}>
            <Minus size={12} />
          </button>
          <input
            type="range"
            aria-label="확대/축소"
            min={50}
            max={200}
            value={zoom}
            onChange={(event) => setZoom(Number(event.target.value))}
            className="h-1 w-24 cursor-pointer accent-blue-600"
          />
          <button type="button" aria-label="확대" title="확대" className={BUTTON} onClick={() => setZoom(zoom + ZOOM_STEP)}>
            <Plus size={12} />
          </button>
          <button type="button" title="100%로 재설정" className={`${BUTTON} w-10`} onClick={() => setZoom(100)}>
            {zoom}%
          </button>
        </div>
      </div>
    </footer>
  );
}
