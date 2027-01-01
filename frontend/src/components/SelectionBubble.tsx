import type { Editor } from "@tiptap/core";
// Type-only imports: they load the command type augmentations used below.
import type {} from "@tiptap/starter-kit";
import type {} from "@tiptap/extension-color";
import type {} from "@tiptap/extension-highlight";
import type {} from "@tiptap/extension-underline";
import type {} from "../extensions/FontStyle";
import { NodeSelection } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import { BubbleMenu } from "@tiptap/react";
import { Bold, Italic, Link as LinkIcon, MessageSquarePlus, Strikethrough, Underline } from "lucide-react";
import { useEffect, useReducer, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useEditorStore } from "../store/useEditorStore";
import type { HtmlEditorController } from "../types/htmlEditor";
import { safeHref } from "./ContextMenu";

export interface SelectionBubbleProps {
  editor: Editor | null;
  onAddComment: () => void;
  onEditLink: () => void;
  htmlController?: HtmlEditorController | null;
}

/** Computed styles report `rgb()`, while the swatches are hex. */
function toHex(color: string | null): string | null {
  if (!color) return null;
  const match = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)/i.exec(color);
  if (!match) return color.toLowerCase();
  return `#${match
    .slice(1, 4)
    .map((part) => Number(part).toString(16).padStart(2, "0"))
    .join("")}`;
}

const TEXT_COLORS = ["#1f2937", "#dc2626", "#ea580c", "#16a34a", "#2563eb"];
const HIGHLIGHT_COLORS = ["#fef08a", "#bbf7d0", "#bae6fd", "#fbcfe8", "#fed7aa"];

function hasFormattableText(editor: Editor): boolean {
  const { selection, doc } = editor.state;
  if (selection.empty || selection instanceof NodeSelection || editor.isActive("codeBlock")) return false;
  if (selection instanceof CellSelection) {
    // A whole-table selection is a table operation, not a text one.
    if (selection.isRowSelection() && selection.isColSelection()) return false;
    let text = "";
    selection.forEachCell((cell) => {
      text += cell.textContent;
    });
    return text.length > 0;
  }
  return doc.textBetween(selection.from, selection.to).length > 0;
}

interface BtnProps {
  label: string;
  onClick: () => void;
  active?: boolean;
  children: ReactNode;
}

function Btn({ label, onClick, active, children }: BtnProps) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      // Keeps the editor selection while using the toolbar.
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      className={`inline-flex h-7 min-w-7 items-center justify-center gap-1 whitespace-nowrap rounded px-1.5 text-xs ${
        active
          ? "bg-blue-100 text-blue-700 dark:bg-blue-900/60 dark:text-blue-200"
          : "hover:bg-slate-100 dark:hover:bg-slate-700"
      }`}
    >
      {children}
    </button>
  );
}

function Dots({
  label,
  colors,
  current,
  onPick,
}: {
  label: string;
  colors: string[];
  current: string | null;
  /** `null` clears, chosen by clicking the current color again. */
  onPick: (color: string | null) => void;
}) {
  return (
    <div role="group" aria-label={label} className="flex items-center gap-1">
      <span className="text-[10px] text-slate-400">{label}</span>
      {colors.map((color) => (
        <button
          key={color}
          type="button"
          title={`${label} ${color}`}
          aria-label={`${label} ${color}`}
          aria-pressed={current === color}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onPick(current === color ? null : color)}
          className={`h-4 w-4 rounded-full border border-slate-300 hover:scale-110 dark:border-slate-600 ${
            current === color ? "ring-2 ring-blue-500" : ""
          }`}
          style={{ backgroundColor: color }}
        />
      ))}
    </div>
  );
}

const Divider = () => <span aria-hidden className="mx-0.5 h-5 w-px bg-slate-200 dark:bg-slate-700" />;

export default function SelectionBubble({
  editor,
  onAddComment,
  onEditLink,
  htmlController = null,
}: SelectionBubbleProps) {
  const { editorMode, setRightSidebarTab, showToast } = useEditorStore();
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  // `shouldShow` is bound once by the plugin, so it reads the mode through a ref.
  const modeRef = useRef(editorMode);
  modeRef.current = editorMode;

  useEffect(() => {
    if (!editor) return;
    editor.on("transaction", rerender);
    return () => {
      editor.off("transaction", rerender);
    };
  }, [editor]);

  useEffect(() => {
    if (!htmlController) return;
    rerender();
    return htmlController.subscribe(rerender);
  }, [htmlController]);

  if (htmlController) {
    const sel = htmlController.getSelectionState();
    const rect = sel.selectionRect;
    if (editorMode === "view" || !sel.hasSelection || !rect) return null;
    const above = rect.top > 52;

    return createPortal(
      <div
        role="toolbar"
        aria-label="선택 영역 서식"
        onMouseDown={(event) => event.preventDefault()}
        style={{
          left: Math.max(8, Math.min(rect.left + rect.width / 2, window.innerWidth - 8)),
          top: above ? rect.top - 8 : rect.bottom + 8,
          transform: above ? "translate(-50%, -100%)" : "translate(-50%, 0)",
        }}
        className="fixed z-40 flex w-max flex-col gap-1 rounded-lg border border-slate-200 bg-white p-1 text-slate-700 shadow-xl print:hidden dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
      >
        <div className="flex items-center gap-0.5">
          <Btn label="굵게" active={sel.bold} onClick={() => htmlController.exec("bold")}>
            <Bold size={15} />
          </Btn>
          <Btn label="기울임" active={sel.italic} onClick={() => htmlController.exec("italic")}>
            <Italic size={15} />
          </Btn>
          <Btn label="밑줄" active={sel.underline} onClick={() => htmlController.exec("underline")}>
            <Underline size={15} />
          </Btn>
          <Btn label="취소선" active={sel.strikethrough} onClick={() => htmlController.exec("strikeThrough")}>
            <Strikethrough size={15} />
          </Btn>
          <Divider />
          <Btn label="링크 삽입" active={sel.activeLink !== null} onClick={onEditLink}>
            <LinkIcon size={15} />
          </Btn>
          <Btn
            label="댓글 달기"
            onClick={() => {
              onAddComment();
              setRightSidebarTab("comments");
            }}
          >
            <MessageSquarePlus size={15} />
            댓글
          </Btn>
        </div>
        <div className="flex items-center justify-between gap-3 px-1 pb-0.5">
          <Dots
            label="글자색"
            colors={TEXT_COLORS}
            current={toHex(sel.color)}
            onPick={(color) => htmlController.setTextColor(color)}
          />
          <Dots
            label="형광펜"
            colors={HIGHLIGHT_COLORS}
            current={toHex(sel.highlight)}
            onPick={(color) => htmlController.setHighlightColor(color)}
          />
        </div>
      </div>,
      document.body,
    );
  }

  if (!editor) return null;

  const chain = () => editor.chain().focus();
  const linkHref: string = editor.getAttributes("link").href ?? "";

  const openLink = () => {
    const url = safeHref(linkHref);
    if (url) window.open(url, "_blank", "noopener,noreferrer");
    else showToast("열 수 없는 링크 주소입니다.", "error");
  };
  const copyLink = () => {
    navigator.clipboard.writeText(linkHref).then(
      () => showToast("링크를 복사했습니다."),
      () => showToast("링크를 복사할 수 없습니다.", "error"),
    );
  };

  return (
    // The wrapper stays put while tippy moves the menu element out of it.
    <div className="print:hidden">
      <BubbleMenu
        editor={editor}
        shouldShow={({ editor: current }) =>
          modeRef.current !== "view" && current.isEditable && hasFormattableText(current)
        }
        tippyOptions={{
          duration: 100,
          placement: "top",
          maxWidth: "none",
          zIndex: 40,
          appendTo: () => document.body,
        }}
      >
        <div
          role="toolbar"
          aria-label="선택 영역 서식"
          className={`flex flex-col gap-1 rounded-lg border border-slate-200 bg-white p-1 text-slate-700 shadow-xl dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 ${
            editorMode === "view" ? "hidden" : ""
          }`}
        >
          <div className="flex items-center gap-0.5">
            <Btn label="굵게" active={editor.isActive("bold")} onClick={() => chain().toggleBold().run()}>
              <Bold size={15} />
            </Btn>
            <Btn label="기울임" active={editor.isActive("italic")} onClick={() => chain().toggleItalic().run()}>
              <Italic size={15} />
            </Btn>
            <Btn label="밑줄" active={editor.isActive("underline")} onClick={() => chain().toggleUnderline().run()}>
              <Underline size={15} />
            </Btn>
            <Btn label="취소선" active={editor.isActive("strike")} onClick={() => chain().toggleStrike().run()}>
              <Strikethrough size={15} />
            </Btn>
            <Divider />
            <Btn label="링크 삽입" active={editor.isActive("link")} onClick={onEditLink}>
              <LinkIcon size={15} />
            </Btn>
            <Btn
              label="댓글 달기"
              onClick={() => {
                onAddComment();
                setRightSidebarTab("comments");
              }}
            >
              <MessageSquarePlus size={15} />
              댓글
            </Btn>
            <Divider />
            <Btn label="자간 줄이기" onClick={() => chain().adjustLetterSpacingPct(-1).run()}>
              자간 -1
            </Btn>
            <Btn label="자간 늘리기" onClick={() => chain().adjustLetterSpacingPct(1).run()}>
              +1
            </Btn>
            <Divider />
            <Btn label="장평 줄이기" onClick={() => chain().adjustCharScalePct(-1).run()}>
              장평 -1
            </Btn>
            <Btn label="장평 늘리기" onClick={() => chain().adjustCharScalePct(1).run()}>
              +1
            </Btn>
          </div>
          <div className="flex items-center justify-between gap-3 px-1 pb-0.5">
            <Dots
              label="글자색"
              colors={TEXT_COLORS}
              current={editor.getAttributes("textStyle").color ?? null}
              onPick={(color) => (color ? chain().setColor(color).run() : chain().unsetColor().run())}
            />
            <Dots
              label="형광펜"
              colors={HIGHLIGHT_COLORS}
              current={editor.getAttributes("highlight").color ?? null}
              onPick={(color) =>
                color ? chain().setHighlight({ color }).run() : chain().unsetHighlight().run()
              }
            />
          </div>
        </div>
      </BubbleMenu>
      <BubbleMenu
        editor={editor}
        pluginKey="ddoocsLinkBubble"
        shouldShow={({ editor: current }) =>
          modeRef.current !== "view" &&
          current.isEditable &&
          current.state.selection.empty &&
          current.isActive("link")
        }
        tippyOptions={{
          duration: 100,
          placement: "bottom-start",
          maxWidth: "none",
          zIndex: 40,
          appendTo: () => document.body,
        }}
      >
        <div
          role="toolbar"
          aria-label="링크"
          className={`flex items-center gap-0.5 rounded-lg border border-slate-200 bg-white p-1 text-slate-700 shadow-xl dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 ${
            editorMode === "view" ? "hidden" : ""
          }`}
        >
          <span title={linkHref} className="max-w-[220px] truncate px-1.5 text-xs text-blue-600 dark:text-blue-300">
            {linkHref}
          </span>
          <Divider />
          <Btn label="열기" onClick={openLink}>
            열기
          </Btn>
          <Btn
            label="편집"
            onClick={() => {
              // The modal edits the whole link, not only the cursor position.
              chain().extendMarkRange("link").run();
              onEditLink();
            }}
          >
            편집
          </Btn>
          <Btn label="복사" onClick={copyLink}>
            복사
          </Btn>
          <Btn label="해제" onClick={() => chain().extendMarkRange("link").unsetLink().run()}>
            해제
          </Btn>
        </div>
      </BubbleMenu>
    </div>
  );
}
