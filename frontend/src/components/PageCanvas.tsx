import { EditorContent, type Editor } from "@tiptap/react";
import { Fragment, useEffect, useRef, useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { paginationPluginKey } from "../extensions/Pagination";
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
const PAGE_GAP = 24;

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
  const pageHeight = heightMm * PX_PER_MM;
  const pageStride = pageHeight + PAGE_GAP;
  const columns = paged ? Math.min(3, Math.max(1, setup.columns)) : 1;
  const separated = paged && columns === 1;

  const sheetRef = useRef<HTMLDivElement>(null);
  const flowRef = useRef<HTMLDivElement>(null);
  const [metrics, setMetrics] = useState({ current: 1, total: 1 });
  const [sheetHeight, setSheetHeight] = useState(0);

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    editor.commands.setPaginationConfig({
      enabled: separated,
      pageHeight,
      marginTop: top,
      marginBottom: bottom,
      pageGap: PAGE_GAP,
    });
  }, [editor, separated, pageHeight, top, bottom]);

  useEffect(() => {
    const sheet = sheetRef.current;
    const flow = flowRef.current;
    if (!sheet || !flow) return;
    let frame = 0;

    const measure = () => {
      frame = 0;
      // offset/scroll sizes ignore the zoom transform.
      let total = Math.max(1, Math.ceil((flow.scrollHeight - 1) / contentHeight));
      if (separated) {
        // Spacers cover trailing page breaks; the flow height covers blocks taller than a page.
        const spacers =
          editor && !editor.isDestroyed ? paginationPluginKey.getState(editor.state)?.spacers : undefined;
        total = Math.max(
          1,
          spacers?.[spacers.length - 1]?.nextPage ?? 1,
          Math.ceil((top + flow.scrollHeight - 1) / pageStride),
        );
      }
      let current = 1;
      if (editor && !editor.isDestroyed) {
        try {
          const rect = flow.getBoundingClientRect();
          const ratio = rect.width / flow.offsetWidth || 1;
          const y = (editor.view.coordsAtPos(editor.state.selection.head).top - rect.top) / ratio;
          const index = separated ? Math.floor((y + top) / pageStride) : Math.floor(y / contentHeight);
          current = Math.min(total, Math.max(1, index + 1));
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
  }, [editor, contentHeight, separated, top, pageStride]);

  const reportRef = useRef(onPageMetrics);
  reportRef.current = onPageMetrics;
  useEffect(() => {
    reportRef.current(metrics.current, metrics.total);
  }, [metrics]);

  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const onJump = (event: Event) => {
      const scroller = scrollRef.current;
      const sheet = sheetRef.current;
      if (!scroller || !sheet) return;
      const page = Math.min(metrics.total, Math.max(1, (event as CustomEvent<number>).detail));
      // Pageless and column layouts have no separate sheets, so a page is one content height.
      const offset = (page - 1) * (separated ? pageStride : contentHeight) * scale;
      const sheetTop = sheet.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
      scroller.scrollTo({ top: Math.max(0, sheetTop + offset - PAGE_GAP / 2), behavior: "smooth" });
    };
    window.addEventListener("ddoocs:jump-page", onJump);
    return () => window.removeEventListener("ddoocs:jump-page", onJump);
  }, [metrics.total, separated, pageStride, contentHeight, scale]);

  const focusEnd = (event: MouseEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget || event.button !== 0 || !editor?.isEditable) return;
    // The wrapper's padding is the page margin; clicks there must not move the cursor.
    const flow = flowRef.current?.getBoundingClientRect();
    if (flow && (event.clientX < flow.left || event.clientX > flow.right || event.clientY < flow.top)) return;
    event.preventDefault();
    editor.commands.focus("end");
  };

  const pages = Array.from({ length: metrics.total }, (_, index) => index);
  const totalCanvasHeight = metrics.total * pageHeight + (metrics.total - 1) * PAGE_GAP;

  const frameStyle: CSSProperties = paged
    ? { width: pageWidth * scale, height: totalCanvasHeight * scale }
    : {
        width: "100%",
        maxWidth: PAGELESS_MAX_WIDTH * scale,
        height: sheetHeight ? sheetHeight * scale : undefined,
      };

  const sheetStyle: CSSProperties = {
    width: paged ? pageWidth : `${100 / scale}%`,
    height: paged ? totalCanvasHeight : undefined,
    transform: scale === 1 ? undefined : `scale(${scale})`,
    transformOrigin: "top left",
  };
  const sheetClass = paged
    ? "bg-transparent text-slate-800 shadow-none dark:text-slate-100 [.theme-sepia_&]:text-[#43342a] print:!text-black"
    : `shadow-lg ${PAPER}`;

  const cropBase = "absolute border-slate-400 dark:border-slate-500";
  const cropSize = { width: CROP_SIZE, height: CROP_SIZE };
  const cropOffset = { top: top - CROP_GAP, bottom: bottom - CROP_GAP, left: left - CROP_GAP, right: right - CROP_GAP };

  return (
    <div ref={scrollRef} className="relative min-h-0 min-w-0 flex-1 overflow-auto bg-[#e5e7eb] dark:bg-[#111827] [.theme-sepia_&]:bg-[#e9e0cf] print:!overflow-visible print:!bg-white">
      <div className={`${paged ? "w-max min-w-full p-8" : "w-full p-4"} print:!w-full print:!min-w-0 print:!p-0`}>
        <div className="relative mx-auto print:!h-auto print:!w-auto print:!max-w-none" style={frameStyle}>
          <div
            ref={sheetRef}
            className={`absolute left-0 top-0 print:!static print:!h-auto print:!transform-none print:shadow-none ${sheetClass}`}
            style={sheetStyle}
          >
            {paged && (
              <div
                aria-hidden
                className="ddoocs-page-sheet-bg pointer-events-none absolute inset-0 z-0 select-none print:hidden"
              >
                {pages.map((page) => (
                  <div
                    key={page}
                    className={`absolute inset-x-0 overflow-hidden shadow-[0_2px_10px_rgba(15,23,42,0.10),0_0_0_1px_rgba(15,23,42,0.06)] dark:shadow-[0_2px_12px_rgba(0,0,0,0.45)] ${PAPER}`}
                    style={{ top: page * pageStride, height: pageHeight }}
                  >
                    {setup.watermarkText && (
                      <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 -rotate-45 whitespace-nowrap text-7xl font-bold opacity-10">
                        {setup.watermarkText}
                      </div>
                    )}
                    {(setup.pageBorder === "thin" || setup.pageBorder === "double") && (
                      <div
                        className={`absolute border-slate-700 dark:border-slate-300 ${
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
                    {setup.showCropMarks && (
                      <>
                        <span className={`${cropBase} border-l border-t`} style={{ ...cropSize, top: cropOffset.top, left: cropOffset.left }} />
                        <span className={`${cropBase} border-r border-t`} style={{ ...cropSize, top: cropOffset.top, right: cropOffset.right }} />
                        <span className={`${cropBase} border-b border-l`} style={{ ...cropSize, bottom: cropOffset.bottom, left: cropOffset.left }} />
                        <span className={`${cropBase} border-b border-r`} style={{ ...cropSize, bottom: cropOffset.bottom, right: cropOffset.right }} />
                      </>
                    )}
                    <span className="absolute right-2 top-1.5 text-[10px] text-slate-400">{page + 1}쪽</span>
                  </div>
                ))}
              </div>
            )}

            {/* The body stays at this tree position in both layouts so the editor never remounts. */}
            <div
              className="relative z-10 cursor-text print:!min-h-0 print:!p-0"
              style={{
                padding: paged ? `${top}px ${right}px ${bottom}px ${left}px` : "64px 56px",
                minHeight: paged ? totalCanvasHeight : "60vh",
              }}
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
              <div className="ddoocs-margin-overlay pointer-events-none absolute inset-0 z-20 print:hidden">
                {pages.map((page) => (
                  <Fragment key={page}>
                    <div
                      className="pointer-events-auto absolute flex flex-col justify-start overflow-hidden"
                      style={{
                        top: page * pageStride,
                        left,
                        right,
                        height: Math.max(20, top),
                        paddingTop: Math.min(setup.headerMm * PX_PER_MM, Math.max(0, top - 20)),
                      }}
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
                      className="pointer-events-auto absolute flex flex-col justify-end overflow-hidden"
                      style={{
                        top: page * pageStride + pageHeight - bottom,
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
                          {formatPageNumber(setup.pageNumberFormat, page + 1, metrics.total)}
                        </div>
                      )}
                    </div>
                  </Fragment>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
      {children}
    </div>
  );
}
