import type { Editor } from "@tiptap/core";
// Type-only imports: they load the command type augmentations used below.
import type {} from "@tiptap/starter-kit";
import type {} from "@tiptap/extension-color";
import type {} from "@tiptap/extension-highlight";
import type {} from "@tiptap/extension-subscript";
import type {} from "@tiptap/extension-superscript";
import type {} from "@tiptap/extension-table";
import type {} from "@tiptap/extension-task-list";
import type {} from "@tiptap/extension-underline";
import type {} from "../extensions/CustomNodes";
import type {} from "../extensions/FontStyle";
import type {} from "../extensions/ParagraphStyle";
import { CellSelection } from "@tiptap/pm/tables";
import {
  AlignCenter,
  AlignJustify,
  AlignLeft,
  AlignRight,
  AlignVerticalJustifyCenter,
  AlignVerticalJustifyEnd,
  AlignVerticalJustifyStart,
  Baseline,
  Bold,
  Calculator,
  Calendar,
  ChartColumn,
  ChevronDown,
  ChevronUp,
  Crop,
  Eye,
  FileSearch,
  Hash,
  Highlighter,
  History,
  Image as ImageIcon,
  IndentDecrease,
  IndentIncrease,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  ListTodo,
  MessageSquare,
  MessageSquarePlus,
  Minus,
  Omega,
  Paintbrush,
  PenLine,
  Pencil,
  Plus,
  Redo2,
  RemoveFormatting,
  Search,
  Sigma,
  SpellCheck,
  Square,
  Stamp,
  StretchHorizontal,
  Strikethrough,
  Subscript,
  Superscript,
  Table as TableIcon,
  TableCellsMerge,
  TableCellsSplit,
  Tag,
  Underline,
  Undo2,
} from "lucide-react";
import {
  useEffect,
  useReducer,
  useRef,
  useState,
  type ChangeEvent,
  type ReactNode,
} from "react";
import {
  applyTableBorderPreset,
  computeSelectedCellsStats,
  type TableBorderPreset,
} from "../extensions/EnhancedTable";
import { useEditorStore, type RibbonTab } from "../store/useEditorStore";
import {
  DEFAULT_TEXT_STYLE,
  PAPER_SIZES_MM,
  type EditorMode,
  type PageSetup,
  type PaperSizeKey,
  type ParagraphStyle,
  type TextStyle,
} from "../types/document";
import type { HtmlEditorController, HtmlSelectionState } from "../types/htmlEditor";
import type { MenuModalName } from "./MenuBar";

/** MenuBar's modals plus the two that only the ribbon opens. */
export type RibbonModalName = MenuModalName | "table" | "symbol";

export interface RibbonToolbarProps {
  editor: Editor | null;
  onOpenModal: (name: RibbonModalName) => void;
  onRunCleanup: () => void;
  /** Adds the `comment` mark to the selection and creates the comment. */
  onAddComment: () => void;
  onInsertImage: () => void;
  onEditLink?: () => void;
  /** Set while the HTML visual canvas is the active editor. */
  htmlController?: HtmlEditorController | null;
}

/* -------------------------------- Constants ------------------------------- */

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
const SIZE_PRESETS = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 72];
const LINE_HEIGHTS = [100, 115, 130, 150, 160, 180, 200, 250, 300];
const INDENT_STEP_PT = 10;

const TEXT_COLORS = [
  "#1f2937", "#000000", "#64748b", "#dc2626", "#ea580c",
  "#ca8a04", "#16a34a", "#2563eb", "#1e3a8a", "#7c3aed",
];
const HIGHLIGHT_COLORS = [
  "#fef08a", "#bbf7d0", "#bae6fd", "#fbcfe8", "#fed7aa",
  "#ddd6fe", "#fecaca", "#e2e8f0", "#a7f3d0", "#fde047",
];
const CELL_COLORS = [
  "#ffffff", "#f1f5f9", "#e2e8f0", "#dbeafe", "#e0f2fe",
  "#dcfce7", "#fef9c3", "#ffedd5", "#fee2e2", "#ede9fe",
];

const QUICK_STYLES = [
  { key: "p", label: "본문", className: "" },
  { key: "h1", label: "제목 1", className: "text-base font-bold" },
  { key: "h2", label: "제목 2", className: "text-sm font-bold" },
  { key: "h3", label: "제목 3", className: "font-semibold" },
  { key: "quote", label: "인용", className: "italic" },
  { key: "code", label: "코드", className: "font-mono" },
] as const;
type QuickStyleKey = (typeof QUICK_STYLES)[number]["key"];

const ALIGN_BUTTONS = [
  { align: "left", label: "왼쪽 정렬", Icon: AlignLeft },
  { align: "center", label: "가운데 정렬", Icon: AlignCenter },
  { align: "right", label: "오른쪽 정렬", Icon: AlignRight },
  { align: "justify", label: "양쪽 정렬", Icon: AlignJustify },
  { align: "distribute", label: "배분 정렬", Icon: StretchHorizontal },
] as const satisfies ReadonlyArray<{ align: ParagraphStyle["align"]; label: string; Icon: typeof AlignLeft }>;

const RIBBON_TABS: ReadonlyArray<{ key: RibbonTab; label: string }> = [
  { key: "home", label: "홈" },
  { key: "insert", label: "삽입" },
  { key: "layout", label: "쪽 / 레이아웃" },
  { key: "table", label: "표 도구" },
  { key: "review", label: "검토 / 도구" },
];

const MARGIN_PRESETS = [
  { label: "한컴 공문서", hint: "20/15/20/20", top: 20, bottom: 15, left: 20, right: 20 },
  { label: "MS Word", hint: "25.4", top: 25.4, bottom: 25.4, left: 25.4, right: 25.4 },
  { label: "좁게", hint: "12.7", top: 12.7, bottom: 12.7, left: 12.7, right: 12.7 },
];

const BORDER_PRESETS: ReadonlyArray<{ preset: TableBorderPreset; label: string }> = [
  { preset: "all", label: "전체" },
  { preset: "gov", label: "공문서 표준" },
  { preset: "horizontal", label: "가로선" },
  { preset: "outer", label: "외곽선" },
  { preset: "none", label: "없음" },
];

const PAINTER_MARKS = [
  "bold",
  "italic",
  "underline",
  "strike",
  "superscript",
  "subscript",
  "textStyle",
  "highlight",
];
const CLEARABLE_MARKS = [...PAINTER_MARKS, "code"];

const STYLE_BLOCK_TAGS: Record<QuickStyleKey, HtmlSelectionState["blockTag"]> = {
  p: "p",
  h1: "h1",
  h2: "h2",
  h3: "h3",
  quote: "blockquote",
  code: "pre",
};

/* ------------------------------ Format painter ---------------------------- */

/** `""` / `0` mean "not set", so painting does not force default values. */
function readTextStyle(editor: Editor): TextStyle {
  const attrs = editor.getAttributes("textStyle");
  return {
    fontFamily: attrs.fontFamily ?? "",
    fontSizePt: attrs.fontSizePt ?? 0,
    bold: editor.isActive("bold"),
    italic: editor.isActive("italic"),
    underline: editor.isActive("underline"),
    strikethrough: editor.isActive("strike"),
    superscript: editor.isActive("superscript"),
    subscript: editor.isActive("subscript"),
    color: attrs.color ?? null,
    highlight: editor.getAttributes("highlight").color ?? null,
    letterSpacingPct: attrs.letterSpacingPct ?? 0,
    charScalePct: attrs.charScalePct ?? 100,
  };
}

/** Replaces the character formatting; links, comments and tracked changes stay. */
function paintTextStyle(editor: Editor, style: TextStyle): void {
  const chain = editor.chain().focus();
  PAINTER_MARKS.forEach((mark) => chain.unsetMark(mark));
  if (style.bold) chain.setMark("bold");
  if (style.italic) chain.setMark("italic");
  if (style.underline) chain.setMark("underline");
  if (style.strikethrough) chain.setMark("strike");
  if (style.superscript) chain.setMark("superscript");
  if (style.subscript) chain.setMark("subscript");
  const textAttrs = {
    fontFamily: style.fontFamily || null,
    fontSizePt: style.fontSizePt || null,
    color: style.color ?? null,
    letterSpacingPct: style.letterSpacingPct || null,
    charScalePct: style.charScalePct === 100 ? null : style.charScalePct,
  };
  if (Object.values(textAttrs).some((value) => value !== null)) chain.setMark("textStyle", textAttrs);
  if (style.highlight) chain.setMark("highlight", { color: style.highlight });
  chain.run();
}

/* ------------------------------ UI primitives ----------------------------- */

const HOVER =
  "enabled:hover:bg-slate-100/90 dark:enabled:hover:bg-slate-800 [.theme-sepia_&]:enabled:hover:bg-[#e9dfc6]";
const ACTIVE =
  "bg-blue-50 text-blue-700 ring-1 ring-inset ring-blue-200/80 dark:bg-blue-950/60 dark:text-blue-200 dark:ring-blue-800/80 [.theme-sepia_&]:bg-[#e3d3a8] [.theme-sepia_&]:text-[#5b3a12]";
const FIELD =
  "h-7 rounded-md border border-slate-200/90 bg-slate-50/70 px-1.5 text-xs outline-none transition-colors hover:border-slate-300 focus:border-blue-500 focus:bg-white disabled:opacity-40 dark:border-slate-700 dark:bg-slate-800 dark:focus:bg-slate-900 [.theme-sepia_&]:border-[#d9ccab] [.theme-sepia_&]:bg-[#fbf6e9]";
const SURFACE =
  "border-slate-200/80 bg-white text-slate-700 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 [.theme-sepia_&]:border-[#d9ccab] [.theme-sepia_&]:bg-[#f4ecd8] [.theme-sepia_&]:text-[#43342a]";

interface BtnProps {
  label: string;
  onClick: () => void;
  icon?: ReactNode;
  children?: ReactNode;
  active?: boolean;
  disabled?: boolean;
  shortcut?: string;
  className?: string;
}

function Btn({ label, onClick, icon, children, active, disabled, shortcut, className = "" }: BtnProps) {
  return (
    <button
      type="button"
      title={shortcut ? `${label} (${shortcut})` : label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      // Keeps the editor selection while using the toolbar.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={`inline-flex h-7 min-w-7 items-center justify-center gap-1 whitespace-nowrap rounded px-1.5 text-xs disabled:cursor-default disabled:opacity-40 ${
        active ? ACTIVE : HOVER
      } ${className}`}
    >
      {icon}
      {children}
    </button>
  );
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div
      role="group"
      aria-label={label}
      className="flex flex-col items-center justify-between gap-0.5 border-r border-slate-200/70 px-2.5 last:border-r-0 dark:border-slate-800 [.theme-sepia_&]:border-[#d9ccab]"
    >
      <div className="flex flex-1 flex-wrap items-center gap-0.5">{children}</div>
      <span className="text-[10px] font-medium text-slate-400/90 dark:text-slate-500">{label}</span>
    </div>
  );
}

const Divider = () => (
  <span aria-hidden className="mx-1 h-5 w-px bg-slate-200 dark:bg-slate-700 [.theme-sepia_&]:bg-[#d9ccab]" />
);

interface DropdownProps {
  label: string;
  trigger: ReactNode;
  disabled?: boolean;
  children: (close: () => void) => ReactNode;
}

function Dropdown({ label, trigger, disabled, children }: DropdownProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="relative">
      <Btn label={label} disabled={disabled} active={open} onClick={() => setOpen(!open)}>
        {trigger}
        <ChevronDown size={11} />
      </Btn>
      {open && !disabled && (
        <div className={`absolute left-0 top-full z-40 mt-1 w-max rounded-lg border p-2 shadow-xl ${SURFACE}`}>
          {children(() => setOpen(false))}
        </div>
      )}
    </div>
  );
}

interface ColorMenuProps {
  label: string;
  icon: ReactNode;
  colors: string[];
  value: string | null;
  disabled: boolean;
  clearLabel: string;
  /** `focus` is false while the native picker is open. */
  onPick: (color: string | null, focus: boolean) => void;
}

function ColorMenu({ label, icon, colors, value, disabled, clearLabel, onPick }: ColorMenuProps) {
  return (
    <Dropdown
      label={label}
      disabled={disabled}
      trigger={
        <span className="flex flex-col items-center">
          {icon}
          <span
            className="h-[3px] w-4 rounded-sm border border-slate-300/50"
            style={{ backgroundColor: value ?? "transparent" }}
          />
        </span>
      }
    >
      {(close) => (
        <div className="flex w-36 flex-col gap-2">
          <div className="grid grid-cols-5 gap-1">
            {colors.map((color) => (
              <button
                key={color}
                type="button"
                title={color}
                aria-label={`${label} ${color}`}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  onPick(color, true);
                  close();
                }}
                className="h-6 w-6 rounded border border-slate-300 hover:scale-110 dark:border-slate-600"
                style={{ backgroundColor: color }}
              />
            ))}
          </div>
          <label className="flex items-center justify-between text-xs">
            사용자 지정
            <input
              type="color"
              value={value && /^#[0-9a-f]{6}$/i.test(value) ? value : "#000000"}
              onChange={(event) => onPick(event.target.value, false)}
              className="h-6 w-10 cursor-pointer bg-transparent"
            />
          </label>
          <Btn
            label={clearLabel}
            onClick={() => {
              onPick(null, true);
              close();
            }}
          >
            {clearLabel}
          </Btn>
        </div>
      )}
    </Dropdown>
  );
}

interface StepperProps {
  label: string;
  value: number;
  unit?: string;
  disabled: boolean;
  listId?: string;
  decreaseShortcut?: string;
  increaseShortcut?: string;
  onStep: (delta: 1 | -1) => void;
  onCommit: (value: number, focus: boolean) => void;
}

/** `- value +` control with a typeable value, committed on Enter or blur. */
function Stepper(props: StepperProps) {
  const { label, value, unit, disabled, listId, onStep, onCommit } = props;
  const [draft, setDraft] = useState<string | null>(null);

  const commit = (focus: boolean) => {
    if (draft === null) return;
    const next = Number.parseFloat(draft);
    setDraft(null);
    if (Number.isFinite(next) && next !== value) onCommit(next, focus);
  };

  return (
    <div className="flex items-center" title={label}>
      <Btn label={`${label} 줄이기`} shortcut={props.decreaseShortcut} disabled={disabled} onClick={() => onStep(-1)}>
        <Minus size={12} />
      </Btn>
      <input
        aria-label={label}
        list={listId}
        inputMode="decimal"
        disabled={disabled}
        value={draft ?? String(value)}
        onFocus={(event) => event.target.select()}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={() => commit(false)}
        onKeyDown={(event) => {
          if (event.key === "Enter") commit(true);
          if (event.key === "Escape") setDraft(null);
        }}
        className={`${FIELD} w-[3.4rem] px-1 text-center tabular-nums`}
      />
      {unit && <span className="ml-0.5 text-[10px] text-slate-400">{unit}</span>}
      <Btn label={`${label} 늘리기`} shortcut={props.increaseShortcut} disabled={disabled} onClick={() => onStep(1)}>
        <Plus size={12} />
      </Btn>
    </div>
  );
}

/* --------------------------------- Ribbon --------------------------------- */

export default function RibbonToolbar({
  editor,
  onOpenModal,
  onRunCleanup,
  onAddComment,
  onInsertImage,
  onEditLink,
  htmlController = null,
}: RibbonToolbarProps) {
  const store = useEditorStore();
  const { editorMode, ribbonCollapsed, activeRibbonTab, viewLayout, rightSidebarTab, formatPainter } = store;
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const fileRef = useRef<HTMLInputElement>(null);

  const htmlMode = Boolean(htmlController);
  const htmlSel = htmlController ? htmlController.getSelectionState() : null;
  const locked = editorMode === "view" || (!htmlMode && !editor);
  const inTable = htmlMode ? Boolean(htmlSel?.inTable) : !locked && !!editor && editor.isActive("table");
  const tableLocked = locked || !inTable;

  useEffect(() => (htmlController ? htmlController.subscribe(rerender) : undefined), [htmlController]);

  useEffect(() => {
    if (!editor) return;
    editor.on("transaction", rerender);
    return () => {
      editor.off("transaction", rerender);
    };
  }, [editor]);

  const chain = () => editor!.chain().focus();

  const toggleFormatPainter = () => {
    if (locked) return;
    if (htmlController && htmlSel) {
      // The canvas lives outside this DOM, so a second click applies to its selection.
      if (formatPainter) {
        if (htmlSel.hasSelection) htmlController.applyTextStyle(formatPainter);
        store.setFormatPainter(null);
        return;
      }
      store.setFormatPainter({
        fontFamily: htmlSel.fontFamily,
        fontSizePt: htmlSel.fontSizePt,
        bold: htmlSel.bold,
        italic: htmlSel.italic,
        underline: htmlSel.underline,
        strikethrough: htmlSel.strikethrough,
        superscript: htmlSel.superscript,
        subscript: htmlSel.subscript,
        color: htmlSel.color,
        highlight: htmlSel.highlight,
        letterSpacingPct: htmlSel.letterSpacingPct,
        charScalePct: htmlSel.charScalePct,
      });
      store.showToast("서식을 복사했습니다. 영역을 선택한 뒤 서식 복사를 다시 누르면 적용됩니다.", "info");
      return;
    }
    if (!editor) return;
    if (formatPainter) {
      store.setFormatPainter(null);
      return;
    }
    store.setFormatPainter(readTextStyle(editor));
    store.showToast("서식을 복사했습니다. 적용할 영역을 선택하세요. (Esc 취소)", "info");
  };

  // Latest values for the DOM listeners, which are bound once per editor.
  const live = useRef({ locked, formatPainter, toggleFormatPainter });
  live.current = { locked, formatPainter, toggleFormatPainter };

  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;
    let selecting = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const onKeyDown = (event: KeyboardEvent) => {
      if (live.current.locked || event.ctrlKey || event.metaKey) return;
      const run = (action: () => void) => {
        event.preventDefault();
        event.stopPropagation();
        action();
      };
      // `code` is independent of the keyboard layout and Korean IME.
      if (event.altKey && !event.shiftKey && event.code === "KeyC") {
        run(() => live.current.toggleFormatPainter());
      } else if (event.altKey && event.shiftKey) {
        if (event.code === "KeyN") run(() => editor.chain().adjustLetterSpacingPct(-1).run());
        if (event.code === "KeyW") run(() => editor.chain().adjustLetterSpacingPct(1).run());
        if (event.code === "KeyJ") run(() => editor.chain().adjustCharScalePct(-1).run());
        if (event.code === "KeyK") run(() => editor.chain().adjustCharScalePct(1).run());
      } else if (!event.altKey && !event.shiftKey && editor.state.selection instanceof CellSelection) {
        if (event.code === "KeyM") run(() => editor.commands.mergeCells());
        if (event.code === "KeyS") run(() => editor.commands.splitCell());
      } else if (event.key === "Escape" && live.current.formatPainter) {
        run(() => live.current.toggleFormatPainter());
      }
    };
    const onPointerDown = () => {
      selecting = true;
    };
    const onPointerUp = () => {
      if (!selecting) return;
      selecting = false;
      // Lets ProseMirror sync the DOM selection first.
      timer = setTimeout(() => {
        const { formatPainter: style, locked: readOnly } = live.current;
        if (!style || readOnly || editor.isDestroyed || editor.state.selection.empty) return;
        paintTextStyle(editor, style);
        store.setFormatPainter(null);
      }, 0);
    };

    // Capture phase: runs before ProseMirror's own key handling.
    dom.addEventListener("keydown", onKeyDown, true);
    dom.addEventListener("pointerdown", onPointerDown);
    window.addEventListener("pointerup", onPointerUp);
    return () => {
      clearTimeout(timer);
      dom.removeEventListener("keydown", onKeyDown, true);
      dom.removeEventListener("pointerdown", onPointerDown);
      window.removeEventListener("pointerup", onPointerUp);
    };
    // Store actions are stable references.
  }, [editor, store.setFormatPainter]);

  /* ----------------------------- Current values ---------------------------- */

  const textAttrs: Record<string, any> = (!htmlMode && editor?.getAttributes("textStyle")) || {};
  const fontFamily: string = htmlSel?.fontFamily ?? textAttrs.fontFamily ?? DEFAULT_TEXT_STYLE.fontFamily;
  const fontSize: number = htmlSel?.fontSizePt ?? textAttrs.fontSizePt ?? DEFAULT_TEXT_STYLE.fontSizePt;
  const letterSpacing: number = htmlSel?.letterSpacingPct ?? textAttrs.letterSpacingPct ?? 0;
  const charScale: number = htmlSel?.charScalePct ?? textAttrs.charScalePct ?? 100;
  const textColor: string | null = htmlSel ? htmlSel.color : (textAttrs.color ?? null);
  const highlight: string | null = htmlSel
    ? htmlSel.highlight
    : (editor?.getAttributes("highlight").color ?? null);

  const blockAttrs: Record<string, any> =
    (!htmlMode && editor?.getAttributes(editor.isActive("heading") ? "heading" : "paragraph")) || {};
  const lineHeight: number = htmlSel?.lineHeight ?? blockAttrs.lineHeight ?? 160;

  const isActive = (name: string, attrs?: Record<string, unknown>) =>
    !htmlMode && !!editor?.isActive(name, attrs);

  const htmlStyle = htmlSel
    ? QUICK_STYLES.find((style) => STYLE_BLOCK_TAGS[style.key] === htmlSel.blockTag)?.key
    : undefined;

  const currentStyle: QuickStyleKey = htmlStyle
    ? htmlStyle
    : isActive("codeBlock")
    ? "code"
    : isActive("blockquote")
      ? "quote"
      : isActive("heading", { level: 1 })
        ? "h1"
        : isActive("heading", { level: 2 })
          ? "h2"
          : isActive("heading", { level: 3 })
            ? "h3"
            : "p";

  /* -------------------------------- Actions -------------------------------- */

  const applyStyle = (key: QuickStyleKey) => {
    if (htmlController) {
      htmlController.setBlockTag(STYLE_BLOCK_TAGS[key]);
      return;
    }
    if (key === currentStyle && key !== "p") return;
    const next = chain();
    if (currentStyle === "quote") next.unsetBlockquote();
    if (key === "quote") next.setParagraph().setBlockquote();
    else if (key === "code") next.setCodeBlock();
    else if (key === "p") next.setParagraph();
    else next.setHeading({ level: key === "h1" ? 1 : key === "h2" ? 2 : 3 });
    next.run();
  };

  const indent = (direction: 1 | -1) => {
    if (htmlController) {
      htmlController.exec(direction > 0 ? "indent" : "outdent");
      return;
    }
    const listItem = isActive("taskItem") ? "taskItem" : isActive("listItem") ? "listItem" : null;
    if (listItem) {
      if (direction > 0) chain().sinkListItem(listItem).run();
      else chain().liftListItem(listItem).run();
      return;
    }
    const left: number = blockAttrs.indentLeftPt ?? 0;
    chain()
      .setParagraphIndent(left + direction * INDENT_STEP_PT, blockAttrs.indentFirstLinePt ?? 0)
      .run();
  };

  const clearFormatting = () => {
    if (htmlController) {
      htmlController.clearFormatting();
      return;
    }
    const next = chain();
    CLEARABLE_MARKS.forEach((mark) => next.unsetMark(mark));
    next.run();
  };

  const setSize = (pt: number, focus: boolean) => {
    if (htmlController) {
      htmlController.setFontSizePt(pt);
      return;
    }
    const next = editor!.chain();
    if (focus) next.focus();
    next.setFontSizePt(pt).run();
  };

  const setFont = (font: string) => {
    if (htmlController) htmlController.setFontFamily(font);
    else chain().setFontFamily(font).run();
  };

  /** Runs `command` on the HTML canvas, or `tiptap` in the standard editor. */
  const execOr = (command: string, tiptap: () => void) => {
    if (htmlController) htmlController.exec(command);
    else tiptap();
  };

  const pickTextColor = (color: string | null, focus: boolean) => {
    if (htmlController) {
      htmlController.setTextColor(color);
      return;
    }
    const next = editor!.chain();
    if (focus) next.focus();
    if (color) next.setColor(color).run();
    else next.unsetColor().run();
  };

  const pickHighlight = (color: string | null, focus: boolean) => {
    if (htmlController) {
      htmlController.setHighlightColor(color);
      return;
    }
    const next = editor!.chain();
    if (focus) next.focus();
    if (color) next.setHighlight({ color }).run();
    else next.unsetHighlight().run();
  };

  const uploadImage = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || (!htmlController && !editor)) return;
    if (!file.type.startsWith("image/")) {
      store.showToast("이미지 파일만 삽입할 수 있습니다.", "error");
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== "string") return;
      if (htmlController) {
        htmlController.insertImage(reader.result, file.name);
        return;
      }
      if (!editor || editor.isDestroyed) return;
      editor
        .chain()
        .focus()
        .insertContent({ type: "resizableImage", attrs: { src: reader.result, alt: file.name } })
        .run();
    };
    reader.onerror = () => store.showToast("이미지를 읽을 수 없습니다.", "error");
    reader.readAsDataURL(file);
  };

  const insertCallout = () => {
    if (htmlController) htmlController.insertCallout();
    else chain().insertContent({ type: "calloutBox", content: [{ type: "paragraph" }] }).run();
  };

  const insertChip = (chipType: "date" | "status", text: string) => {
    if (htmlController) htmlController.insertSmartChip(chipType, text);
    else chain().insertContent({ type: "smartChip", attrs: { chipType, text } }).run();
  };

  /** Runs `html` on the HTML canvas, or `tiptap` in the standard editor. */
  const tableAction = (html: (controller: HtmlEditorController) => void, tiptap: () => void) => {
    if (htmlController) html(htmlController);
    else tiptap();
  };

  const setVerticalAlign = (align: "top" | "middle" | "bottom") =>
    tableAction(
      (c) => c.setCellVerticalAlign(align),
      () => chain().setCellAttribute("verticalAlign", align).run(),
    );

  const showStats = (kind: "sum" | "avg" | "all") => {
    const stats = htmlController
      ? htmlController.getTableCellStats()
      : editor && computeSelectedCellsStats(editor);
    if (!stats) {
      store.showToast("계산할 숫자 셀이 없습니다.", "error");
      return;
    }
    const fmt = (n: number) => n.toLocaleString("ko-KR", { maximumFractionDigits: 4 });
    const message = {
      sum: `합계(SUM): ${fmt(stats.sum)} · ${stats.count}개 셀`,
      avg: `평균(AVG): ${fmt(stats.avg)} · ${stats.count}개 셀`,
      all: `개수 ${stats.count} · 합계 ${fmt(stats.sum)} · 평균 ${fmt(stats.avg)} · 최소 ${fmt(stats.min)} · 최대 ${fmt(stats.max)}`,
    }[kind];
    store.showToast(message, "info");
  };

  const openLink = () => (onEditLink ? onEditLink() : onOpenModal("link"));

  const addComment = () => {
    onAddComment();
    store.setRightSidebarTab("comments");
  };

  const commentDisabled = locked || (htmlSel ? !htmlSel.hasSelection : editor?.state.selection.empty);

  /* ---------------------------- Shared controls ---------------------------- */

  const historyButtons = (
    <>
      <Btn
        label="실행 취소"
        shortcut="Ctrl+Z"
        icon={<Undo2 size={15} />}
        disabled={locked || (htmlController ? !htmlController.canUndo() : !editor?.can().undo())}
        onClick={() => (htmlController ? htmlController.undo() : chain().undo().run())}
      />
      <Btn
        label="다시 실행"
        shortcut="Ctrl+Y"
        icon={<Redo2 size={15} />}
        disabled={locked || (htmlController ? !htmlController.canRedo() : !editor?.can().redo())}
        onClick={() => (htmlController ? htmlController.redo() : chain().redo().run())}
      />
    </>
  );

  const fontControls = (
    <>
      <select
        aria-label="글꼴"
        disabled={locked}
        value={fontFamily}
        onChange={(event) => setFont(event.target.value)}
        className={`${FIELD} w-32`}
      >
        {!FONTS.includes(fontFamily) && <option value={fontFamily}>{fontFamily}</option>}
        {FONTS.map((font) => (
          <option key={font} value={font} style={{ fontFamily: font }}>
            {font}
          </option>
        ))}
      </select>
      <Stepper
        label="글자 크기"
        unit="pt"
        value={fontSize}
        listId="ddoocs-font-sizes"
        disabled={locked}
        onStep={(delta) => setSize(fontSize + delta, true)}
        onCommit={setSize}
      />
      <select
        aria-label="글자 크기 프리셋"
        disabled={locked}
        value=""
        onChange={(event) => setSize(Number(event.target.value), true)}
        className={`${FIELD} w-6`}
      >
        <option value="" disabled />
        {SIZE_PRESETS.map((size) => (
          <option key={size} value={size}>
            {size}pt
          </option>
        ))}
      </select>
    </>
  );

  const basicMarks = (
    <>
      <Btn label="진하게" shortcut="Ctrl+B" icon={<Bold size={15} />} disabled={locked} active={htmlSel?.bold ?? isActive("bold")} onClick={() => execOr("bold", () => chain().toggleBold().run())} />
      <Btn label="기울임" shortcut="Ctrl+I" icon={<Italic size={15} />} disabled={locked} active={htmlSel?.italic ?? isActive("italic")} onClick={() => execOr("italic", () => chain().toggleItalic().run())} />
      <Btn label="밑줄" shortcut="Ctrl+U" icon={<Underline size={15} />} disabled={locked} active={htmlSel?.underline ?? isActive("underline")} onClick={() => execOr("underline", () => chain().toggleUnderline().run())} />
      <Btn label="취소선" icon={<Strikethrough size={15} />} disabled={locked} active={htmlSel?.strikethrough ?? isActive("strike")} onClick={() => execOr("strikeThrough", () => chain().toggleStrike().run())} />
    </>
  );

  const colorControls = (
    <>
      <ColorMenu
        label="글자색"
        icon={<Baseline size={14} />}
        colors={TEXT_COLORS}
        value={textColor}
        disabled={locked}
        clearLabel="기본 색"
        onPick={pickTextColor}
      />
      <ColorMenu
        label="형광펜"
        icon={<Highlighter size={14} />}
        colors={HIGHLIGHT_COLORS}
        value={highlight}
        disabled={locked}
        clearLabel="형광펜 지우기"
        onPick={pickHighlight}
      />
    </>
  );

  const alignButtons = ALIGN_BUTTONS.map(({ align, label, Icon }) => (
    <Btn
      key={align}
      label={label}
      icon={<Icon size={15} />}
      disabled={locked}
      active={htmlSel ? htmlSel.align === align : !!editor?.isActive({ align })}
      onClick={() => {
        if (htmlController) htmlController.setAlign(align);
        else chain().setParagraphAlign(align).run();
      }}
    />
  ));

  const lineHeightSelect = (
    <select
      aria-label="줄 간격"
      title="줄 간격"
      disabled={locked}
      value={lineHeight}
      onChange={(event) => {
        const pct = Number(event.target.value);
        if (htmlController) htmlController.setLineHeight(pct);
        else chain().setLineHeightPct(pct).run();
      }}
      className={`${FIELD} w-[4.5rem]`}
    >
      {!LINE_HEIGHTS.includes(lineHeight) && <option value={lineHeight}>{lineHeight}%</option>}
      {LINE_HEIGHTS.map((pct) => (
        <option key={pct} value={pct}>
          {pct}%
        </option>
      ))}
    </select>
  );

  const listButtons = (
    <>
      <Btn label="글머리표 목록" icon={<List size={15} />} disabled={locked} active={htmlSel?.unorderedList ?? isActive("bulletList")} onClick={() => execOr("insertUnorderedList", () => chain().toggleBulletList().run())} />
      <Btn label="번호 목록" icon={<ListOrdered size={15} />} disabled={locked} active={htmlSel?.orderedList ?? isActive("orderedList")} onClick={() => execOr("insertOrderedList", () => chain().toggleOrderedList().run())} />
      <Btn label="할 일 체크리스트" icon={<ListTodo size={15} />} disabled={locked} active={htmlSel?.taskList ?? isActive("taskList")} onClick={() => (htmlController ? htmlController.toggleTaskList() : chain().toggleTaskList().run())} />
    </>
  );

  const collapseButton = (
    <Btn
      label={ribbonCollapsed ? "리본 펼치기" : "리본 접기"}
      icon={ribbonCollapsed ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
      onClick={() => store.setRibbonCollapsed(!ribbonCollapsed)}
      className="ml-auto"
    />
  );

  const sizeList = (
    <datalist id="ddoocs-font-sizes">
      {SIZE_PRESETS.map((size) => (
        <option key={size} value={size} />
      ))}
    </datalist>
  );

  /* ------------------------------ Slim toolbar ----------------------------- */

  if (ribbonCollapsed) {
    return (
      <div
        role="toolbar"
        aria-label="서식 도구 모음"
        className={`relative z-20 flex shrink-0 flex-wrap items-center gap-0.5 border-b px-2 py-1 print:hidden ${SURFACE}`}
      >
        {historyButtons}
        <Divider />
        <select
          aria-label="스타일"
          disabled={locked}
          value={currentStyle}
          onChange={(event) => applyStyle(event.target.value as QuickStyleKey)}
          className={`${FIELD} w-20`}
        >
          {QUICK_STYLES.map((style) => (
            <option key={style.key} value={style.key}>
              {style.label}
            </option>
          ))}
        </select>
        {fontControls}
        {sizeList}
        <Divider />
        {basicMarks}
        {colorControls}
        <Divider />
        {alignButtons}
        {lineHeightSelect}
        {listButtons}
        <Divider />
        <Btn label="표 삽입" icon={<TableIcon size={15} />} disabled={locked} onClick={() => onOpenModal("table")} />
        <Btn label="링크" shortcut="Ctrl+K" icon={<LinkIcon size={15} />} disabled={locked} active={isActive("link")} onClick={openLink} />
        <Btn label="이미지" icon={<ImageIcon size={15} />} disabled={locked} onClick={onInsertImage} />
        <Btn label="댓글 달기" icon={<MessageSquarePlus size={15} />} disabled={commentDisabled} onClick={addComment} />
        <Btn label="찾기" shortcut="Ctrl+F" icon={<Search size={15} />} active={rightSidebarTab === "find"} onClick={() => store.setRightSidebarTab("find")} />
        {collapseButton}
      </div>
    );
  }

  /* ------------------------------- Ribbon tabs ----------------------------- */

  const homePanel = () => (
    <>
      <Group label="기록">
        {historyButtons}
        <Btn
          label="서식 복사"
          shortcut="Alt+C"
          icon={<Paintbrush size={15} />}
          disabled={locked}
          active={!!formatPainter}
          onClick={toggleFormatPainter}
        />
      </Group>
      <Group label="빠른 스타일">
        <div className="grid grid-cols-3 gap-0.5">
          {QUICK_STYLES.map((style) => (
            <Btn
              key={style.key}
              label={style.label}
              disabled={locked}
              active={currentStyle === style.key}
              onClick={() => applyStyle(style.key)}
              className="min-w-14"
            >
              <span className={style.className}>{style.label}</span>
            </Btn>
          ))}
        </div>
      </Group>
      <Group label="글자">
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-0.5">{fontControls}</div>
          {sizeList}
          <div className="flex items-center gap-0.5">
            {basicMarks}
            <Btn label="위 첨자" icon={<Superscript size={15} />} disabled={locked} active={htmlSel?.superscript ?? isActive("superscript")} onClick={() => execOr("superscript", () => chain().unsetSubscript().toggleSuperscript().run())} />
            <Btn label="아래 첨자" icon={<Subscript size={15} />} disabled={locked} active={htmlSel?.subscript ?? isActive("subscript")} onClick={() => execOr("subscript", () => chain().unsetSuperscript().toggleSubscript().run())} />
            {colorControls}
            <Btn label="서식 지우기" icon={<RemoveFormatting size={15} />} disabled={locked} onClick={clearFormatting} />
          </div>
        </div>
      </Group>
      <Group label="자간 · 장평">
        <div className="flex flex-col gap-1 text-[11px]">
          <div className="flex items-center gap-1">
            자간
            <Stepper
              label="자간"
              unit="%"
              value={letterSpacing}
              disabled={locked}
              decreaseShortcut="Alt+Shift+N"
              increaseShortcut="Alt+Shift+W"
              onStep={(delta) => {
                if (htmlController) htmlController.setLetterSpacingPct(letterSpacing + delta);
                else chain().adjustLetterSpacingPct(delta).run();
              }}
              onCommit={(pct, focus) => {
                if (htmlController) {
                  htmlController.setLetterSpacingPct(pct);
                  return;
                }
                const next = editor!.chain();
                if (focus) next.focus();
                next.setLetterSpacingPct(pct).run();
              }}
            />
          </div>
          <div className="flex items-center gap-1">
            장평
            <Stepper
              label="장평"
              unit="%"
              value={charScale}
              disabled={locked}
              decreaseShortcut="Alt+Shift+J"
              increaseShortcut="Alt+Shift+K"
              onStep={(delta) => {
                if (htmlController) htmlController.setCharScalePct(charScale + delta);
                else chain().adjustCharScalePct(delta).run();
              }}
              onCommit={(pct, focus) => {
                if (htmlController) {
                  htmlController.setCharScalePct(pct);
                  return;
                }
                const next = editor!.chain();
                if (focus) next.focus();
                next.setCharScalePct(pct).run();
              }}
            />
          </div>
        </div>
      </Group>
      <Group label="문단">
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-0.5">
            {alignButtons}
            {lineHeightSelect}
          </div>
          <div className="flex items-center gap-0.5">
            {listButtons}
            <Btn label="내어쓰기" icon={<IndentDecrease size={15} />} disabled={locked} onClick={() => indent(-1)} />
            <Btn label="들여쓰기" icon={<IndentIncrease size={15} />} disabled={locked} onClick={() => indent(1)} />
          </div>
        </div>
      </Group>
    </>
  );

  const insertPanel = () => (
    <>
      <Group label="개체">
        <Btn label="표 삽입" icon={<TableIcon size={15} />} disabled={locked} onClick={() => onOpenModal("table")}>표</Btn>
        <Btn label="이미지 업로드" icon={<ImageIcon size={15} />} disabled={locked} onClick={() => fileRef.current?.click()}>그림</Btn>
        <Btn label="하이퍼링크" shortcut="Ctrl+K" icon={<LinkIcon size={15} />} disabled={locked} active={isActive("link")} onClick={openLink}>링크</Btn>
        <Btn label="LaTeX 수식" icon={<Sigma size={15} />} disabled={locked} onClick={() => onOpenModal("math")}>수식</Btn>
      </Group>
      <Group label="글상자 · 칩">
        <Btn label="콜아웃 글상자" icon={<Square size={15} />} disabled={locked} onClick={insertCallout}>글상자</Btn>
        <Btn label="날짜 스마트 칩" icon={<Calendar size={15} />} disabled={locked} onClick={() => insertChip("date", new Date().toLocaleDateString("ko-KR"))}>날짜</Btn>
        <Dropdown
          label="상태 스마트 칩"
          disabled={locked}
          trigger={
            <>
              <Tag size={15} />
              상태
            </>
          }
        >
          {(close) => (
            <div className="flex flex-col">
              {["진행중", "완료", "검토중"].map((status) => (
                <Btn
                  key={status}
                  label={status}
                  onClick={() => {
                    insertChip("status", status);
                    close();
                  }}
                >
                  {status}
                </Btn>
              ))}
            </div>
          )}
        </Dropdown>
      </Group>
      <Group label="기호 · 나누기">
        <Btn label="한글 문자표 / 특수기호" icon={<Omega size={15} />} disabled={locked} onClick={() => onOpenModal("symbol")}>문자표</Btn>
        <Btn label="가로 구분선" icon={<Minus size={15} />} disabled={locked} onClick={() => execOr("insertHorizontalRule", () => chain().setHorizontalRule().run())}>구분선</Btn>
        <Btn label="쪽 나누기" shortcut="Ctrl+Enter" disabled={locked} onClick={() => (htmlController ? htmlController.insertPageBreak() : chain().setPageBreak().run())}>쪽 나누기</Btn>
      </Group>
    </>
  );

  const layoutPanel = () => {
    const page = store.activeTab.doc.pageSetup;
    const update = (patch: Partial<PageSetup>) => store.updatePageSetup(patch);
    const viewOnly = editorMode === "view";

    const setPaper = (key: PaperSizeKey) => {
      const { widthMm, heightMm } = PAPER_SIZES_MM[key];
      const landscape = page.orientation === "landscape";
      update({
        paperSize: key,
        widthMm: landscape ? heightMm : widthMm,
        heightMm: landscape ? widthMm : heightMm,
      });
    };
    const setOrientation = (orientation: PageSetup["orientation"]) => {
      if (orientation === page.orientation) return;
      update({ orientation, widthMm: page.heightMm, heightMm: page.widthMm });
    };

    return (
      <>
        <Group label="용지">
          <select
            aria-label="용지 규격"
            disabled={viewOnly}
            value={page.paperSize}
            onChange={(event) => setPaper(event.target.value as PaperSizeKey)}
            className={`${FIELD} w-20`}
          >
            {!(page.paperSize in PAPER_SIZES_MM) && <option value={page.paperSize}>{page.paperSize}</option>}
            {Object.keys(PAPER_SIZES_MM).map((key) => (
              <option key={key} value={key}>
                {key}
              </option>
            ))}
          </select>
          <Btn label="세로 방향" disabled={viewOnly} active={page.orientation === "portrait"} onClick={() => setOrientation("portrait")}>세로</Btn>
          <Btn label="가로 방향" disabled={viewOnly} active={page.orientation === "landscape"} onClick={() => setOrientation("landscape")}>가로</Btn>
        </Group>
        <Group label="여백">
          {MARGIN_PRESETS.map((m) => (
            <Btn
              key={m.label}
              label={`${m.label}: ${m.hint}mm`}
              disabled={viewOnly}
              active={
                page.marginTopMm === m.top &&
                page.marginBottomMm === m.bottom &&
                page.marginLeftMm === m.left &&
                page.marginRightMm === m.right
              }
              onClick={() =>
                update({
                  marginTopMm: m.top,
                  marginBottomMm: m.bottom,
                  marginLeftMm: m.left,
                  marginRightMm: m.right,
                })
              }
            >
              {m.label}
            </Btn>
          ))}
          <Btn label="여백 상세 설정" disabled={viewOnly} onClick={() => onOpenModal("pageSetup")}>상세 설정</Btn>
        </Group>
        <Group label="다단">
          {[1, 2, 3].map((count) => (
            <Btn key={count} label={`${count}단`} disabled={viewOnly} active={page.columns === count} onClick={() => update({ columns: count })}>
              {count}단
            </Btn>
          ))}
        </Group>
        <Group label="머리말 · 꼬리말">
          <Dropdown
            label="머리말·꼬리말 편집"
            disabled={viewOnly}
            trigger={
              <>
                <PenLine size={15} />
                편집
              </>
            }
          >
            {() => (
              <div className="flex w-60 flex-col gap-2 text-xs">
                <label className="flex flex-col gap-1">
                  머리말
                  <input autoFocus value={page.headerText} onChange={(event) => update({ headerText: event.target.value })} className={FIELD} />
                </label>
                <label className="flex flex-col gap-1">
                  꼬리말
                  <input value={page.footerText} onChange={(event) => update({ footerText: event.target.value })} className={FIELD} />
                </label>
              </div>
            )}
          </Dropdown>
          <Btn label="자동 쪽 번호" icon={<Hash size={15} />} disabled={viewOnly} active={page.showPageNumbers} onClick={() => update({ showPageNumbers: !page.showPageNumbers })}>쪽 번호</Btn>
        </Group>
        <Group label="쪽 모양">
          <Btn label="여백 크롭 마크" icon={<Crop size={15} />} disabled={viewOnly} active={page.showCropMarks} onClick={() => update({ showCropMarks: !page.showCropMarks })}>여백 표시</Btn>
          <Dropdown
            label="워터마크"
            disabled={viewOnly}
            trigger={
              <>
                <Stamp size={15} />
                워터마크
              </>
            }
          >
            {(close) => (
              <div className="flex w-52 flex-col gap-2">
                <input
                  autoFocus
                  aria-label="워터마크 문구"
                  placeholder="워터마크 문구"
                  value={page.watermarkText}
                  onChange={(event) => update({ watermarkText: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.key === "Enter") close();
                  }}
                  className={FIELD}
                />
                <Btn label="워터마크 켜기/끄기" onClick={() => update({ watermarkText: page.watermarkText ? "" : "대외비" })}>
                  {page.watermarkText ? "끄기" : "켜기 (대외비)"}
                </Btn>
              </div>
            )}
          </Dropdown>
          <select
            aria-label="쪽 테두리"
            title="쪽 테두리"
            disabled={viewOnly}
            value={page.pageBorder}
            onChange={(event) => update({ pageBorder: event.target.value })}
            className={`${FIELD} w-28`}
          >
            <option value="none">테두리 없음</option>
            <option value="thin">얇은 테두리</option>
            <option value="double">이중 테두리</option>
          </select>
        </Group>
        <Group label="보기">
          <Btn label="쪽 윤곽 보기" active={viewLayout === "paged"} onClick={() => store.setViewLayout("paged")}>쪽 윤곽</Btn>
          <Btn label="연속 웹 보기" active={viewLayout === "pageless"} onClick={() => store.setViewLayout("pageless")}>웹 보기</Btn>
        </Group>
      </>
    );
  };

  // Statistics only read the table, so they stay available in view mode.
  const statsDisabled = htmlMode ? !inTable : !editor?.isActive("table");

  const tablePanel = () => (
    <>
      <Group label="행 · 열">
        <Btn label="표 삽입" icon={<TableIcon size={15} />} disabled={locked} onClick={() => onOpenModal("table")} />
        <Btn label="위에 행 추가" disabled={tableLocked} onClick={() => tableAction((c) => c.addRowBefore(), () => chain().addRowBefore().run())}>행 위</Btn>
        <Btn label="아래에 행 추가" disabled={tableLocked} onClick={() => tableAction((c) => c.addRowAfter(), () => chain().addRowAfter().run())}>행 아래</Btn>
        <Btn label="왼쪽에 열 추가" disabled={tableLocked} onClick={() => tableAction((c) => c.addColumnBefore(), () => chain().addColumnBefore().run())}>열 좌</Btn>
        <Btn label="오른쪽에 열 추가" disabled={tableLocked} onClick={() => tableAction((c) => c.addColumnAfter(), () => chain().addColumnAfter().run())}>열 우</Btn>
      </Group>
      <Group label="삭제">
        <Btn label="행 삭제" disabled={tableLocked} onClick={() => tableAction((c) => c.deleteRow(), () => chain().deleteRow().run())}>행</Btn>
        <Btn label="열 삭제" disabled={tableLocked} onClick={() => tableAction((c) => c.deleteColumn(), () => chain().deleteColumn().run())}>열</Btn>
        <Btn label="표 삭제" disabled={tableLocked} onClick={() => tableAction((c) => c.deleteTable(), () => chain().deleteTable().run())}>표</Btn>
      </Group>
      <Group label="셀">
        <Btn label="셀 병합" shortcut="M" icon={<TableCellsMerge size={15} />} disabled={tableLocked || (htmlSel ? !htmlSel.canMergeCells : !editor?.can().mergeCells())} onClick={() => tableAction((c) => c.mergeCells(), () => chain().mergeCells().run())}>병합</Btn>
        <Btn label="셀 나누기" shortcut="S" icon={<TableCellsSplit size={15} />} disabled={tableLocked || (htmlSel ? !htmlSel.canSplitCell : !editor?.can().splitCell())} onClick={() => tableAction((c) => c.splitCell(), () => chain().splitCell().run())}>나누기</Btn>
        <Btn label="헤더 행 전환" disabled={tableLocked} active={htmlSel?.inHeaderRow ?? isActive("tableHeader")} onClick={() => tableAction((c) => c.toggleHeaderRow(), () => chain().toggleHeaderRow().run())}>헤더 행</Btn>
      </Group>
      <Group label="테두리">
        {BORDER_PRESETS.map(({ preset, label }) => (
          <Btn
            key={preset}
            label={`테두리: ${label}`}
            disabled={tableLocked}
            onClick={() =>
              tableAction(
                (c) => c.applyTableBorderPreset(preset),
                () => {
                  applyTableBorderPreset(editor!, preset);
                  editor!.commands.focus();
                },
              )
            }
          >
            {label}
          </Btn>
        ))}
      </Group>
      <Group label="셀 모양">
        <ColorMenu
          label="셀 배경색"
          icon={<Square size={14} />}
          colors={CELL_COLORS}
          value={htmlMode ? null : (editor?.getAttributes("tableCell").backgroundColor ?? editor?.getAttributes("tableHeader").backgroundColor ?? null)}
          disabled={tableLocked}
          clearLabel="배경 없음"
          onPick={(color, focus) => {
            if (htmlController) {
              htmlController.setCellBackground(color);
              return;
            }
            const next = editor!.chain();
            if (focus) next.focus();
            next.setCellAttribute("backgroundColor", color).run();
          }}
        />
        <Btn label="위쪽 맞춤" icon={<AlignVerticalJustifyStart size={15} />} disabled={tableLocked} onClick={() => setVerticalAlign("top")} />
        <Btn label="세로 가운데 맞춤" icon={<AlignVerticalJustifyCenter size={15} />} disabled={tableLocked} onClick={() => setVerticalAlign("middle")} />
        <Btn label="아래쪽 맞춤" icon={<AlignVerticalJustifyEnd size={15} />} disabled={tableLocked} onClick={() => setVerticalAlign("bottom")} />
      </Group>
      <Group label="블록 계산식">
        <Btn label="블록 합계" icon={<Calculator size={15} />} disabled={statsDisabled} onClick={() => showStats("sum")}>SUM</Btn>
        <Btn label="블록 평균" disabled={statsDisabled} onClick={() => showStats("avg")}>AVG</Btn>
        <Btn label="블록 통계" icon={<ChartColumn size={15} />} disabled={statsDisabled} onClick={() => showStats("all")}>통계</Btn>
      </Group>
    </>
  );

  const reviewPanel = () => {
    const modes: ReadonlyArray<{ mode: EditorMode; label: string; icon: ReactNode }> = [
      { mode: "edit", label: "편집", icon: <Pencil size={15} /> },
      { mode: "suggest", label: "제안", icon: <PenLine size={15} /> },
      { mode: "view", label: "읽기", icon: <Eye size={15} /> },
    ];
    const hasPdf = !!store.activeTab.originalPdfBase64;
    return (
      <>
        <Group label="모드">
          {modes.map(({ mode, label, icon }) => (
            <Btn key={mode} label={`${label} 모드`} icon={icon} active={editorMode === mode} onClick={() => store.setEditorMode(mode)}>
              {label}
            </Btn>
          ))}
        </Group>
        <Group label="댓글">
          <Btn label="댓글 달기" icon={<MessageSquarePlus size={15} />} disabled={commentDisabled} onClick={addComment}>댓글 달기</Btn>
          <Btn
            label="댓글 패널 열기/닫기"
            icon={<MessageSquare size={15} />}
            active={rightSidebarTab === "comments"}
            onClick={() => store.setRightSidebarTab(rightSidebarTab === "comments" ? null : "comments")}
          >
            댓글 패널
          </Btn>
        </Group>
        <Group label="교정">
          <Btn label="찾기 및 바꾸기" icon={<Search size={15} />} active={rightSidebarTab === "find"} onClick={() => store.setRightSidebarTab("find")}>찾기/바꾸기</Btn>
          <Btn label="겹공백·문장부호 정리" icon={<SpellCheck size={15} />} disabled={locked} onClick={onRunCleanup}>문서 정리</Btn>
        </Group>
        <Group label="문서">
          <Btn label="버전 스냅샷 저장" onClick={() => store.saveSnapshot()}>버전 저장</Btn>
          <Btn label="버전 기록" icon={<History size={15} />} onClick={() => onOpenModal("versionHistory")}>기록</Btn>
          <Btn label="문서 통계 · 200자 원고지" icon={<ChartColumn size={15} />} onClick={() => onOpenModal("wordCount")}>문서 통계</Btn>
          <Btn
            label="PDF 원본 대조"
            icon={<FileSearch size={15} />}
            disabled={!hasPdf}
            active={rightSidebarTab === "pdf"}
            onClick={() => store.setRightSidebarTab(rightSidebarTab === "pdf" ? null : "pdf")}
          >
            PDF 대조
          </Btn>
        </Group>
      </>
    );
  };

  const panels: Record<RibbonTab, () => ReactNode> = {
    home: homePanel,
    insert: insertPanel,
    layout: layoutPanel,
    table: tablePanel,
    review: reviewPanel,
  };

  return (
    <div className={`relative z-20 shrink-0 border-b print:hidden ${SURFACE}`}>
      <div className="flex items-center gap-1 px-2 pt-1">
        <div role="tablist" aria-label="리본 탭" className="flex gap-1">
          {RIBBON_TABS.map((tab) => (
            <button
              key={tab.key}
              type="button"
              role="tab"
              aria-selected={activeRibbonTab === tab.key}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => store.setActiveRibbonTab(tab.key)}
              className={`border-b-2 px-3 py-1 text-xs ${
                activeRibbonTab === tab.key
                  ? "border-blue-600 font-semibold text-blue-700 dark:text-blue-300 [.theme-sepia_&]:border-[#8a5a1f] [.theme-sepia_&]:text-[#5b3a12]"
                  : "border-transparent hover:border-slate-300 dark:hover:border-slate-600"
              }`}
            >
              {tab.label}
              {tab.key === "table" && inTable && (
                <span className="ml-1 inline-block h-1.5 w-1.5 rounded-full bg-blue-600 dark:bg-blue-400" />
              )}
            </button>
          ))}
        </div>
        {collapseButton}
      </div>
      <div
        role="tabpanel"
        className="flex min-h-[5.25rem] flex-nowrap items-stretch gap-y-1 overflow-x-auto border-t border-slate-200/80 px-1.5 py-1 [scrollbar-width:thin] dark:border-slate-800 [.theme-sepia_&]:border-[#d9ccab]"
      >
        {(panels[activeRibbonTab] ?? homePanel)()}
      </div>
      <input ref={fileRef} type="file" accept="image/*" className="hidden" onChange={uploadImage} />
    </div>
  );
}
