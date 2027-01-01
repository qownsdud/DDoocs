/**
 * Context-sensitive right-click menu for the DDoocs editor canvas.
 *
 * Adapts menu items to the target under the pointer:
 * - Common clipboard actions (cut, copy, paste, paste plain text)
 * - Link actions (open, edit, copy URL, unlink)
 * - Image actions (edit modal, alignment, width presets)
 * - Table actions (merge/split, insert/delete row & col, insert paragraph before/after, border presets, delete table)
 * - General text / selection actions (char shape, para shape, link, comment, clear formatting)
 *
 * Tiptap documents are handled through `editor`, HTML documents (inside the iframe)
 * through `htmlController` and the `externalMenu` event it reports.
 */
import type { Editor } from "@tiptap/core";
import type {} from "@tiptap/extension-link";
import type {} from "@tiptap/extension-table";
import { NodeSelection, TextSelection, type EditorState } from "@tiptap/pm/state";
import { CellSelection } from "@tiptap/pm/tables";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { insertParagraphAroundTable, type TableBorderPreset } from "../extensions/EnhancedTable";
import { useEditorStore } from "../store/useEditorStore";
import type { HtmlContextMenuEvent, HtmlEditorController } from "../types/htmlEditor";
import type { MenuModalName } from "./MenuBar";

export interface ContextMenuProps {
  editor: Editor | null;
  onOpenModal: (name: MenuModalName) => void;
  onApplyBorderPreset: (preset: TableBorderPreset) => void;
  onAddComment: () => void;
  htmlController?: HtmlEditorController | null;
  externalMenu?: HtmlContextMenuEvent | null;
  onCloseExternal?: () => void;
}

export interface ContextMenuState {
  x: number;
  y: number;
  kind: "text" | "link" | "image" | "table";
  href: string | null;
  hasSelection: boolean;
}

const SAFE_PROTOCOLS = ["http:", "https:", "mailto:"];

/** Returns the URL only when it is safe to open. */
export function safeHref(href: string | null | undefined): string | null {
  if (!href) return null;
  try {
    return SAFE_PROTOCOLS.includes(new URL(href).protocol) ? href : null;
  } catch {
    return null;
  }
}

const CLEARABLE_MARKS = [
  "bold",
  "italic",
  "underline",
  "strike",
  "superscript",
  "subscript",
  "textStyle",
  "highlight",
  "code",
];

const BORDER_ITEMS: ReadonlyArray<{ preset: TableBorderPreset; label: string }> = [
  { preset: "all", label: "테두리: 전체" },
  { preset: "gov", label: "테두리: 공문서 표준" },
  { preset: "outer", label: "테두리: 외곽선" },
  { preset: "none", label: "테두리: 없음" },
];

interface Item {
  label: string;
  run: () => void;
  shortcut?: string;
  disabled?: boolean;
}

/** Whether the existing selection covers `pos`, so a right click must not replace it. */
function selectionCovers(state: EditorState, pos: number): boolean {
  const { selection } = state;
  if (selection instanceof CellSelection) {
    let hit = false;
    selection.forEachCell((cell, cellPos) => {
      if (pos > cellPos && pos < cellPos + cell.nodeSize) hit = true;
    });
    return hit;
  }
  return !selection.empty && pos >= selection.from && pos <= selection.to;
}

export default function ContextMenu({
  editor,
  onOpenModal,
  onApplyBorderPreset,
  onAddComment,
  htmlController = null,
  externalMenu = null,
  onCloseExternal,
}: ContextMenuProps) {
  const { editorMode, showToast } = useEditorStore();
  const [menu, setMenu] = useState<ContextMenuState | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const activeMenu: ContextMenuState | null = htmlController ? externalMenu : menu;

  const close = () => {
    if (htmlController) onCloseExternal?.();
    else setMenu(null);
  };
  // Latest `close` for the window listeners, which are bound once per opening.
  const closeRef = useRef(close);
  closeRef.current = close;

  useEffect(() => {
    if (!editor) return;
    const dom = editor.view.dom;

    const onContextMenu = (event: MouseEvent) => {
      const { view } = editor;
      if (view.composing) return;
      event.preventDefault();

      const target = event.target instanceof Element ? event.target : null;
      // A menu key press has no meaningful pointer position, so the selection stays.
      const fromKeyboard = event.button !== 2;
      let x = event.clientX;
      let y = event.clientY;
      if (fromKeyboard) {
        const caret = view.coordsAtPos(view.state.selection.head);
        x = caret.left;
        y = caret.bottom;
      }

      const hit = fromKeyboard ? null : view.posAtCoords({ left: x, top: y });
      if (hit) {
        const { state } = view;
        const imageAt = [hit.inside, hit.pos].find(
          (pos) => pos >= 0 && state.doc.nodeAt(pos)?.type.name === "resizableImage",
        );
        if (!selectionCovers(state, hit.pos)) {
          const selection =
            imageAt !== undefined
              ? NodeSelection.create(state.doc, imageAt)
              : TextSelection.near(state.doc.resolve(hit.pos));
          view.dispatch(state.tr.setSelection(selection));
        }
      }
      view.focus();

      const anchor = target?.closest("a[href]");
      const href =
        anchor?.getAttribute("href") ??
        (editor.isActive("link") ? (editor.getAttributes("link").href as string | undefined) : null) ??
        null;
      const kind = editor.isActive("resizableImage")
        ? "image"
        : editor.isActive("table")
          ? "table"
          : href !== null
            ? "link"
            : "text";
      setMenu({ x, y, kind, href, hasSelection: !view.state.selection.empty });
    };

    dom.addEventListener("contextmenu", onContextMenu);
    return () => dom.removeEventListener("contextmenu", onContextMenu);
  }, [editor]);

  const open = activeMenu !== null;
  useEffect(() => {
    if (!open) return;
    const dismiss = () => closeRef.current();
    const onOutside = (event: Event) => {
      if (!(event.target instanceof Node) || !menuRef.current?.contains(event.target)) dismiss();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      dismiss();
      htmlController?.focus();
    };
    window.addEventListener("pointerdown", onOutside, true);
    window.addEventListener("scroll", onOutside, true);
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("blur", dismiss);
    window.addEventListener("resize", dismiss);
    return () => {
      window.removeEventListener("pointerdown", onOutside, true);
      window.removeEventListener("scroll", onOutside, true);
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("blur", dismiss);
      window.removeEventListener("resize", dismiss);
    };
  }, [open, htmlController]);

  // Clamped before paint so the menu never leaves the viewport.
  useLayoutEffect(() => {
    const el = menuRef.current;
    if (!el || !activeMenu) return;
    const margin = 4;
    el.style.left = `${Math.max(margin, Math.min(activeMenu.x, window.innerWidth - el.offsetWidth - margin))}px`;
    el.style.top = `${Math.max(margin, Math.min(activeMenu.y, window.innerHeight - el.offsetHeight - margin))}px`;
    // Key presses inside the iframe never reach this window, so Escape needs the focus here.
    if (htmlController) el.focus({ preventScroll: true });
  }, [activeMenu, htmlController]);

  if (!activeMenu) return null;

  const readOnly = editorMode === "view";
  const { href, hasSelection } = activeMenu;

  const copyHref = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      showToast("링크 주소를 복사했습니다.", "success");
    } catch {
      showToast("클립보드에 복사할 수 없습니다.", "error");
    }
  };
  const openHref = (raw: string) => {
    const url = safeHref(raw);
    if (url) window.open(url, "_blank", "noopener,noreferrer");
    else showToast("열 수 없는 링크 주소입니다.", "error");
  };
  const pasteFailed = () => showToast("클립보드를 읽을 수 없습니다. Ctrl+V를 사용하세요.", "error");

  const htmlSections = (controller: HtmlEditorController): Item[][] => {
    const exec = (command: string) => () => {
      controller.exec(command);
    };
    const copyItem: Item = { label: "복사", shortcut: "Ctrl+C", disabled: !hasSelection, run: exec("copy") };
    const sections: Item[][] = [];

    if (readOnly) {
      sections.push([copyItem, { label: "모두 선택", shortcut: "Ctrl+A", run: exec("selectAll") }]);
      if (href !== null) {
        sections.push([
          { label: "링크 열기", run: () => openHref(href) },
          { label: "링크 주소 복사", run: () => void copyHref(href) },
        ]);
      }
      return sections;
    }

    const sel = controller.getSelectionState();
    const inImage = activeMenu.kind === "image";

    sections.push([
      { label: "잘라내기", shortcut: "Ctrl+X", disabled: !hasSelection, run: exec("cut") },
      copyItem,
      {
        label: "서식 없이 붙여넣기",
        shortcut: "Ctrl+Shift+V",
        run: () =>
          void navigator.clipboard.readText().then((text) => {
            if (text) controller.pastePlainText(text);
          }, pasteFailed),
      },
    ]);

    if (href !== null) {
      sections.push([
        { label: "링크 열기", run: () => openHref(href) },
        { label: "링크 편집...", run: () => onOpenModal("link") },
        { label: "링크 주소 복사", run: () => void copyHref(href) },
        { label: "링크 해제", run: () => controller.unlink() },
      ]);
    }

    if (inImage) {
      const align = (value: "left" | "center" | "right") => () => controller.updateActiveImage({ align: value });
      const resize = (widthMm: number) => () => controller.updateActiveImage({ widthMm });
      sections.push(
        [{ label: "이미지 크기·캡션 설정...", run: () => onOpenModal("image") }],
        [
          { label: "정렬: 왼쪽", run: align("left") },
          { label: "정렬: 가운데", run: align("center") },
          { label: "정렬: 오른쪽", run: align("right") },
        ],
        [
          { label: "너비: 25% (42mm)", run: resize(42) },
          { label: "너비: 50% (85mm)", run: resize(85) },
          { label: "너비: 100% (170mm)", run: resize(170) },
        ],
      );
    }

    if (activeMenu.kind === "table" || sel.inTable) {
      sections.push(
        [
          { label: "셀 합치기", shortcut: "M", disabled: !sel.canMergeCells, run: () => controller.mergeCells() },
          { label: "셀 나누기", shortcut: "S", disabled: !sel.canSplitCell, run: () => controller.splitCell() },
        ],
        [
          { label: "위에 줄 추가", run: () => controller.addRowBefore() },
          { label: "아래에 줄 추가", run: () => controller.addRowAfter() },
          { label: "왼쪽에 칸 추가", run: () => controller.addColumnBefore() },
          { label: "오른쪽에 칸 추가", run: () => controller.addColumnAfter() },
          { label: "줄 삭제", run: () => controller.deleteRow() },
          { label: "칸 삭제", run: () => controller.deleteColumn() },
        ],
        [
          { label: "표 위에 빈 문단 삽입", run: () => controller.insertParagraphAroundTable("before") },
          { label: "표 아래에 빈 문단 삽입", run: () => controller.insertParagraphAroundTable("after") },
        ],
        BORDER_ITEMS.map(({ preset, label }) => ({ label, run: () => onApplyBorderPreset(preset) })),
        [{ label: "표 삭제", run: () => controller.deleteTable() }],
      );
    }

    if (!inImage) {
      const items: Item[] = [
        { label: "글자 모양...", run: () => onOpenModal("charShape") },
        { label: "문단 모양...", run: () => onOpenModal("paraShape") },
      ];
      if (href === null) items.push({ label: "링크 삽입...", shortcut: "Ctrl+K", run: () => onOpenModal("link") });
      if (hasSelection) items.push({ label: "메모 달기", shortcut: "Ctrl+Alt+M", run: onAddComment });
      items.push({ label: "서식 지우기", run: () => controller.clearFormatting() });
      sections.push(items);
    }
    return sections;
  };

  const tiptapSections = (current: Editor): Item[][] => {
    const chain = () => current.chain().focus();
    const copyOrCut = (command: "copy" | "cut") => {
      current.view.focus();
      document.execCommand(command);
    };
    const paste = async () => {
      try {
        const text = await navigator.clipboard.readText();
        if (current.isDestroyed || !text) return;
        current.view.focus();
        current.view.pasteText(text);
      } catch {
        pasteFailed();
      }
    };

    const copyItem: Item = { label: "복사", shortcut: "Ctrl+C", disabled: !hasSelection, run: () => copyOrCut("copy") };
    const sections: Item[][] = [];

    if (readOnly) {
      sections.push([copyItem, { label: "모두 선택", shortcut: "Ctrl+A", run: () => chain().selectAll().run() }]);
      if (href !== null) {
        sections.push([
          { label: "링크 열기", run: () => openHref(href) },
          { label: "링크 주소 복사", run: () => void copyHref(href) },
        ]);
      }
      return sections;
    }

    const inImage = current.isActive("resizableImage");
    const inTable = current.isActive("table");

    sections.push([
      { label: "잘라내기", shortcut: "Ctrl+X", disabled: !hasSelection, run: () => copyOrCut("cut") },
      copyItem,
      { label: "붙여넣기", shortcut: "Ctrl+V", run: () => void paste() },
      { label: "서식 없이 붙여넣기", shortcut: "Ctrl+Shift+V", run: () => void paste() },
    ]);

    if (href !== null) {
      sections.push([
        { label: "링크 열기", run: () => openHref(href) },
        { label: "링크 편집...", run: () => onOpenModal("link") },
        { label: "링크 주소 복사", run: () => void copyHref(href) },
        { label: "링크 해제", run: () => chain().extendMarkRange("link").unsetLink().run() },
      ]);
    }

    if (inImage) {
      const { widthMm, heightMm } = current.getAttributes("resizableImage");
      const align = (value: string) => () => chain().updateAttributes("resizableImage", { align: value }).run();
      const resize = (next: number) => () =>
        chain()
          .updateAttributes("resizableImage", {
            widthMm: next,
            heightMm: heightMm && widthMm ? Number(((heightMm * next) / widthMm).toFixed(2)) : null,
          })
          .run();
      sections.push(
        [{ label: "이미지 크기·캡션 설정...", run: () => onOpenModal("image") }],
        [
          { label: "정렬: 왼쪽", run: align("left") },
          { label: "정렬: 가운데", run: align("center") },
          { label: "정렬: 오른쪽", run: align("right") },
        ],
        [
          { label: "너비: 작게 (60mm)", run: resize(60) },
          { label: "너비: 표준 (110mm)", run: resize(110) },
          { label: "너비: 가득 (170mm)", run: resize(170) },
        ],
      );
    }

    if (inTable) {
      sections.push(
        [
          { label: "셀 합치기", shortcut: "M", disabled: !current.can().mergeCells(), run: () => chain().mergeCells().run() },
          { label: "셀 나누기", shortcut: "S", disabled: !current.can().splitCell(), run: () => chain().splitCell().run() },
        ],
        [
          { label: "위에 줄 추가", run: () => chain().addRowBefore().run() },
          { label: "아래에 줄 추가", run: () => chain().addRowAfter().run() },
          { label: "왼쪽에 칸 추가", run: () => chain().addColumnBefore().run() },
          { label: "오른쪽에 칸 추가", run: () => chain().addColumnAfter().run() },
          { label: "줄 삭제", run: () => chain().deleteRow().run() },
          { label: "칸 삭제", run: () => chain().deleteColumn().run() },
        ],
        [
          { label: "표 위에 빈 문단 삽입", run: () => insertParagraphAroundTable(current, "before") },
          { label: "표 아래에 빈 문단 삽입", run: () => insertParagraphAroundTable(current, "after") },
        ],
        BORDER_ITEMS.map(({ preset, label }) => ({ label, run: () => onApplyBorderPreset(preset) })),
        [{ label: "표 삭제", run: () => chain().deleteTable().run() }],
      );
    }

    if (!inImage) {
      const items: Item[] = [
        { label: "글자 모양...", run: () => onOpenModal("charShape") },
        { label: "문단 모양...", run: () => onOpenModal("paraShape") },
      ];
      if (href === null) items.push({ label: "링크 삽입...", shortcut: "Ctrl+K", run: () => onOpenModal("link") });
      if (hasSelection) items.push({ label: "메모 달기", shortcut: "Ctrl+Alt+M", run: onAddComment });
      items.push({
        label: "서식 지우기",
        run: () => {
          const next = chain();
          CLEARABLE_MARKS.forEach((mark) => next.unsetMark(mark));
          next.run();
        },
      });
      sections.push(items);
    }
    return sections;
  };

  let sections: Item[][];
  if (htmlController) sections = htmlSections(htmlController);
  else if (editor) sections = tiptapSections(editor);
  else return null;

  return createPortal(
    <>
      {/* Clicks inside the iframe never reach this window; the backdrop catches them. */}
      {htmlController && (
        <div
          aria-hidden
          className="fixed inset-0 z-40 print:hidden"
          onMouseDown={(event) => event.preventDefault()}
          onContextMenu={(event) => {
            event.preventDefault();
            close();
          }}
        />
      )}
      <div
        ref={menuRef}
        role="menu"
        aria-label="편집 메뉴"
        tabIndex={-1}
        onContextMenu={(event) => event.preventDefault()}
        // Keeps the editor selection while using the menu.
        onMouseDown={(event) => event.preventDefault()}
        className="fixed z-50 max-h-[calc(100vh-8px)] w-60 overflow-y-auto rounded-lg border border-slate-200 bg-white py-1 text-xs text-slate-700 shadow-xl outline-none print:hidden dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 [.theme-sepia_&]:border-[#d9ccab] [.theme-sepia_&]:bg-[#f4ecd8] [.theme-sepia_&]:text-[#43342a]"
        style={{ left: activeMenu.x, top: activeMenu.y }}
      >
        {sections.map((items, index) => (
          <div
            key={index}
            role="group"
            className="border-t border-slate-200 py-0.5 first:border-t-0 dark:border-slate-700 [.theme-sepia_&]:border-[#d9ccab]"
          >
            {items.map((item) => (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                disabled={item.disabled}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  close();
                  // Hands the focus back to the iframe before the command runs.
                  htmlController?.focus();
                  item.run();
                }}
                className="flex w-full items-center justify-between gap-4 px-3 py-1 text-left enabled:hover:bg-slate-100 disabled:cursor-default disabled:opacity-40 dark:enabled:hover:bg-slate-700 [.theme-sepia_&]:enabled:hover:bg-[#e9dfc6]"
              >
                <span>{item.label}</span>
                {item.shortcut && <span className="text-[10px] text-slate-400">{item.shortcut}</span>}
              </button>
            ))}
          </div>
        ))}
      </div>
    </>,
    document.body,
  );
}
