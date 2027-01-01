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
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useEditorStore } from "../store/useEditorStore";
import type { HtmlEditorController } from "../types/htmlEditor";

type SlashKey = "ArrowUp" | "ArrowDown" | "Enter" | "Escape";

export interface SlashMenuProps {
  editor: Editor | null;
  onInsertImage: () => void;
  onOpenMath: () => void;
  htmlController?: HtmlEditorController | null;
  onRegisterSlashKey?: (handler: ((key: SlashKey) => boolean) | null) => void;
}

interface SlashItem {
  label: string;
  /** Extra search terms, space separated. */
  keywords: string;
  Icon: LucideIcon;
  /** Extends the chain that has already removed the `/query` text. */
  apply?: (chain: ChainedCommands) => ChainedCommands;
  /** The HTML document counterpart of `apply`, run once `/query` is consumed. */
  applyHtml?: (controller: HtmlEditorController) => void;
  /** Opens external UI once the `/query` text is removed. */
  open?: "image" | "math";
}

const today = () => new Date().toLocaleDateString("ko-KR");

const ITEMS: readonly SlashItem[] = [
  {
    label: "제목 1",
    keywords: "heading h1",
    Icon: Heading1,
    apply: (c) => c.setHeading({ level: 1 }),
    applyHtml: (h) => h.setBlockTag("h1"),
  },
  {
    label: "제목 2",
    keywords: "heading h2",
    Icon: Heading2,
    apply: (c) => c.setHeading({ level: 2 }),
    applyHtml: (h) => h.setBlockTag("h2"),
  },
  {
    label: "제목 3",
    keywords: "heading h3",
    Icon: Heading3,
    apply: (c) => c.setHeading({ level: 3 }),
    applyHtml: (h) => h.setBlockTag("h3"),
  },
  {
    label: "글머리 목록",
    keywords: "bullet list ul",
    Icon: List,
    apply: (c) => c.toggleBulletList(),
    applyHtml: (h) => {
      h.exec("insertUnorderedList");
    },
  },
  {
    label: "번호 목록",
    keywords: "ordered number list ol",
    Icon: ListOrdered,
    apply: (c) => c.toggleOrderedList(),
    applyHtml: (h) => {
      h.exec("insertOrderedList");
    },
  },
  {
    label: "할 일 체크리스트",
    keywords: "todo task check",
    Icon: ListTodo,
    apply: (c) => c.toggleTaskList(),
    applyHtml: (h) => h.toggleTaskList(),
  },
  {
    label: "인용구",
    keywords: "quote blockquote",
    Icon: Quote,
    apply: (c) => c.setBlockquote(),
    applyHtml: (h) => h.setBlockTag("blockquote"),
  },
  {
    label: "콜아웃 글상자",
    keywords: "callout box",
    Icon: Square,
    apply: (c) => c.insertContent({ type: "calloutBox", content: [{ type: "paragraph" }] }),
    applyHtml: (h) => h.insertCallout(),
  },
  {
    label: "코드 블록",
    keywords: "code",
    Icon: Code,
    apply: (c) => c.setCodeBlock(),
    applyHtml: (h) => h.setBlockTag("pre"),
  },
  {
    label: "표 (3×3)",
    keywords: "table",
    Icon: TableIcon,
    apply: (c) => c.insertTable({ rows: 3, cols: 3, withHeaderRow: true }),
    applyHtml: (h) => h.insertTable(3, 3, { withHeader: true, borderPreset: "all" }),
  },
  { label: "이미지 삽입", keywords: "image picture 그림", Icon: ImageIcon, open: "image" },
  { label: "LaTeX 수식", keywords: "math formula equation", Icon: Sigma, open: "math" },
  {
    label: "오늘 날짜",
    keywords: "date today 스마트칩",
    Icon: Calendar,
    apply: (c) => c.insertContent({ type: "smartChip", attrs: { chipType: "date", text: today() } }),
    applyHtml: (h) => h.insertSmartChip("date", today()),
  },
  {
    label: "진행중",
    keywords: "status 상태 스마트칩",
    Icon: Activity,
    apply: (c) => c.insertContent({ type: "smartChip", attrs: { chipType: "status", text: "진행중" } }),
    applyHtml: (h) => h.insertSmartChip("status", "진행중"),
  },
  {
    label: "가로 구분선",
    keywords: "divider hr line",
    Icon: Minus,
    apply: (c) => c.setHorizontalRule(),
    applyHtml: (h) => {
      h.exec("insertHorizontalRule");
    },
  },
  {
    label: "쪽 나누기",
    keywords: "page break",
    Icon: SeparatorHorizontal,
    apply: (c) => c.setPageBreak(),
    applyHtml: (h) => h.insertPageBreak(),
  },
];

interface Trigger {
  /** Position of the `/`. */
  from: number;
  query: string;
}

const MENU_WIDTH = 240;
const MENU_HEIGHT = 288;
const GAP = 4;
const HTML_OFFSET = 6;

const normalize = (text: string) => text.replace(/\s/g, "").toLowerCase();

function filterItems(query: string): SlashItem[] {
  const needle = normalize(query);
  return ITEMS.filter((item) => normalize(`${item.label}${item.keywords}`).includes(needle));
}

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

export default function SlashMenu({
  editor,
  onInsertImage,
  onOpenMath,
  htmlController = null,
  onRegisterSlashKey,
}: SlashMenuProps) {
  const { editorMode } = useEditorStore();
  const [trigger, setTrigger] = useState<Trigger | null>(null);
  const [index, setIndex] = useState(0);
  const [position, setPosition] = useState<{ left: number; top: number } | null>(null);
  const [htmlPosition, setHtmlPosition] = useState<{ left: number; top: number } | null>(null);
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  const listRef = useRef<HTMLDivElement>(null);

  const slash = htmlController?.getSlashState() ?? null;
  const items = filterItems((htmlController ? slash?.query : trigger?.query) ?? "");
  const open = !htmlController && !!editor && editorMode !== "view" && trigger !== null && items.length > 0;
  const htmlOpen = !!htmlController && editorMode !== "view" && !!slash?.open && items.length > 0;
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

  const runHtml = (item: SlashItem) => {
    if (!htmlController) return;
    htmlController.consumeSlashQuery();
    item.applyHtml?.(htmlController);
    if (item.open === "image") onInsertImage();
    if (item.open === "math") onOpenMath();
  };

  // Latest values for the DOM listener, which is bound once per editor.
  const live = useRef({ open, items, selected, run });
  live.current = { open, items, selected, run };
  // Same for the key handler registered for the HTML document.
  const liveHtml = useRef({ editorMode, index: selected, run: runHtml });
  liveHtml.current = { editorMode, index: selected, run: runHtml };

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

  useEffect(() => {
    if (!htmlController) return;
    rerender();
    return htmlController.subscribe(rerender);
  }, [htmlController]);

  useEffect(() => {
    if (!htmlController || !onRegisterSlashKey) return;
    onRegisterSlashKey((key) => {
      const state = htmlController.getSlashState();
      const { editorMode: mode, index: current, run: execute } = liveHtml.current;
      if (!state?.open || mode === "view") return false;
      if (key === "Escape") {
        htmlController.closeSlashMenu();
        return true;
      }
      const list = filterItems(state.query);
      if (list.length === 0) return false;
      const active = Math.min(current, list.length - 1);
      if (key === "Enter") {
        execute(list[active]);
        return true;
      }
      const next = (active + (key === "ArrowDown" ? 1 : -1) + list.length) % list.length;
      // Updated right away so a repeated key does not wait for the next render.
      liveHtml.current.index = next;
      setIndex(next);
      return true;
    });
    return () => onRegisterSlashKey(null);
  }, [htmlController, onRegisterSlashKey]);

  useEffect(() => setIndex(0), [trigger?.from, trigger?.query, slash?.open, slash?.query]);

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

  const slashX = slash?.x ?? 0;
  const slashY = slash?.y ?? 0;
  useLayoutEffect(() => {
    if (!htmlOpen) {
      setHtmlPosition(null);
      return;
    }
    const place = () => {
      const height = listRef.current?.offsetHeight || MENU_HEIGHT;
      setHtmlPosition({
        left: Math.max(GAP, Math.min(slashX, window.innerWidth - MENU_WIDTH - GAP)),
        top: Math.max(GAP, Math.min(slashY + HTML_OFFSET, window.innerHeight - height - GAP)),
      });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [htmlOpen, slashX, slashY, items.length]);

  const shownPosition = htmlController ? htmlPosition : position;

  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [selected, shownPosition]);

  if (!open && !htmlOpen) return null;

  return createPortal(
    <div
      ref={listRef}
      role="listbox"
      aria-label="슬래시 명령"
      // Keeps the editor focused while clicking or scrolling the menu.
      onMouseDown={(event) => event.preventDefault()}
      style={{
        left: shownPosition?.left ?? 0,
        top: shownPosition?.top ?? 0,
        width: MENU_WIDTH,
        maxHeight: MENU_HEIGHT,
        visibility: shownPosition ? "visible" : "hidden",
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
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => (htmlController ? runHtml(item) : run(item))}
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
