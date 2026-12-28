import { useRef, type KeyboardEvent, type PointerEvent } from "react";
import { useEditorStore } from "../store/useEditorStore";

export interface RulerProps {
  widthMm: number;
  /** Percent, 100 = actual size. */
  zoom: number;
  marginLeftMm: number;
  marginRightMm: number;
  onMarginChange: (leftMm: number, rightMm: number) => void;
}

type Side = "left" | "right";

const PX_PER_MM = 96 / 25.4;
const HEIGHT = 24;
const MIN_BODY_MM = 20;
const SNAP_MM = 0.5;

const snap = (mm: number) => Math.round(mm / SNAP_MM) * SNAP_MM;

export default function Ruler({ widthMm, zoom, marginLeftMm, marginRightMm, onMarginChange }: RulerProps) {
  const { viewLayout, editorMode } = useEditorStore();
  const rootRef = useRef<HTMLDivElement>(null);
  const dragging = useRef<Side | null>(null);

  if (viewLayout === "pageless") return null;

  const pxPerMm = (PX_PER_MM * zoom) / 100;
  const widthPx = widthMm * pxPerMm;
  const locked = editorMode === "view";

  const setMargin = (side: Side, mm: number) => {
    const current = side === "left" ? marginLeftMm : marginRightMm;
    const opposite = side === "left" ? marginRightMm : marginLeftMm;
    const max = Math.max(0, widthMm - opposite - MIN_BODY_MM);
    const next = Math.min(max, Math.max(0, snap(mm)));
    if (next === current) return;
    if (side === "left") onMarginChange(next, marginRightMm);
    else onMarginChange(marginLeftMm, next);
  };

  const marker = (side: Side) => {
    const value = side === "left" ? marginLeftMm : marginRightMm;
    const x = (side === "left" ? value : widthMm - value) * pxPerMm;
    const label = `${side === "left" ? "왼쪽" : "오른쪽"} 여백`;
    return (
      <div
        role="slider"
        tabIndex={locked ? -1 : 0}
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={widthMm - MIN_BODY_MM}
        aria-valuenow={value}
        aria-valuetext={`${value}mm`}
        aria-disabled={locked}
        title={`${label} ${value}mm`}
        onPointerDown={(event: PointerEvent<HTMLDivElement>) => {
          if (locked || event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          dragging.current = side;
        }}
        onPointerMove={(event) => {
          const rect = rootRef.current?.getBoundingClientRect();
          if (dragging.current !== side || !rect?.width) return;
          const mm = ((event.clientX - rect.left) / rect.width) * widthMm;
          setMargin(side, side === "left" ? mm : widthMm - mm);
        }}
        onLostPointerCapture={() => {
          dragging.current = null;
        }}
        onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
          if (locked || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
          event.preventDefault();
          // Moving the right marker rightwards shrinks the right margin.
          const direction = (event.key === "ArrowRight") === (side === "left") ? 1 : -1;
          setMargin(side, value + direction * SNAP_MM);
        }}
        className={`group absolute top-0 flex h-full w-3 -translate-x-1/2 touch-none justify-center outline-none ${
          locked ? "cursor-default" : "cursor-ew-resize"
        }`}
        style={{ left: x }}
      >
        <span className="h-full w-px bg-blue-500/60" />
        <span className="absolute bottom-0 h-2 w-2.5 bg-blue-600 [clip-path:polygon(50%_0,100%_100%,0_100%)] group-hover:bg-blue-500 group-focus-visible:bg-amber-500" />
      </div>
    );
  };

  return (
    <div
      ref={rootRef}
      className="relative mx-auto shrink-0 select-none overflow-hidden border border-slate-300 bg-white text-slate-500 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-400 print:hidden [.theme-sepia_&]:border-[#d9ccab] [.theme-sepia_&]:bg-[#fbf6e9] [.theme-sepia_&]:text-[#7a6552]"
      style={{ width: widthPx, height: HEIGHT }}
    >
      {/* Margin shading */}
      <div
        className="absolute inset-y-0 left-0 bg-slate-300/60 dark:bg-slate-600/60 [.theme-sepia_&]:bg-[#d9ccab]/70"
        style={{ width: marginLeftMm * pxPerMm }}
      />
      <div
        className="absolute inset-y-0 right-0 bg-slate-300/60 dark:bg-slate-600/60 [.theme-sepia_&]:bg-[#d9ccab]/70"
        style={{ width: marginRightMm * pxPerMm }}
      />

      <svg width={widthPx} height={HEIGHT} className="pointer-events-none absolute left-0 top-0" aria-hidden="true">
        {Array.from({ length: Math.floor(widthMm) + 1 }, (_, mm) => {
          const x = mm * pxPerMm;
          const major = mm % 10 === 0;
          const length = major ? 9 : mm % 5 === 0 ? 6 : 3;
          return (
            <g key={mm}>
              <line
                x1={x}
                x2={x}
                y1={HEIGHT - length}
                y2={HEIGHT}
                stroke="currentColor"
                strokeWidth={major ? 1 : 0.5}
              />
              {major && mm > 0 && mm < widthMm - 3 && (
                <text x={x} y={11} textAnchor="middle" fontSize={9} fill="currentColor">
                  {mm}
                </text>
              )}
            </g>
          );
        })}
      </svg>

      {marker("left")}
      {marker("right")}
    </div>
  );
}
