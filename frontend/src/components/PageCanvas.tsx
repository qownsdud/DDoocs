import { EditorContent, type Editor } from "@tiptap/react";
import { useEffect, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { useEditorStore } from "../store/useEditorStore";

export interface PageCanvasProps {
  editor: Editor | null;
  onPageMetrics: (currentPage: number, totalPages: number) => void;
  /** Overlays around the editor (SlashMenu, SelectionBubble, ...). */
  children?: ReactNode;
}

const PX_PER_MM = 96 / 25.4;
const PAGELESS_MAX_WIDTH = 860;
const CROP_SIZE = 14;
const CROP_GAP = 4;
const BORDER_GAP = 10;

const PAPER =
  "bg-white text-slate-800 dark:bg-slate-800 dark:text-slate-100 [.theme-sepia_&]:bg-[#fbf6e9] [.theme-sepia_&]:text-[#43342a] print:!bg-white print:!text-black";

function formatPageNumber(format: string, page: number, total: number): string {
  if (format === "plain") return `${page}`;
  if (format === "fraction") return `${page} / ${total}`;
  return `- ${page} -`;
}

interface MarginTextProps {
  label: string;
  value: string;
  locked: boolean;
  onCommit: (value: string) => void;
}

/** Header/footer text that turns into an inline input when clicked. */
function MarginText({ label, value, locked, onCommit }: MarginTextProps) {
  const [draft, setDraft] = useState<string | null>(null);

  const commit = () => {
    if (draft !== null && draft !== value) onCommit(draft);
    setDraft(null);
  };

  if (draft !== null && !locked) {
    return (
      <input
        autoFocus
        aria-label={label}
        value={draft}
        placeholder={`${label} 입력`}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          // Enter that only finishes a Hangul composition must not close the input.
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") commit();
          else if (event.key === "Escape") setDraft(null);
        }}
        className="w-full border-b border-blue-400 bg-transparent text-center text-xs outline-none"
      />
    );
  }

  return (
    <button
      type="button"
      disabled={locked}
      title={locked ? undefined : `${label} 편집`}
      onClick={() => setDraft(value)}
      className="group block min-h-4 w-full truncate text-center text-xs text-slate-500 enabled:cursor-text enabled:hover:bg-blue-500/5 dark:text-slate-400"
    >
      {value || (
        <span className="opacity-0 group-enabled:group-hover:opacity-60 group-focus-visible:opacity-60 print:hidden">
          {label} 입력
        </span>
      )}
    </button>
  );
}

export default function PageCanvas({ editor, onPageMetrics, children }: PageCanvasProps) {
  const { activeTab, viewLayout, zoom, editorMode, updatePageSetup } = useEditorStore();
  const setup = activeTab.doc.pageSetup;
  const paged = viewLayout === "paged";
  const locked = editorMode === "view";
  const scale = zoom / 100;

  const landscape = setup.orientation === "landscape";
  const widthMm = landscape ? Math.max(setup.widthMm, setup.heightMm) : setup.widthMm;
  const heightMm = landscape ? Math.min(setup.widthMm, setup.heightMm) : setup.heightMm;
  const pageWidth = widthMm * PX_PER_MM;
  const top = setup.marginTopMm * PX_PER_MM;
  const bottom = setup.marginBottomMm * PX_PER_MM;
  const left = setup.marginLeftMm * PX_PER_MM;
  const right = setup.marginRightMm * PX_PER_MM;
  const contentHeight = Math.max(96, (heightMm - setup.marginTopMm - setup.marginBottomMm) * PX_PER_MM);

  const sheetRef = useRef<HTMLDivElement>(null);
  const flowRef = useRef<HTMLDivElement>(null);
  const [metrics, setMetrics] = useState({ current: 1, total: 1 });
  const [sheetHeight, setSheetHeight] = useState(0);

  useEffect(() => {
    const sheet = sheetRef.current;
    const flow = flowRef.current;
    if (!sheet || !flow) return;
    let frame = 0;

    const measure = () => {
      frame = 0;
      // offset/scroll sizes ignore the zoom transform.
      const total = Math.max(1, Math.ceil((flow.scrollHeight - 1) / contentHeight));
      let current = 1;
      if (editor && !editor.isDestroyed) {
        try {
          const rect = flow.getBoundingClientRect();
          const ratio = rect.width / flow.offsetWidth || 1;
          const y = (editor.view.coordsAtPos(editor.state.selection.head).top - rect.top) / ratio;
          current = Math.min(total, Math.max(1, Math.floor(y / contentHeight) + 1));
        } catch {
          // The view is not laid out yet; the next resize or transaction retries.
        }
      }
      setMetrics((prev) => (prev.current === current && prev.total === total ? prev : { current, total }));
      setSheetHeight(sheet.offsetHeight);
    };
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };

    const observer = new ResizeObserver(schedule);
    observer.observe(sheet);
    observer.observe(flow);
    editor?.on("transaction", schedule);
    schedule();
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      editor?.off("transaction", schedule);
    };
  }, [editor, contentHeight]);

  const reportRef = useRef(onPageMetrics);
  reportRef.current = onPageMetrics;
  useEffect(() => {
    reportRef.current(metrics.current, metrics.total);
  }, [metrics]);

  const focusEnd = (event: MouseEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || event.button !== 0 || !editor?.isEditable) return;
    event.preventDefault();
    editor.commands.focus("end");
  };

  const columns = paged ? Math.min(3, Math.max(1, setup.columns)) : 1;
  const pages = Array.from({ length: metrics.total }, (_, index) => index);

  const frameStyle: CSSProperties = paged
    ? { width: pageWidth * scale }
    : { width: "100%", maxWidth: PAGELESS_MAX_WIDTH * scale };
  if (sheetHeight) frameStyle.height = sheetHeight * scale;

  const sheetStyle: CSSProperties = {
    width: paged ? pageWidth : `${100 / scale}%`,
    padding: paged ? `${top}px ${right}px ${bottom}px ${left}px` : "64px 56px",
    transform: scale === 1 ? undefined : `scale(${scale})`,
    transformOrigin: "top left",
  };

  const cropBase = "pointer-events-none absolute border-slate-400 dark:border-slate-500 print:hidden";
  const cropSize = { width: CROP_SIZE, height: CROP_SIZE };
  const cropOffset = { top: top - CROP_GAP, bottom: bottom - CROP_GAP, left: left - CROP_GAP, right: right - CROP_GAP };

  return (
    <div className="relative min-h-0 min-w-0 flex-1 overflow-auto bg-[#e5e7eb] dark:bg-[#111827] [.theme-sepia_&]:bg-[#e9e0cf] print:overflow-visible print:!bg-white">
      <div className={`${paged ? "w-max min-w-full p-8" : "w-full p-4"} print:p-0`}>
        <div className="relative mx-auto print:!h-auto print:!w-auto print:!max-w-none" style={frameStyle}>
          <div
            ref={sheetRef}
            className={`absolute left-0 top-0 shadow-lg print:!static print:!transform-none print:shadow-none ${PAPER}`}
            style={sheetStyle}
          >
            {paged && setup.watermarkText && (
              <div aria-hidden className="pointer-events-none absolute inset-0 select-none overflow-hidden">
                {pages.map((page) => (
                  <div
                    key={page}
                    className="absolute left-1/2 -translate-x-1/2 -translate-y-1/2 -rotate-45 whitespace-nowrap text-7xl font-bold opacity-10"
                    style={{ top: top + (page + 0.5) * contentHeight }}
                  >
                    {setup.watermarkText}
                  </div>
                ))}
              </div>
            )}

            {paged && (setup.pageBorder === "thin" || setup.pageBorder === "double") && (
              <div
                aria-hidden
                className={`pointer-events-none absolute border-slate-700 dark:border-slate-300 ${
                  setup.pageBorder === "double" ? "border-4 border-double" : "border"
                }`}
                style={{
                  top: Math.max(0, top - BORDER_GAP),
                  bottom: Math.max(0, bottom - BORDER_GAP),
                  left: Math.max(0, left - BORDER_GAP),
                  right: Math.max(0, right - BORDER_GAP),
                }}
              />
            )}

            {/* The body stays at this tree position in both layouts so the editor never remounts. */}
            <div
              className="relative cursor-text"
              style={{ minHeight: paged ? metrics.total * contentHeight : "60vh" }}
              onMouseDown={focusEnd}
            >
              <div ref={flowRef} className="flow-root">
                <EditorContent
                  editor={editor}
                  className="ddoocs-editor-content"
                  style={columns > 1 ? { columnCount: columns, columnGap: `${setup.columnGapMm}mm` } : undefined}
                />
              </div>
            </div>

            {paged && (
              <>
                <div
                  className="absolute top-0 flex flex-col justify-start overflow-hidden"
                  style={{ left, right, height: Math.max(20, top), paddingTop: Math.min(setup.headerMm * PX_PER_MM, Math.max(0, top - 20)) }}
                >
                  <MarginText
                    key={activeTab.id}
                    label="머리말"
                    value={setup.headerText}
                    locked={locked}
                    onCommit={(headerText) => updatePageSetup({ headerText }, activeTab.id)}
                  />
                </div>

                <div
                  className="absolute bottom-0 flex flex-col justify-end overflow-hidden"
                  style={{
                    left,
                    right,
                    height: Math.max(36, bottom),
                    paddingBottom: Math.min(setup.footerMm * PX_PER_MM, Math.max(0, bottom - 36)),
                  }}
                >
                  <MarginText
                    key={activeTab.id}
                    label="꼬리말"
                    value={setup.footerText}
                    locked={locked}
                    onCommit={(footerText) => updatePageSetup({ footerText }, activeTab.id)}
                  />
                  {setup.showPageNumbers && (
                    <div className="select-none text-center text-xs text-slate-500 dark:text-slate-400">
                      {formatPageNumber(setup.pageNumberFormat, metrics.total, metrics.total)}
                    </div>
                  )}
                </div>

                {setup.showCropMarks && (
                  <div aria-hidden>
                    <span className={`${cropBase} border-l border-t`} style={{ ...cropSize, top: cropOffset.top, left: cropOffset.left }} />
                    <span className={`${cropBase} border-r border-t`} style={{ ...cropSize, top: cropOffset.top, right: cropOffset.right }} />
                    <span className={`${cropBase} border-b border-l`} style={{ ...cropSize, bottom: cropOffset.bottom, left: cropOffset.left }} />
                    <span className={`${cropBase} border-b border-r`} style={{ ...cropSize, bottom: cropOffset.bottom, right: cropOffset.right }} />
                  </div>
                )}

                {pages.slice(1).map((page) => (
                  <div
                    key={page}
                    aria-hidden
                    className="pointer-events-none absolute inset-x-0 flex -translate-y-1/2 select-none items-center gap-2 text-[10px] text-slate-400 print:hidden"
                    style={{ top: top + page * contentHeight }}
                  >
                    <span className="flex-1 border-t border-dashed border-slate-300 dark:border-slate-600" />
                    <span>— {page}쪽 —</span>
                    <span className="flex-1 border-t border-dashed border-slate-300 dark:border-slate-600" />
                  </div>
                ))}
              </>
            )}
          </div>
        </div>
      </div>
      {children}
    </div>
  );
}
