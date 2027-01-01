import type { Editor, JSONContent } from "@tiptap/core";
// Type-only imports: they load the command type augmentations used below.
import type {} from "@tiptap/starter-kit";
import type {} from "@tiptap/extension-color";
import type {} from "@tiptap/extension-highlight";
import type {} from "@tiptap/extension-link";
import type {} from "@tiptap/extension-table";
import type {} from "../extensions/FontStyle";
import type {} from "../extensions/ParagraphStyle";
import katex from "katex";
import "katex/dist/katex.min.css";
import { FileBadge, FileCode, FileText, FileType, FileType2, Printer, X } from "lucide-react";
import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type ReactNode,
} from "react";
import { applyTableBorderPreset, type TableBorderPreset } from "../extensions/EnhancedTable";
import { useEditorStore } from "../store/useEditorStore";
import {
  DEFAULT_PARAGRAPH_STYLE,
  DEFAULT_TEXT_STYLE,
  FORMAT_LABELS,
  PAPER_SIZES_MM,
  type DocumentFormat,
  type PageSetup,
  type PaperSizeKey,
  type ParagraphStyle,
} from "../types/document";
import type { HtmlEditorController } from "../types/htmlEditor";
import type { RibbonModalName } from "./RibbonToolbar";

export type ActiveModal = RibbonModalName | "save" | null;

export interface InitialMath {
  latex: string;
  mode: "inline" | "block";
  /** Position of the existing math node being edited. */
  pos?: number;
  /** Id of the existing formula being edited on the HTML canvas. */
  htmlMathId?: string;
}

export interface ModalsProps {
  activeModal: ActiveModal;
  onClose: () => void;
  editor: Editor | null;
  htmlController?: HtmlEditorController | null;
  initialMath?: InitialMath | null;
  onAddComment?: (text: string) => void;
}

interface BodyProps {
  editor: Editor | null;
  htmlController?: HtmlEditorController | null;
  onClose: () => void;
}

/* ------------------------------ UI primitives ----------------------------- */

const SURFACE =
  "border-slate-200 bg-white text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 [.theme-sepia_&]:border-[#d9ccab] [.theme-sepia_&]:bg-[#f4ecd8] [.theme-sepia_&]:text-[#43342a]";
const LINE = "border-slate-200 dark:border-slate-700 [.theme-sepia_&]:border-[#d9ccab]";
const FIELD =
  "w-full rounded border border-slate-300 bg-white px-2 py-1 text-sm outline-none focus:border-blue-500 disabled:opacity-40 dark:border-slate-600 dark:bg-slate-800 [.theme-sepia_&]:border-[#d9ccab] [.theme-sepia_&]:bg-[#fbf6e9]";
const BUTTON =
  "rounded border px-3 py-1.5 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-blue-500 disabled:cursor-default disabled:opacity-40";
const PLAIN = `${BUTTON} ${LINE} enabled:hover:bg-slate-100 dark:enabled:hover:bg-slate-800 [.theme-sepia_&]:enabled:hover:bg-[#e9dfc6]`;
const PRIMARY = `${BUTTON} border-blue-600 bg-blue-600 text-white enabled:hover:bg-blue-700`;
const SELECTED = `${BUTTON} border-blue-500 bg-blue-100 text-blue-800 dark:bg-blue-900/60 dark:text-blue-100 [.theme-sepia_&]:border-[#a98b52] [.theme-sepia_&]:bg-[#e3d3a8] [.theme-sepia_&]:text-[#5b3a12]`;

const isLocked = (editor: Editor | null): editor is null => !editor || !editor.isEditable;

/** Whether the active editing surface (HTML canvas or Tiptap) rejects edits. */
function useLocked(editor: Editor | null, htmlController?: HtmlEditorController | null): boolean {
  const { editorMode } = useEditorStore();
  return htmlController ? editorMode === "view" : isLocked(editor);
}

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="flex flex-col gap-1 text-xs font-medium">
      {label}
      {children}
    </label>
  );
}

function Check({ label, checked, onChange }: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="inline-flex items-center gap-1.5 text-sm">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}

interface NumProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onChange: (value: number) => void;
}

/** Number input that keeps the typed draft and reports clamped finite values. */
function Num({ label, value, min, max, step = 1, onChange }: NumProps) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Field label={label}>
      <input
        type="number"
        className={FIELD}
        min={min}
        max={max}
        step={step}
        value={draft ?? value}
        onChange={(e) => {
          setDraft(e.target.value);
          const n = Number.parseFloat(e.target.value);
          if (Number.isFinite(n)) onChange(Math.min(max, Math.max(min, n)));
        }}
        onBlur={() => setDraft(null)}
      />
    </Field>
  );
}

function Actions({ onClose, label, disabled, onSubmit, children }: {
  onClose: () => void;
  label?: string;
  disabled?: boolean;
  onSubmit?: () => void;
  children?: ReactNode;
}) {
  return (
    <div className="mt-4 flex items-center justify-end gap-2">
      {children}
      <button type="button" className={PLAIN} onClick={onClose}>
        {onSubmit ? "취소" : "닫기"}
      </button>
      {onSubmit && (
        <button type="button" className={PRIMARY} disabled={disabled} onClick={onSubmit}>
          {label ?? "적용"}
        </button>
      )}
    </div>
  );
}

function Dialog({ title, wide, onClose, children }: {
  title: string;
  wide?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    if (!ref.current?.contains(document.activeElement)) ref.current?.focus();
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeRef.current();
        return;
      }
      if (event.key !== "Tab" || !ref.current) return;
      const items = ref.current.querySelectorAll<HTMLElement>(
        "button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled)",
      );
      if (!items.length) return;
      const first = items[0];
      const last = items[items.length - 1];
      const inside = ref.current.contains(document.activeElement);
      if (event.shiftKey && (!inside || document.activeElement === first)) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (!inside || document.activeElement === last)) {
        event.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      // Leaves focus alone when an action already moved it to the editor.
      if (document.activeElement === document.body) previous?.focus();
    };
  }, []);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4 print:hidden"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={ref}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        className={`flex max-h-[90vh] w-full flex-col rounded-xl border shadow-2xl outline-none ${wide ? "max-w-2xl" : "max-w-md"} ${SURFACE}`}
      >
        <div className={`flex items-center justify-between border-b px-4 py-3 ${LINE}`}>
          <h2 id={titleId} className="text-sm font-bold">
            {title}
          </h2>
          <button type="button" aria-label="닫기" className="rounded p-1 hover:bg-slate-500/15" onClick={onClose}>
            <X size={16} />
          </button>
        </div>
        <div className="overflow-y-auto p-4">{children}</div>
      </div>
    </div>
  );
}

/* ---------------------------------- Save ---------------------------------- */

const FORMAT_CARDS: ReadonlyArray<{
  format: DocumentFormat;
  Icon: typeof FileText;
  title: string;
  use: string;
  apps: string;
}> = [
  { format: "hwpx", Icon: FileText, title: "한컴 표준", use: "공문서·기관 제출", apps: "한컴오피스 한글 2014 이상" },
  { format: "hwp", Icon: FileBadge, title: "구형 한글 5.0", use: "기존 HWP 업무 흐름", apps: "한컴오피스 한글" },
  { format: "docx", Icon: FileType, title: "MS Word 표준", use: "협업·해외 제출", apps: "Word, Google Docs, LibreOffice" },
  { format: "doc", Icon: FileType2, title: "호환 Word/RTF", use: "구버전 Word 호환", apps: "Word 97-2003, WordPad" },
  { format: "pdf", Icon: Printer, title: "인쇄/무손실 재편집", use: "인쇄·배포", apps: "모든 PDF 뷰어" },
  { format: "html", Icon: FileCode, title: "웹 문서", use: "웹 게시·공유", apps: "모든 웹 브라우저" },
];

const KNOWN_EXTENSION = /\.(hwpx|hwp|docx|doc|pdf|html?)$/i;
const withExtension = (path: string, format: DocumentFormat) =>
  `${path.replace(KNOWN_EXTENSION, "")}${FORMAT_LABELS[format].extensions[0]}`;
const safeName = (name: string) => name.replace(/[\\/:*?"<>|]/g, "_").trim();

function SaveModal({ htmlController, onClose }: BodyProps) {
  const store = useEditorStore();
  const tab = store.activeTab;
  const [format, setFormat] = useState<DocumentFormat>(tab.currentFormat);
  const [filename, setFilename] = useState(() => safeName(tab.doc.metadata.title) || "document");
  const [path, setPath] = useState(
    () => tab.workspacePath ?? withExtension(safeName(tab.doc.metadata.title) || "document", tab.currentFormat),
  );
  const [busy, setBusy] = useState(false);

  const trimmedPath = path.trim();
  const badPath =
    /^([\\/]|[a-z]:)/i.test(trimmedPath) || trimmedPath.split(/[\\/]/).includes("..");
  const baseName = safeName(filename).replace(KNOWN_EXTENSION, "");

  const pick = (next: DocumentFormat) => {
    setFormat(next);
    setPath((current) => (current.trim() ? withExtension(current.trim(), next) : current));
  };

  const run = async (task: () => Promise<unknown>) => {
    setBusy(true);
    try {
      // Commits pending canvas edits before the document is serialized.
      htmlController?.flush();
      await task();
      onClose();
    } catch {
      // The store already shows an error toast; keep the dialog open for a retry.
      setBusy(false);
    }
  };

  return (
    <>
      <div role="radiogroup" aria-label="저장 형식" className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        {FORMAT_CARDS.map(({ format: key, Icon, title, use, apps }) => (
          <button
            key={key}
            type="button"
            role="radio"
            aria-checked={format === key}
            onClick={() => pick(key)}
            className={`${format === key ? SELECTED : PLAIN} flex flex-col items-start gap-1 text-left`}
          >
            <span className="flex items-center gap-1.5 font-bold">
              <Icon size={16} /> {FORMAT_LABELS[key].label}
            </span>
            <span className="text-xs">{title}</span>
            <span className="text-[11px] opacity-70">권장: {use}</span>
            <span className="text-[11px] opacity-70">호환: {apps}</span>
          </button>
        ))}
      </div>

      <div className="mt-4 flex items-end gap-2">
        <div className="flex-1">
          <Field label="파일명">
            <input className={FIELD} value={filename} onChange={(e) => setFilename(e.target.value)} />
          </Field>
        </div>
        <button
          type="button"
          className={PRIMARY}
          disabled={busy || !baseName}
          onClick={() =>
            void run(() =>
              window.ddoocsDesktop?.isDesktop
                ? store.saveNativeFile(format, baseName)
                : store.exportAndDownload(format, baseName),
            )
          }
        >
          {window.ddoocsDesktop?.isDesktop ? "내 PC에 저장…" : "다운로드 저장"}
        </button>
      </div>

      <div className={`mt-4 border-t pt-3 ${LINE}`}>
        <div className="flex items-end gap-2">
          <div className="flex-1">
            <Field label="워크스페이스 상대 경로">
              <input
                className={FIELD}
                value={path}
                placeholder="reports/문서.hwpx"
                aria-invalid={badPath}
                onChange={(e) => setPath(e.target.value)}
              />
            </Field>
          </div>
          <button
            type="button"
            className={PLAIN}
            disabled={busy || !trimmedPath || badPath}
            onClick={() => void run(() => store.saveWorkspaceFile(withExtension(trimmedPath, format), format))}
          >
            워크스페이스에 직접 저장
          </button>
        </div>
        {badPath && <p className="mt-1 text-xs text-red-500">워크스페이스 안의 상대 경로를 입력하세요.</p>}
      </div>
      <Actions onClose={onClose} />
    </>
  );
}

/* ---------------------------------- Table --------------------------------- */

const MAX_ROWS = 20;
const MAX_COLS = 12;
const TABLE_PRESETS: ReadonlyArray<{ preset: TableBorderPreset; label: string }> = [
  { preset: "all", label: "전체" },
  { preset: "gov", label: "공문서 표준" },
  { preset: "horizontal", label: "가로선" },
];

function TableModal({ editor, htmlController, onClose }: BodyProps) {
  const [rows, setRows] = useState(3);
  const [cols, setCols] = useState(3);
  const [header, setHeader] = useState(true);
  const [preset, setPreset] = useState<TableBorderPreset>("all");
  const locked = useLocked(editor, htmlController);

  const insert = (r: number, c: number) => {
    if (htmlController) {
      if (locked) return;
      htmlController.insertTable(Math.round(r), Math.round(c), { withHeader: header, borderPreset: preset });
      onClose();
      return;
    }
    if (isLocked(editor)) return;
    const inserted = editor
      .chain()
      .focus()
      .insertTable({ rows: Math.round(r), cols: Math.round(c), withHeaderRow: header })
      .run();
    if (inserted) applyTableBorderPreset(editor, preset);
    onClose();
  };

  return (
    <>
      <p className="mb-2 text-center text-sm" aria-live="polite">
        {Math.round(rows)}행 × {Math.round(cols)}열
      </p>
      <div
        className="mx-auto grid w-max gap-0.5"
        style={{ gridTemplateColumns: `repeat(${MAX_COLS}, 1.1rem)` }}
      >
        {Array.from({ length: MAX_ROWS * MAX_COLS }, (_, i) => {
          const r = Math.floor(i / MAX_COLS) + 1;
          const c = (i % MAX_COLS) + 1;
          return (
            <button
              key={i}
              type="button"
              tabIndex={-1}
              aria-label={`${r}행 ${c}열 표 삽입`}
              onMouseEnter={() => {
                setRows(r);
                setCols(c);
              }}
              onClick={() => insert(r, c)}
              className={`h-3 rounded-sm border ${
                r <= rows && c <= cols ? "border-blue-500 bg-blue-400/50" : "border-slate-300 dark:border-slate-600"
              }`}
            />
          );
        })}
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2">
        <Num label="행 (1~20)" value={rows} min={1} max={MAX_ROWS} onChange={setRows} />
        <Num label="열 (1~12)" value={cols} min={1} max={MAX_COLS} onChange={setCols} />
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Check label="머리글 행 포함" checked={header} onChange={setHeader} />
        <span className="ml-auto text-xs">테두리</span>
        {TABLE_PRESETS.map((p) => (
          <button
            key={p.preset}
            type="button"
            aria-pressed={preset === p.preset}
            className={preset === p.preset ? SELECTED : PLAIN}
            onClick={() => setPreset(p.preset)}
          >
            {p.label}
          </button>
        ))}
      </div>
      <Actions onClose={onClose} label="삽입" disabled={locked} onSubmit={() => insert(rows, cols)} />
    </>
  );
}

/* --------------------------------- Symbols -------------------------------- */

const range = (start: number, count: number) =>
  Array.from({ length: count }, (_, i) => String.fromCodePoint(start + i));
const words = (text: string) => text.split(" ");

const SYMBOL_GROUPS: ReadonlyArray<{ label: string; symbols: string[] }> = [
  { label: "기호/도형", symbols: words("※ ○ ● □ ■ ◇ ◆ ☆ ★ △ ▲") },
  { label: "화살표", symbols: words("→ ← ↑ ↓ ↔ ⇒ ⇔ ↗") },
  { label: "원문자", symbols: [...range(0x2460, 15), ...range(0x3260, 14), ...range(0x24d0, 26)] },
  { label: "수학/단위", symbols: words("± × ÷ ≠ ≤ ≥ ≈ ∞ ∑ √ ℃ ㎡ ㎞ ₩") },
  { label: "괄호/문장부호", symbols: words("「」 『』 《》 【】 〈〉 · … —") },
  { label: "자주 쓰는 기호", symbols: words("✓ ✔ ✗ ☑ ☐ § ¶ ° ‰ № ㈜ ㉿ ™ ® ©") },
];

const RECENT_SYMBOLS_KEY = "ddoocs_recent_symbols_v1";
const RECENT_SYMBOLS_MAX = 16;

function loadRecentSymbols(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(RECENT_SYMBOLS_KEY) ?? "[]");
    if (!Array.isArray(value)) return [];
    return value.filter((item): item is string => typeof item === "string").slice(0, RECENT_SYMBOLS_MAX);
  } catch {
    return [];
  }
}

function SymbolModal({ editor, htmlController, onClose }: BodyProps) {
  const [group, setGroup] = useState(0);
  const [recent, setRecent] = useState(loadRecentSymbols);
  const locked = useLocked(editor, htmlController);
  const insert = (symbol: string) => {
    if (htmlController) {
      if (locked) return;
      // Recent symbols come from localStorage, so they are escaped like any user text.
      htmlController.insertHtml(escapeHtml(symbol));
    } else {
      if (isLocked(editor)) return;
      // No editor focus, so several symbols can be inserted in a row.
      editor.view.dispatch(editor.state.tr.insertText(symbol).scrollIntoView());
    }
    const next = [symbol, ...recent.filter((item) => item !== symbol)].slice(0, RECENT_SYMBOLS_MAX);
    setRecent(next);
    try {
      localStorage.setItem(RECENT_SYMBOLS_KEY, JSON.stringify(next));
    } catch {
      // Storage may be full or disabled; the list then lasts only while the modal is open.
    }
  };
  const symbolButton = (symbol: string) => (
    <button
      key={symbol}
      type="button"
      disabled={locked}
      className={`${PLAIN} !px-0 text-base`}
      onClick={() => insert(symbol)}
    >
      {symbol}
    </button>
  );

  return (
    <>
      {recent.length > 0 && (
        <div className="mb-3">
          <h3 className="mb-1 text-xs font-bold">최근 사용</h3>
          <div className="grid grid-cols-8 gap-1">{recent.map(symbolButton)}</div>
        </div>
      )}
      <div role="tablist" className="mb-3 flex flex-wrap gap-1">
        {SYMBOL_GROUPS.map((g, i) => (
          <button
            key={g.label}
            type="button"
            role="tab"
            aria-selected={group === i}
            className={group === i ? SELECTED : PLAIN}
            onClick={() => setGroup(i)}
          >
            {g.label}
          </button>
        ))}
      </div>
      <div role="tabpanel" className="grid grid-cols-8 gap-1">
        {SYMBOL_GROUPS[group].symbols.map(symbolButton)}
      </div>
      <Actions onClose={onClose} />
    </>
  );
}

/* ---------------------------------- Math ---------------------------------- */

const FORMULAS = [
  { label: "분수", latex: "\\frac{a}{b}" },
  { label: "제곱근", latex: "\\sqrt{x}" },
  { label: "적분", latex: "\\int_{a}^{b} f(x)\\,dx" },
  { label: "시그마", latex: "\\sum_{i=1}^{n} a_i" },
  { label: "행렬", latex: "\\begin{pmatrix} a & b \\\\ c & d \\end{pmatrix}" },
  { label: "근의 공식", latex: "x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}" },
];

function MathModal({ editor, htmlController, onClose, initial }: BodyProps & { initial?: InitialMath | null }) {
  const [latex, setLatex] = useState(initial?.latex ?? "");
  const [mode, setMode] = useState<InitialMath["mode"]>(initial?.mode ?? "inline");
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const html = useMemo(
    () => katex.renderToString(latex, { throwOnError: false, displayMode: mode === "block" }),
    [latex, mode],
  );

  const addFormula = (formula: string) => {
    const input = inputRef.current;
    const start = input?.selectionStart ?? latex.length;
    const end = input?.selectionEnd ?? latex.length;
    setLatex(latex.slice(0, start) + formula + latex.slice(end));
    input?.focus();
  };

  const locked = useLocked(editor, htmlController);
  const editing = htmlController ? initial?.htmlMathId !== undefined : initial?.pos !== undefined;

  const submit = () => {
    if (htmlController) {
      if (locked || !latex.trim()) return;
      htmlController.insertMath(latex.trim(), mode, initial?.htmlMathId);
      onClose();
      return;
    }
    if (isLocked(editor) || !latex.trim()) return;
    const type = mode === "block" ? "mathBlock" : "mathInline";
    const content: JSONContent = { type, attrs: { latex: latex.trim() } };
    const pos = initial?.pos;
    const node = pos === undefined ? null : editor.state.doc.nodeAt(pos);

    if (pos !== undefined && (node?.type.name === "mathInline" || node?.type.name === "mathBlock")) {
      if (node.type.name === type) {
        editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, latex: latex.trim() }));
      } else {
        editor.chain().focus().insertContentAt({ from: pos, to: pos + node.nodeSize }, content).run();
      }
    } else {
      editor.chain().focus().insertContent(content).run();
    }
    onClose();
  };

  return (
    <>
      <div className="mb-2 flex flex-wrap gap-1">
        {FORMULAS.map((f) => (
          <button key={f.label} type="button" className={PLAIN} onClick={() => addFormula(f.latex)}>
            {f.label}
          </button>
        ))}
      </div>
      <Field label="LaTeX (Ctrl+Enter로 삽입)">
        <textarea
          ref={inputRef}
          autoFocus
          rows={4}
          className={`${FIELD} font-mono`}
          value={latex}
          onChange={(e) => setLatex(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
              e.preventDefault();
              submit();
            }
          }}
        />
      </Field>
      <div role="radiogroup" aria-label="수식 배치" className="my-2 flex gap-4">
        {(["inline", "block"] as const).map((value) => (
          <label key={value} className="inline-flex items-center gap-1.5 text-sm">
            <input type="radio" name="math-mode" checked={mode === value} onChange={() => setMode(value)} />
            {value === "inline" ? "인라인 수식" : "블록 수식"}
          </label>
        ))}
      </div>
      <div aria-label="미리보기" className={`min-h-16 overflow-x-auto rounded border p-3 text-center ${LINE}`}>
        {latex.trim() ? (
          <span dangerouslySetInnerHTML={{ __html: html }} />
        ) : (
          <span className="text-sm opacity-50">미리보기</span>
        )}
      </div>
      <Actions
        onClose={onClose}
        label={editing ? "수정" : "삽입"}
        disabled={locked || !latex.trim()}
        onSubmit={submit}
      />
    </>
  );
}

/* ------------------------------- Char shape ------------------------------- */

const FONTS = [
  "Noto Sans KR",
  "Noto Serif KR",
  "Nanum Gothic",
  "Nanum Myeongjo",
  "Pretendard",
  "Malgun Gothic",
  "Arial",
  "Georgia",
  "Times New Roman",
  "JetBrains Mono",
];

const CHAR_MARKS = [
  { key: "bold", label: "굵게" },
  { key: "italic", label: "기울임" },
  { key: "underline", label: "밑줄" },
  { key: "strike", label: "취소선" },
  { key: "superscript", label: "위 첨자" },
  { key: "subscript", label: "아래 첨자" },
] as const;
type CharMark = (typeof CHAR_MARKS)[number]["key"];

type CharValues = Record<CharMark, boolean> & {
  fontFamily: string;
  fontSizePt: number;
  letterSpacingPct: number;
  charScalePct: number;
  color: string | null;
  highlight: string | null;
};

const hexOr = (value: string | null, fallback: string) =>
  value && /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;

function CharShapeModal({ editor, htmlController, onClose }: BodyProps) {
  const locked = useLocked(editor, htmlController);
  const [initial] = useState<CharValues>(() => {
    if (htmlController) {
      const state = htmlController.getSelectionState();
      return {
        fontFamily: state.fontFamily,
        fontSizePt: state.fontSizePt,
        letterSpacingPct: state.letterSpacingPct,
        charScalePct: state.charScalePct,
        color: state.color,
        highlight: state.highlight,
        bold: state.bold,
        italic: state.italic,
        underline: state.underline,
        strike: state.strikethrough,
        superscript: state.superscript,
        subscript: state.subscript,
      };
    }
    const attrs: Record<string, any> = editor?.getAttributes("textStyle") ?? {};
    const active = (name: string) => editor?.isActive(name) ?? false;
    return {
      fontFamily: attrs.fontFamily ?? DEFAULT_TEXT_STYLE.fontFamily,
      fontSizePt: attrs.fontSizePt ?? DEFAULT_TEXT_STYLE.fontSizePt,
      letterSpacingPct: attrs.letterSpacingPct ?? 0,
      charScalePct: attrs.charScalePct ?? 100,
      color: attrs.color ?? null,
      highlight: editor?.getAttributes("highlight").color ?? null,
      bold: active("bold"),
      italic: active("italic"),
      underline: active("underline"),
      strike: active("strike"),
      superscript: active("superscript"),
      subscript: active("subscript"),
    };
  });
  // Only touched fields are applied, so mixed formatting in the selection survives.
  const [patch, setPatch] = useState<Partial<CharValues>>({});
  const value: CharValues = { ...initial, ...patch };
  const set = (next: Partial<CharValues>) => setPatch((current) => ({ ...current, ...next }));

  const toggle = (key: CharMark, on: boolean) => {
    const next: Partial<CharValues> = { [key]: on };
    if (on && key === "superscript") next.subscript = false;
    if (on && key === "subscript") next.superscript = false;
    set(next);
  };

  const submit = () => {
    if (htmlController) {
      if (locked) return;
      const { strike, ...style } = patch;
      htmlController.applyTextStyle(strike === undefined ? style : { ...style, strikethrough: strike });
      onClose();
      return;
    }
    if (isLocked(editor)) return;
    const chain = editor.chain().focus();
    for (const { key } of CHAR_MARKS) {
      if (patch[key] === false) chain.unsetMark(key);
    }
    for (const { key } of CHAR_MARKS) {
      if (patch[key] === true) chain.setMark(key);
    }
    if (patch.fontFamily !== undefined) chain.setFontFamily(patch.fontFamily);
    if (patch.fontSizePt !== undefined) chain.setFontSizePt(patch.fontSizePt);
    if (patch.letterSpacingPct !== undefined) chain.setLetterSpacingPct(patch.letterSpacingPct);
    if (patch.charScalePct !== undefined) chain.setCharScalePct(patch.charScalePct);
    if (patch.color !== undefined) {
      if (patch.color) chain.setColor(patch.color);
      else chain.unsetColor();
    }
    if (patch.highlight !== undefined) {
      if (patch.highlight) chain.setHighlight({ color: patch.highlight });
      else chain.unsetHighlight();
    }
    chain.run();
    onClose();
  };

  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <Field label="글꼴">
          <select className={FIELD} value={value.fontFamily} onChange={(e) => set({ fontFamily: e.target.value })}>
            {!FONTS.includes(value.fontFamily) && <option value={value.fontFamily}>{value.fontFamily}</option>}
            {FONTS.map((font) => (
              <option key={font} value={font}>
                {font}
              </option>
            ))}
          </select>
        </Field>
        <Num label="크기 (pt)" value={value.fontSizePt} min={1} max={500} step={0.5} onChange={(fontSizePt) => set({ fontSizePt })} />
        <Num label="자간 (%)" value={value.letterSpacingPct} min={-50} max={50} onChange={(letterSpacingPct) => set({ letterSpacingPct })} />
        <Num label="장평 (%)" value={value.charScalePct} min={50} max={200} onChange={(charScalePct) => set({ charScalePct })} />
      </div>
      <div className="mt-3 grid grid-cols-3 gap-2">
        {CHAR_MARKS.map((m) => (
          <Check key={m.key} label={m.label} checked={value[m.key]} onChange={(on) => toggle(m.key, on)} />
        ))}
      </div>
      <div className="mt-3 grid grid-cols-2 gap-3">
        {([
          { key: "color", label: "글자색", fallback: "#1f2937", clear: "기본색" },
          { key: "highlight", label: "형광펜", fallback: "#fef08a", clear: "없음" },
        ] as const).map((c) => (
          <div key={c.key} className="flex items-center gap-2 text-xs">
            {c.label}
            <input
              type="color"
              aria-label={c.label}
              className="h-7 w-12 cursor-pointer bg-transparent"
              value={hexOr(value[c.key], c.fallback)}
              onChange={(e) => set({ [c.key]: e.target.value })}
            />
            <button type="button" className={PLAIN} onClick={() => set({ [c.key]: null })}>
              {c.clear}
            </button>
          </div>
        ))}
      </div>
      <p
        className={`mt-3 rounded border p-3 text-center ${LINE}`}
        style={{
          fontFamily: value.fontFamily,
          fontSize: `${Math.min(value.fontSizePt, 48)}pt`,
          fontWeight: value.bold ? 700 : 400,
          fontStyle: value.italic ? "italic" : "normal",
          textDecoration: [value.underline && "underline", value.strike && "line-through"].filter(Boolean).join(" "),
          letterSpacing: `${value.letterSpacingPct / 100}em`,
          color: value.color ?? undefined,
        }}
      >
        <span style={{ backgroundColor: value.highlight ?? undefined }}>가나다 AaBb 123</span>
      </p>
      <Actions onClose={onClose} disabled={locked} onSubmit={submit} />
    </>
  );
}

/* ------------------------------- Para shape ------------------------------- */

const ALIGN_OPTIONS: ReadonlyArray<{ value: ParagraphStyle["align"]; label: string }> = [
  { value: "left", label: "왼쪽" },
  { value: "center", label: "가운데" },
  { value: "right", label: "오른쪽" },
  { value: "justify", label: "양쪽" },
  { value: "distribute", label: "배분" },
];

type ParaValues = Pick<
  ParagraphStyle,
  "align" | "lineHeight" | "spaceBeforePt" | "spaceAfterPt" | "indentLeftPt" | "indentFirstLinePt"
>;

function ParaShapeModal({ editor, htmlController, onClose }: BodyProps) {
  const locked = useLocked(editor, htmlController);
  const [initial] = useState<ParaValues>(() => {
    if (htmlController) {
      const { align, lineHeight, spaceBeforePt, spaceAfterPt, indentLeftPt, indentFirstLinePt } =
        htmlController.getSelectionState();
      return { align, lineHeight, spaceBeforePt, spaceAfterPt, indentLeftPt, indentFirstLinePt };
    }
    const attrs: Record<string, any> = !editor
      ? {}
      : editor.getAttributes(editor.isActive("heading") ? "heading" : "paragraph");
    return {
      align: attrs.align ?? DEFAULT_PARAGRAPH_STYLE.align,
      lineHeight: attrs.lineHeight ?? DEFAULT_PARAGRAPH_STYLE.lineHeight,
      spaceBeforePt: attrs.spaceBeforePt ?? 0,
      spaceAfterPt: attrs.spaceAfterPt ?? 0,
      indentLeftPt: attrs.indentLeftPt ?? 0,
      indentFirstLinePt: attrs.indentFirstLinePt ?? 0,
    };
  });
  const [patch, setPatch] = useState<Partial<ParaValues>>({});
  const value: ParaValues = { ...initial, ...patch };
  const set = (next: Partial<ParaValues>) => setPatch((current) => ({ ...current, ...next }));

  const submit = () => {
    if (htmlController) {
      if (locked) return;
      htmlController.applyParagraphStyle(patch);
      onClose();
      return;
    }
    if (isLocked(editor)) return;
    const chain = editor.chain().focus();
    if (patch.align !== undefined) chain.setParagraphAlign(patch.align);
    if (patch.lineHeight !== undefined) chain.setLineHeightPct(patch.lineHeight);
    if (patch.spaceBeforePt !== undefined || patch.spaceAfterPt !== undefined) {
      chain.setParagraphSpacing(value.spaceBeforePt, value.spaceAfterPt);
    }
    if (patch.indentLeftPt !== undefined || patch.indentFirstLinePt !== undefined) {
      chain.setParagraphIndent(value.indentLeftPt, value.indentFirstLinePt);
    }
    chain.run();
    onClose();
  };

  return (
    <>
      <div role="radiogroup" aria-label="정렬" className="mb-3 flex flex-wrap gap-1">
        {ALIGN_OPTIONS.map((option) => (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={value.align === option.value}
            className={value.align === option.value ? SELECTED : PLAIN}
            onClick={() => set({ align: option.value })}
          >
            {option.label}
          </button>
        ))}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <Num label="줄 간격 (%)" value={value.lineHeight} min={50} max={500} step={5} onChange={(lineHeight) => set({ lineHeight })} />
        <Num label="문단 위 간격 (pt)" value={value.spaceBeforePt} min={0} max={200} onChange={(spaceBeforePt) => set({ spaceBeforePt })} />
        <Num label="문단 아래 간격 (pt)" value={value.spaceAfterPt} min={0} max={200} onChange={(spaceAfterPt) => set({ spaceAfterPt })} />
        <Num label="왼쪽 여백 (pt)" value={value.indentLeftPt} min={0} max={400} onChange={(indentLeftPt) => set({ indentLeftPt })} />
        <Num label="첫 줄 들여쓰기 (pt)" value={value.indentFirstLinePt} min={-200} max={200} onChange={(indentFirstLinePt) => set({ indentFirstLinePt })} />
      </div>
      <Actions onClose={onClose} disabled={locked} onSubmit={submit} />
    </>
  );
}

/* ------------------------------- Page setup ------------------------------- */

const MARGIN_PRESETS = [
  { label: "한컴 공문서", top: 20, bottom: 15, left: 20, right: 20 },
  { label: "MS Word", top: 25.4, bottom: 25.4, left: 25.4, right: 25.4 },
  { label: "좁게", top: 12.7, bottom: 12.7, left: 12.7, right: 12.7 },
];

const MARGIN_FIELDS = [
  { key: "marginTopMm", label: "위 (mm)" },
  { key: "marginBottomMm", label: "아래 (mm)" },
  { key: "marginLeftMm", label: "왼쪽 (mm)" },
  { key: "marginRightMm", label: "오른쪽 (mm)" },
] as const;

function PageSetupModal({ onClose }: BodyProps) {
  const store = useEditorStore();
  const [draft, setDraft] = useState<PageSetup>(() => ({ ...store.activeTab.doc.pageSetup }));
  const set = (next: Partial<PageSetup>) => setDraft((current) => ({ ...current, ...next }));
  const viewOnly = store.editorMode === "view";

  const setPaper = (key: string) => {
    if (!(key in PAPER_SIZES_MM)) return;
    const { widthMm, heightMm } = PAPER_SIZES_MM[key as PaperSizeKey];
    const landscape = draft.orientation === "landscape";
    set({
      paperSize: key,
      widthMm: landscape ? heightMm : widthMm,
      heightMm: landscape ? widthMm : heightMm,
    });
  };
  const setOrientation = (orientation: PageSetup["orientation"]) => {
    if (orientation === draft.orientation) return;
    set({ orientation, widthMm: draft.heightMm, heightMm: draft.widthMm });
  };

  return (
    <>
      <div className="grid grid-cols-2 gap-3">
        <Field label="용지 규격">
          <select className={FIELD} value={draft.paperSize} onChange={(e) => setPaper(e.target.value)}>
            {!(draft.paperSize in PAPER_SIZES_MM) && <option value={draft.paperSize}>{draft.paperSize}</option>}
            {Object.keys(PAPER_SIZES_MM).map((key) => (
              <option key={key} value={key}>
                {key}
              </option>
            ))}
          </select>
        </Field>
        <Field label="방향">
          <select
            className={FIELD}
            value={draft.orientation}
            onChange={(e) => setOrientation(e.target.value === "landscape" ? "landscape" : "portrait")}
          >
            <option value="portrait">세로</option>
            <option value="landscape">가로</option>
          </select>
        </Field>
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-1">
        <span className="mr-1 text-xs">여백 프리셋</span>
        {MARGIN_PRESETS.map((m) => (
          <button
            key={m.label}
            type="button"
            className={PLAIN}
            onClick={() =>
              set({ marginTopMm: m.top, marginBottomMm: m.bottom, marginLeftMm: m.left, marginRightMm: m.right })
            }
          >
            {m.label}
          </button>
        ))}
      </div>
      <div className="mt-2 grid grid-cols-4 gap-2">
        {MARGIN_FIELDS.map((f) => (
          <Num key={f.key} label={f.label} value={draft[f.key]} min={0} max={80} step={0.1} onChange={(v) => set({ [f.key]: v })} />
        ))}
      </div>

      <div className="mt-3 grid grid-cols-2 gap-3">
        <Field label="머리말">
          <input className={FIELD} value={draft.headerText} onChange={(e) => set({ headerText: e.target.value })} />
        </Field>
        <Field label="꼬리말">
          <input className={FIELD} value={draft.footerText} onChange={(e) => set({ footerText: e.target.value })} />
        </Field>
        <Field label="쪽 번호 형식">
          <select
            className={FIELD}
            disabled={!draft.showPageNumbers}
            value={draft.pageNumberFormat}
            onChange={(e) => set({ pageNumberFormat: e.target.value })}
          >
            <option value="dash">- 1 - (dash)</option>
            <option value="plain">1 (plain)</option>
            <option value="fraction">1 / 3 (fraction)</option>
          </select>
        </Field>
        <Field label="다단">
          <select className={FIELD} value={draft.columns} onChange={(e) => set({ columns: Number(e.target.value) })}>
            {[1, 2, 3].map((n) => (
              <option key={n} value={n}>
                {n}단
              </option>
            ))}
          </select>
        </Field>
        <Field label="워터마크">
          <input className={FIELD} value={draft.watermarkText} onChange={(e) => set({ watermarkText: e.target.value })} />
        </Field>
        <Field label="쪽 테두리">
          <select className={FIELD} value={draft.pageBorder} onChange={(e) => set({ pageBorder: e.target.value })}>
            <option value="none">없음</option>
            <option value="thin">실선</option>
            <option value="double">이중선</option>
          </select>
        </Field>
      </div>
      <div className="mt-3 flex flex-wrap gap-4">
        <Check label="자동 쪽 번호" checked={draft.showPageNumbers} onChange={(showPageNumbers) => set({ showPageNumbers })} />
        <Check label="L자 크롭 마크" checked={draft.showCropMarks} onChange={(showCropMarks) => set({ showCropMarks })} />
      </div>
      <Actions
        onClose={onClose}
        disabled={viewOnly}
        onSubmit={() => {
          store.updatePageSetup(draft);
          onClose();
        }}
      />
    </>
  );
}

/* ---------------------------------- Link ---------------------------------- */

/** Adds a scheme when missing; returns null for script-like URLs. */
function normalizeUrl(raw: string): string | null {
  const url = raw.trim();
  if (!url || /^(javascript|data|vbscript):/i.test(url.replace(/[\u0000-\u0020]/g, ""))) return null;
  return /^([a-z][a-z0-9+.-]*:|#|\/|\.)/i.test(url) ? url : `https://${url}`;
}

function LinkModal({ editor, htmlController, onClose }: BodyProps) {
  const [htmlInitial] = useState(() => {
    const state = htmlController?.getSelectionState();
    return {
      href: state?.activeLink?.href ?? "",
      text: state?.activeLink?.text || (state?.selectedText ?? ""),
      hasLink: Boolean(state?.activeLink),
    };
  });
  const [url, setUrl] = useState<string>(() =>
    htmlController ? htmlInitial.href : (editor?.getAttributes("link").href ?? ""),
  );
  const [text, setText] = useState(htmlInitial.text);
  const original = useRef("");
  const href = normalizeUrl(url);
  const hasLink = htmlController ? htmlInitial.hasLink : (editor?.isActive("link") ?? false);
  const locked = useLocked(editor, htmlController);

  useEffect(() => {
    if (!editor || htmlController) return;
    if (editor.state.selection.empty && editor.isActive("link")) editor.commands.extendMarkRange("link");
    const { from, to } = editor.state.selection;
    original.current = editor.state.doc.textBetween(from, to, " ");
    setText(original.current);
  }, [editor, htmlController]);

  const submit = () => {
    if (htmlController) {
      if (locked || !href) return;
      htmlController.insertLink(href, text || undefined);
      onClose();
      return;
    }
    if (isLocked(editor) || !href) return;
    const label = text || url.trim();
    if (!editor.state.selection.empty && label === original.current) {
      editor.chain().focus().setLink({ href }).run();
    } else {
      const marks = editor.state.selection.$from
        .marks()
        .filter((mark) => mark.type.name !== "link")
        .map((mark) => mark.toJSON());
      editor
        .chain()
        .focus()
        .insertContent({ type: "text", text: label, marks: [...marks, { type: "link", attrs: { href } }] })
        .run();
    }
    onClose();
  };

  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <div className="flex flex-col gap-3">
        <Field label="URL">
          <input autoFocus className={FIELD} value={url} placeholder="https://" onChange={(e) => setUrl(e.target.value)} />
        </Field>
        <Field label="표시 텍스트">
          <input className={FIELD} value={text} onChange={(e) => setText(e.target.value)} />
        </Field>
        {url.trim() && !href && <p className="text-xs text-red-500">사용할 수 없는 URL입니다.</p>}
      </div>
      {/* Enables submitting with Enter. */}
      <button type="submit" hidden />
      <Actions onClose={onClose} disabled={locked || !href} onSubmit={submit}>
        {hasLink && !locked && (
          <button
            type="button"
            className={`${PLAIN} mr-auto`}
            onClick={() => {
              if (htmlController) htmlController.unlink();
              else editor?.chain().focus().extendMarkRange("link").unsetLink().run();
              onClose();
            }}
          >
            링크 해제
          </button>
        )}
      </Actions>
    </form>
  );
}

/* ---------------------------------- Image --------------------------------- */

function ImageModal({ editor, htmlController, onClose }: BodyProps) {
  const store = useEditorStore();
  const [current] = useState<Record<string, any> | null>(() =>
    !htmlController && editor?.isActive("resizableImage") ? editor.getAttributes("resizableImage") : null,
  );
  const locked = useLocked(editor, htmlController);
  const [src, setSrc] = useState<string>(current?.src ?? "");
  const [widthMm, setWidthMm] = useState<number>(current?.widthMm ?? 100);
  const [align, setAlign] = useState<string>(current?.align ?? "center");
  const [caption, setCaption] = useState<string>(current?.caption ?? "");
  const [sizeTouched, setSizeTouched] = useState(false);
  const isData = src.startsWith("data:");

  const onFile = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      store.showToast("이미지 파일만 넣을 수 있습니다.", "error");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setSrc(String(reader.result));
    reader.onerror = () => store.showToast("이미지를 읽지 못했습니다.", "error");
    reader.readAsDataURL(file);
  };

  const submit = () => {
    if (htmlController) {
      if (locked || !src.trim()) return;
      htmlController.insertImage(src.trim(), caption.trim() || undefined, {
        widthMm,
        align: align as "left" | "center" | "right",
      });
      onClose();
      return;
    }
    if (isLocked(editor) || !src.trim()) return;
    const attrs = {
      src: src.trim(),
      widthMm,
      align,
      caption: caption.trim() || null,
      alt: current?.alt ?? (caption.trim() || null),
    };
    if (current) {
      // A new width drops the fixed height so the aspect ratio is kept.
      editor
        .chain()
        .focus()
        .updateAttributes("resizableImage", sizeTouched ? { ...attrs, heightMm: null } : { ...attrs, widthMm: current.widthMm })
        .run();
    } else {
      editor.chain().focus().insertContent({ type: "resizableImage", attrs }).run();
    }
    onClose();
  };

  return (
    <>
      <div className="flex flex-col gap-3">
        <Field label="이미지 파일">
          <input type="file" accept="image/*" className={FIELD} onChange={onFile} />
        </Field>
        <Field label="또는 이미지 URL">
          <input
            className={FIELD}
            value={isData ? "" : src}
            placeholder={isData ? "업로드한 파일을 사용합니다" : "https://"}
            onChange={(e) => setSrc(e.target.value)}
          />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Num
            label="너비 (mm)"
            value={widthMm}
            min={10}
            max={400}
            onChange={(v) => {
              setWidthMm(v);
              setSizeTouched(true);
            }}
          />
          <Field label="정렬">
            <select className={FIELD} value={align} onChange={(e) => setAlign(e.target.value)}>
              <option value="left">왼쪽</option>
              <option value="center">가운데</option>
              <option value="right">오른쪽</option>
            </select>
          </Field>
        </div>
        <Field label={htmlController ? "대체 텍스트" : "캡션"}>
          <input className={FIELD} value={caption} onChange={(e) => setCaption(e.target.value)} />
        </Field>
        {src && <img src={src} alt="미리보기" className="mx-auto max-h-40 object-contain" />}
      </div>
      <Actions onClose={onClose} label={current ? "수정" : "삽입"} disabled={locked || !src.trim()} onSubmit={submit} />
    </>
  );
}

/* --------------------------------- Comment -------------------------------- */

function CommentModal({
  editor,
  htmlController,
  onClose,
  onAddComment,
}: BodyProps & { onAddComment?: (text: string) => void }) {
  const store = useEditorStore();
  const [text, setText] = useState("");
  // Read before the textarea takes focus away from the canvas.
  const [htmlHasSelection] = useState(() => htmlController?.getSelectionState().hasSelection ?? false);
  const noSelection = htmlController ? !htmlHasSelection : !editor || editor.state.selection.empty;
  const disabled = !text.trim() || noSelection || store.editorMode === "view";

  const submit = () => {
    if (disabled) return;
    if (htmlController) {
      const commentId = store.addComment(text);
      // A comment that could not be anchored is not kept.
      if (commentId && !htmlController.addCommentMark(commentId)) {
        store.deleteComment(commentId);
        store.showToast("선택한 영역에는 댓글을 달 수 없습니다.", "error");
        return;
      }
    } else if (onAddComment) {
      onAddComment(text.trim());
    } else {
      const commentId = store.addComment(text);
      if (commentId) editor?.chain().focus().setMark("comment", { commentId }).run();
    }
    onClose();
  };

  return (
    <>
      <Field label="댓글 (Ctrl+Enter로 저장)">
        <textarea
          autoFocus
          rows={4}
          className={FIELD}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
              e.preventDefault();
              submit();
            }
          }}
        />
      </Field>
      {noSelection && <p className="mt-2 text-xs text-amber-600">댓글을 달 텍스트를 먼저 선택하세요.</p>}
      <Actions onClose={onClose} label="저장" disabled={disabled} onSubmit={submit} />
    </>
  );
}

/* ------------------------------- Word count ------------------------------- */

function collectStats(editor: Editor) {
  const { doc } = editor.state;
  let paragraphs = 0;
  let tables = 0;
  let images = 0;
  doc.descendants((node) => {
    if (node.isTextblock && node.textContent.trim()) paragraphs += 1;
    if (node.type.name === "table") tables += 1;
    if (node.type.name === "resizableImage") images += 1;
  });
  const text = doc.textBetween(0, doc.content.size, "\n", (leaf) => {
    if (leaf.type.name === "smartChip") return leaf.attrs.text ?? "";
    if (leaf.type.name === "mathInline" || leaf.type.name === "mathBlock") return leaf.attrs.latex ?? "";
    return leaf.type.name === "hardBreak" ? "\n" : "";
  });
  const withSpaces = [...text.replace(/\n/g, "")].length;
  const withoutSpaces = [...text.replace(/\s/g, "")].length;
  return {
    withSpaces,
    withoutSpaces,
    words: text.split(/\s+/).filter(Boolean).length,
    paragraphs,
    tables,
    images,
    manuscript: Math.ceil(withSpaces / 200),
    bytes: new TextEncoder().encode(text).length,
    // About 500 non-space characters per minute for Korean prose.
    minutes: Math.ceil(withoutSpaces / 500),
  };
}

function WordCountModal({ editor, htmlController, onClose }: BodyProps) {
  const [metrics] = useState(() => htmlController?.getMetrics() ?? null);
  const [stats] = useState(() => (!htmlController && editor ? collectStats(editor) : null));
  const n = (value: number) => value.toLocaleString("ko-KR");
  const rows: Array<[string, string]> = metrics
    ? [
        ["글자 수 (공백 포함)", `${n(metrics.chars)}자`],
        ["글자 수 (공백 제외)", `${n(metrics.charsNoSpace)}자`],
        ["단어 수", `${n(metrics.words)}개`],
        ["쪽 수", `${n(metrics.pages)}쪽`],
        ["200자 원고지", `${n(Math.ceil(metrics.chars / 200))}매`],
        ["UTF-8 바이트", `${n(metrics.bytes)} B`],
      ]
    : !stats
    ? []
    : [
        ["글자 수 (공백 포함)", `${n(stats.withSpaces)}자`],
        ["글자 수 (공백 제외)", `${n(stats.withoutSpaces)}자`],
        ["단어 수", `${n(stats.words)}개`],
        ["문단 수", `${n(stats.paragraphs)}개`],
        ["표", `${n(stats.tables)}개`],
        ["이미지", `${n(stats.images)}개`],
        ["200자 원고지", `${n(stats.manuscript)}매`],
        ["UTF-8 바이트", `${n(stats.bytes)} B`],
        ["예상 읽기 시간", `약 ${n(stats.minutes)}분`],
      ];

  return (
    <>
      <dl className="text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className={`flex justify-between border-b py-1.5 ${LINE}`}>
            <dt>{label}</dt>
            <dd className="font-semibold tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <Actions onClose={onClose} />
    </>
  );
}

/* ----------------------------- Version history ---------------------------- */

function VersionHistoryModal({ htmlController, onClose }: BodyProps) {
  const store = useEditorStore();
  const [label, setLabel] = useState("");
  const { snapshots } = store.activeTab;
  const viewOnly = store.editorMode === "view";

  return (
    <>
      <div className="flex items-end gap-2">
        <div className="flex-1">
          <Field label="버전 이름 (선택)">
            <input className={FIELD} value={label} onChange={(e) => setLabel(e.target.value)} />
          </Field>
        </div>
        <button
          type="button"
          className={PRIMARY}
          onClick={() => {
            htmlController?.flush();
            store.saveSnapshot(label);
            setLabel("");
          }}
        >
          현재 상태 스냅샷 저장
        </button>
      </div>
      {snapshots.length === 0 ? (
        <p className="py-6 text-center text-sm opacity-60">저장된 버전이 없습니다.</p>
      ) : (
        <ol className={`ml-1 mt-4 border-l-2 pl-3 ${LINE}`}>
          {snapshots.map((s) => (
            <li key={s.id} className="mb-2">
              <button
                type="button"
                disabled={viewOnly}
                className={`${PLAIN} w-full text-left`}
                onClick={() => {
                  if (!window.confirm(`'${s.label}' 버전을 복원할까요? 저장하지 않은 현재 내용은 사라집니다.`)) return;
                  // Flushed first, so a pending canvas edit cannot overwrite the restored HTML.
                  htmlController?.flush();
                  store.restoreSnapshot(s.id);
                  onClose();
                }}
              >
                <span className="block font-medium">{s.label}</span>
                <time dateTime={s.timestamp} className="text-xs opacity-60">
                  {new Date(s.timestamp).toLocaleString("ko-KR")}
                </time>
              </button>
            </li>
          ))}
        </ol>
      )}
      <Actions onClose={onClose} />
    </>
  );
}

/* --------------------------- Shortcuts and about -------------------------- */

const SHORTCUTS: ReadonlyArray<{ group: string; items: ReadonlyArray<[string, string]> }> = [
  {
    group: "파일 (공통)",
    items: [
      ["Ctrl+S", "저장"],
      ["Ctrl+Shift+S", "다른 이름으로 저장"],
      ["Ctrl+O", "열기"],
      ["Ctrl+P", "인쇄"],
      ["Ctrl+W", "탭 닫기"],
    ],
  },
  {
    group: "편집 (Google Docs / MS Word)",
    items: [
      ["Ctrl+F", "찾기"],
      ["Ctrl+H", "바꾸기"],
      ["Ctrl+Enter", "쪽 나누기"],
      ["/", "슬래시 커맨드"],
      ["Ctrl+Shift+V", "서식 없이 붙여넣기"],
      ["Ctrl+] / Ctrl+[", "글자 크기 1pt 키우기 / 줄이기"],
      ["Ctrl+Shift+L/E/R/J", "왼쪽 / 가운데 / 오른쪽 / 양쪽 정렬"],
      ["Tab / Shift+Tab", "들여쓰기 / 내어쓰기"],
      ["Ctrl+Alt+M", "댓글(메모) 넣기"],
      ["Ctrl+F10", "문자표"],
      ["Ctrl+클릭", "링크 열기"],
    ],
  },
  {
    group: "글자 모양 (한컴오피스)",
    items: [
      ["Alt+Shift+N", "자간 좁게"],
      ["Alt+Shift+W", "자간 넓게"],
      ["Alt+Shift+J", "장평 좁게"],
      ["Alt+Shift+K", "장평 넓게"],
      ["Alt+C", "모양 복사"],
    ],
  },
  {
    group: "표 (한컴오피스)",
    items: [
      ["F5", "셀 블록 지정"],
      ["M", "셀 합치기 (셀 블록 상태)"],
      ["S", "셀 나누기 (셀 블록 상태)"],
    ],
  },
];

function ShortcutsModal({ onClose }: BodyProps) {
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        {SHORTCUTS.map((section) => (
          <section key={section.group}>
            <h3 className="mb-1 text-xs font-bold">{section.group}</h3>
            <dl className="text-sm">
              {section.items.map(([keys, description]) => (
                <div key={keys} className={`flex items-center justify-between gap-2 border-b py-1 ${LINE}`}>
                  <dt>
                    <kbd className={`rounded border px-1.5 font-mono text-xs ${LINE}`}>{keys}</kbd>
                  </dt>
                  <dd className="text-right">{description}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
      </div>
      <Actions onClose={onClose} />
    </>
  );
}

function AboutModal({ onClose }: BodyProps) {
  return (
    <>
      <p className="text-sm font-semibold">DDoocs Studio 1.0.4</p>
      <p className="mt-2 text-sm">HWPX, HWP, DOCX, DOC, PDF, HTML 문서를 편집하는 워드 프로세서입니다.</p>
      <Actions onClose={onClose} />
    </>
  );
}

/* --------------------------------- Modals --------------------------------- */

const TITLES: Record<Exclude<ActiveModal, null>, string> = {
  save: "다른 이름으로 저장 / 내보내기",
  table: "표 삽입",
  symbol: "문자표 / 특수기호",
  math: "수식 편집",
  charShape: "글자 모양",
  paraShape: "문단 모양",
  pageSetup: "편집 용지",
  link: "하이퍼링크",
  image: "이미지",
  comment: "새 댓글",
  wordCount: "문서 통계",
  versionHistory: "버전 기록",
  shortcuts: "단축키",
  about: "DDoocs 정보",
};

const WIDE: ReadonlySet<ActiveModal> = new Set<ActiveModal>(["save", "pageSetup", "shortcuts", "math"]);

export default function Modals({
  activeModal,
  onClose,
  editor,
  htmlController = null,
  initialMath,
  onAddComment,
}: ModalsProps) {
  const { activeTabId } = useEditorStore();
  if (!activeModal) return null;

  const props: BodyProps = { editor, htmlController, onClose };
  const renderBody = () => {
    switch (activeModal) {
      case "save":
        return <SaveModal {...props} />;
      case "table":
        return <TableModal {...props} />;
      case "symbol":
        return <SymbolModal {...props} />;
      case "math":
        return <MathModal {...props} initial={initialMath} />;
      case "charShape":
        return <CharShapeModal {...props} />;
      case "paraShape":
        return <ParaShapeModal {...props} />;
      case "pageSetup":
        return <PageSetupModal {...props} />;
      case "link":
        return <LinkModal {...props} />;
      case "image":
        return <ImageModal {...props} />;
      case "comment":
        return <CommentModal {...props} onAddComment={onAddComment} />;
      case "wordCount":
        return <WordCountModal {...props} />;
      case "versionHistory":
        return <VersionHistoryModal {...props} />;
      case "shortcuts":
        return <ShortcutsModal {...props} />;
      case "about":
        return <AboutModal {...props} />;
    }
  };

  // The key resets form state when the dialog, tab or edited formula changes.
  return (
    <Dialog
      key={`${activeModal}:${activeTabId}:${initialMath?.pos ?? initialMath?.htmlMathId ?? ""}`}
      title={TITLES[activeModal]}
      wide={WIDE.has(activeModal)}
      onClose={onClose}
    >
      {renderBody()}
    </Dialog>
  );
}
