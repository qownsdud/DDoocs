import type { ChainedCommands, Editor } from "@tiptap/core";
// Type-only imports: they load the command type augmentations used below.
import type {} from "@tiptap/starter-kit";
import type {} from "@tiptap/extension-table";
import type {} from "@tiptap/extension-task-list";
import type {} from "../extensions/CustomNodes";
import {
  Activity,
  Calendar,
  Code,
  Heading1,
  Heading2,
  Heading3,
  Image as ImageIcon,
  List,
  ListOrdered,
  ListTodo,
  Minus,
  Quote,
  SeparatorHorizontal,
  Sigma,
  Square,
  Table as TableIcon,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useEditorStore } from "../store/useEditorStore";

export interface SlashMenuProps {
  editor: Editor | null;
  onInsertImage: () => void;
  onOpenMath: () => void;
}

interface SlashItem {
  label: string;
  /** Extra search terms, space separated. */
  keywords: string;
  Icon: LucideIcon;
  /** Extends the chain that has already removed the `/query` text. */
  apply?: (chain: ChainedCommands) => ChainedCommands;
  /** Opens external UI once the `/query` text is removed. */
  open?: "image" | "math";
}

const ITEMS: readonly SlashItem[] = [
  { label: "제목 1", keywords: "heading h1", Icon: Heading1, apply: (c) => c.setHeading({ level: 1 }) },
  { label: "제목 2", keywords: "heading h2", Icon: Heading2, apply: (c) => c.setHeading({ level: 2 }) },
  { label: "제목 3", keywords: "heading h3", Icon: Heading3, apply: (c) => c.setHeading({ level: 3 }) },
  { label: "글머리 목록", keywords: "bullet list ul", Icon: List, apply: (c) => c.toggleBulletList() },
  { label: "번호 목록", keywords: "ordered number list ol", Icon: ListOrdered, apply: (c) => c.toggleOrderedList() },
  { label: "할 일 체크리스트", keywords: "todo task check", Icon: ListTodo, apply: (c) => c.toggleTaskList() },
  { label: "인용구", keywords: "quote blockquote", Icon: Quote, apply: (c) => c.setBlockquote() },
  {
    label: "콜아웃 글상자",
    keywords: "callout box",
    Icon: Square,
    apply: (c) => c.insertContent({ type: "calloutBox", content: [{ type: "paragraph" }] }),
  },
  { label: "코드 블록", keywords: "code", Icon: Code, apply: (c) => c.setCodeBlock() },
  {
    label: "표 (3×3)",
    keywords: "table",
    Icon: TableIcon,
    apply: (c) => c.insertTable({ rows: 3, cols: 3, withHeaderRow: true }),
  },
  { label: "이미지 삽입", keywords: "image picture 그림", Icon: ImageIcon, open: "image" },
  { label: "LaTeX 수식", keywords: "math formula equation", Icon: Sigma, open: "math" },
  {
    label: "오늘 날짜",
    keywords: "date today 스마트칩",
    Icon: Calendar,
    apply: (c) =>
      c.insertContent({
        type: "smartChip",
        attrs: { chipType: "date", text: new Date().toLocaleDateString("ko-KR") },
      }),
  },
  {
    label: "진행중",
    keywords: "status 상태 스마트칩",
    Icon: Activity,
    apply: (c) => c.insertContent({ type: "smartChip", attrs: { chipType: "status", text: "진행중" } }),
  },
  { label: "가로 구분선", keywords: "divider hr line", Icon: Minus, apply: (c) => c.setHorizontalRule() },
  { label: "쪽 나누기", keywords: "page break", Icon: SeparatorHorizontal, apply: (c) => c.setPageBreak() },
];

interface Trigger {
  /** Position of the `/`. */
  from: number;
  query: string;
}

const MENU_WIDTH = 240;
const MENU_HEIGHT = 288;
const GAP = 4;

const normalize = (text: string) => text.replace(/\s/g, "").toLowerCase();

/** Finds `/query` right before the cursor, at the line start or after whitespace. */
function findTrigger(editor: Editor): Trigger | null {
  const { selection } = editor.state;
  const { $from, empty } = selection;
  if (!empty || !$from.parent.isTextblock || $from.parent.type.spec.code) return null;
  // One placeholder per leaf keeps string offsets equal to document offsets.
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, "\ufffc");
  const match = /(?:^|\s)\/([^\s/\ufffc]*)$/.exec(before);
  if (!match) return null;
  return { from: $from.pos - match[1].length - 1, query: match[1] };
}

export default function SlashMenu({ editor, onInsertImage, onOpenMath }: SlashMenuProps) {
  const { editorMode } = useEditorStore();
  const [trigger, setTrigger] = useState<Trigger | null>(null);
  const [index, setIndex] = useState(0);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const query = normalize(trigger?.query ?? "");
  const items = ITEMS.filter((item) => normalize(`${item.label}${item.keywords}`).includes(query));
  const open = !!editor && editorMode !== "view" && trigger !== null && items.length > 0;
  const selected = Math.min(index, Math.max(0, items.length - 1));

  const run = (item: SlashItem) => {
    if (!editor || !trigger) return;
    const chain = editor
      .chain()
      .focus()
      .deleteRange({ from: trigger.from, to: editor.state.selection.from });
    (item.apply ? item.apply(chain) : chain).run();
    setTrigger(null);
    if (item.open === "image") onInsertImage();
    if (item.open === "math") onOpenMath();
  };

  // Latest values for the DOM listener, which is bound once per editor.
  const live = useRef({ open, items, selected, run });
  live.current = { open, items, selected, run };

  useEffect(() => {
    if (!editor) return;

    const onTransaction = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      const next = editor.isEditable ? findTrigger(editor) : null;
      const { docChanged } = transaction;
      setTrigger((current) => {
        if (!next) return null;
        if (current?.from === next.from) return current.query === next.query ? current : next;
        // Only typing a fresh `/` opens the menu, not moving the cursor next to one.
        return docChanged && next.query === "" && editor.isFocused ? next : null;
      });
    };
    const onBlur = () => setTrigger(null);

    const dom = editor.view.dom;
    const onKeyDown = (event: KeyboardEvent) => {
      const { open: shown, items: list, selected: active, run: execute } = live.current;
      // Enter and arrows belong to the IME while Korean text is being composed.
      if (!shown || event.isComposing || event.ctrlKey || event.metaKey || event.altKey) return;
      if (event.key === "ArrowDown") setIndex((active + 1) % list.length);
      else if (event.key === "ArrowUp") setIndex((active - 1 + list.length) % list.length);
      else if (event.key === "Enter") execute(list[active]);
      else if (event.key === "Escape") setTrigger(null);
      else return;
      event.preventDefault();
      event.stopPropagation();
    };

    editor.on("transaction", onTransaction);
    editor.on("blur", onBlur);
    // Capture phase: runs before ProseMirror's own key handling.
    dom.addEventListener("keydown", onKeyDown, true);
    return () => {
      editor.off("transaction", onTransaction);
      editor.off("blur", onBlur);
      dom.removeEventListener("keydown", onKeyDown, true);
      setTrigger(null);
    };
  }, [editor]);

  useEffect(() => setIndex(0), [trigger?.from, trigger?.query]);

  useLayoutEffect(() => {
    if (!editor || !open || !trigger) {
      setPosition(null);
      return;
    }
    const place = () => {
      if (editor.isDestroyed || trigger.from > editor.state.doc.content.size) return;
      const caret = editor.view.coordsAtPos(trigger.from);
      const height = listRef.current?.offsetHeight || MENU_HEIGHT;
      const below = caret.bottom + GAP;
      const fitsBelow = below + height <= window.innerHeight;
      setPosition({
        left: Math.max(GAP, Math.min(caret.left, window.innerWidth - MENU_WIDTH - GAP)),
        top: fitsBelow ? below : Math.max(GAP, caret.top - height - GAP),
      });
    };
    place();
    window.addEventListener("scroll", place, true);
    window.addEventListener("resize", place);
    return () => {
      window.removeEventListener("scroll", place, true);
      window.removeEventListener("resize", place);
    };
  }, [editor, open, trigger, items.length]);

  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [selected, position]);

  if (!open) return null;

  return createPortal(
    <div
      ref={listRef}
      role="listbox"
      aria-label="슬래시 명령"
      // Keeps the editor focused while clicking or scrolling the menu.
      onMouseDown={(event) => event.preventDefault()}
      style={{
        left: position?.left ?? 0,
        top: position?.top ?? 0,
        width: MENU_WIDTH,
        maxHeight: MENU_HEIGHT,
        visibility: position ? "visible" : "hidden",
      }}
      className="fixed z-50 overflow-y-auto rounded-lg border border-slate-200 bg-white p-1 text-sm text-slate-700 shadow-xl print:hidden dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
    >
      {items.map((item, i) => (
        <button
          key={item.label}
          type="button"
          role="option"
          aria-selected={i === selected}
          onMouseMove={() => setIndex(i)}
          onClick={() => run(item)}
          className={`flex w-full items-center gap-2 rounded px-2 py-1.5 text-left ${
            i === selected ? "bg-blue-100 text-blue-700 dark:bg-blue-900/60 dark:text-blue-200" : ""
          }`}
        >
          <item.Icon size={16} className="shrink-0" />
          {item.label}
        </button>
      ))}
    </div>,
    document.body,
  );
}
