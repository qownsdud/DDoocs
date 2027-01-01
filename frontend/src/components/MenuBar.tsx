import type { Editor } from "@tiptap/core";
// Type-only imports: they load the command type augmentations used below.
import type {} from "@tiptap/starter-kit";
import type {} from "@tiptap/extension-link";
import type {} from "@tiptap/extension-subscript";
import type {} from "@tiptap/extension-superscript";
import type {} from "@tiptap/extension-table";
import type {} from "@tiptap/extension-task-list";
import type {} from "@tiptap/extension-underline";
import type {} from "../extensions/CustomNodes";
import type {} from "../extensions/FontStyle";
import type {} from "../extensions/ParagraphStyle";
import { Check } from "lucide-react";
import { useEffect, useReducer, useRef, useState } from "react";
import type { TableBorderPreset } from "../extensions/EnhancedTable";
import { useEditorStore } from "../store/useEditorStore";
import type { HtmlEditorController } from "../types/htmlEditor";

export type MenuModalName =
  | "charShape"
  | "paraShape"
  | "pageSetup"
  | "link"
  | "image"
  | "math"
  | "comment"
  | "wordCount"
  | "versionHistory"
  | "shortcuts"
  | "about";

export interface MenuBarProps {
  editor: Editor | null;
  htmlController?: HtmlEditorController | null;
  onOpenFile: () => void;
  onOpenSaveModal: () => void;
  onSave: () => void;
  onPrint: () => void;
  onOpenModal: (name: MenuModalName) => void;
  onRunCleanup: () => void;
  onOpenTableDialog: () => void;
  onApplyBorderPreset: (preset: TableBorderPreset) => void;
}

interface MenuItem {
  label: string;
  run: () => void;
  shortcut?: string;
  disabled?: boolean;
  checked?: boolean;
}

type MenuEntry = MenuItem | "separator";

interface Menu {
  label: string;
  entries: MenuEntry[];
}

export default function MenuBar({
  editor,
  htmlController = null,
  onOpenFile,
  onOpenSaveModal,
  onSave,
  onPrint,
  onOpenModal,
  onRunCleanup,
  onOpenTableDialog,
  onApplyBorderPreset,
}: MenuBarProps) {
  const store = useEditorStore();
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const rootRef = useRef<HTMLElement>(null);
  const [, refresh] = useReducer((n: number) => n + 1, 0);

  // Keeps checkmarks and enabled states in step with the HTML canvas.
  useEffect(() => (htmlController ? htmlController.subscribe(refresh) : undefined), [htmlController]);

  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpenMenu(null);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpenMenu(null);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [openMenu]);

  const { editorMode, theme, viewLayout, zoom, ribbonCollapsed, leftSidebarOpen, rightSidebarTab } = store;
  const htmlMode = Boolean(htmlController);
  const locked = editorMode === "view" || (!htmlMode && !editor);
  const noTarget = !htmlMode && !editor;
  const htmlState = htmlController?.getSelectionState();
  const inTable = !locked && (htmlState ? htmlState.inTable : !!editor?.isActive("table"));
  const active = (name: string | Record<string, unknown>) =>
    !htmlMode && !!editor && (typeof name === "string" ? editor.isActive(name) : editor.isActive(name));

  const chain = () => editor!.chain().focus();
  /** A menu item that edits the document. */
  const edit = (label: string, run: () => void, extra: Partial<MenuItem> = {}): MenuItem => ({
    label,
    run,
    ...extra,
    disabled: locked || extra.disabled,
  });
  /** An edit supported by both editors. */
  const dualEdit = (
    label: string,
    tiptapRun: () => void,
    htmlRun: (controller: HtmlEditorController) => void,
    extra: Partial<MenuItem> = {},
  ): MenuItem => edit(label, htmlController ? () => htmlRun(htmlController) : tiptapRun, extra);
  const tableEdit = (
    label: string,
    tiptapRun: () => void,
    htmlRun: (controller: HtmlEditorController) => void,
    extra: Partial<MenuItem> = {},
  ): MenuItem => ({
    label,
    run: htmlController ? () => htmlRun(htmlController) : tiptapRun,
    ...extra,
    disabled: !inTable || extra.disabled,
  });
  const borderEdit = (label: string, preset: TableBorderPreset): MenuItem =>
    tableEdit(
      label,
      () => onApplyBorderPreset(preset),
      (html) => html.applyTableBorderPreset(preset),
    );
  const modal = (label: string, name: MenuModalName, shortcut?: string): MenuItem =>
    edit(label, () => onOpenModal(name), { shortcut });

  const adjustLetterSpacing = (delta: number) =>
    dualEdit(
      delta < 0 ? "자간 좁게" : "자간 넓게",
      () => chain().adjustLetterSpacingPct(delta).run(),
      (html) =>
        html.setLetterSpacingPct(Math.min(50, Math.max(-50, html.getSelectionState().letterSpacingPct + delta))),
      { shortcut: delta < 0 ? "Alt+Shift+N" : "Alt+Shift+W" },
    );
  const adjustCharScale = (delta: number) =>
    dualEdit(
      delta < 0 ? "장평 좁게" : "장평 넓게",
      () => chain().adjustCharScalePct(delta).run(),
      (html) => html.setCharScalePct(Math.min(200, Math.max(50, html.getSelectionState().charScalePct + delta))),
      { shortcut: delta < 0 ? "Alt+Shift+J" : "Alt+Shift+K" },
    );
  const pageBreak = () =>
    dualEdit(
      "쪽 나누기",
      () => chain().setPageBreak().run(),
      (html) => html.insertPageBreak(),
      { shortcut: "Ctrl+Enter" },
    );

  const copyOrCut = (command: "copy" | "cut") => {
    if (htmlController) {
      htmlController.exec(command);
      return;
    }
    editor?.commands.focus();
    document.execCommand(command);
  };
  const paste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (htmlController) {
        htmlController.pastePlainText(text);
        return;
      }
      editor?.view.pasteText(text);
      editor?.commands.focus();
    } catch {
      store.showToast("클립보드를 읽을 수 없습니다. Ctrl+V를 사용하세요.", "error");
    }
  };

  const menus: Menu[] = [
    {
      label: "파일",
      entries: [
        { label: "새 문서", run: () => store.createNewTab() },
        { label: "열기...", run: onOpenFile, shortcut: "Ctrl+O" },
        "separator",
        { label: "저장", run: onSave, shortcut: "Ctrl+S" },
        { label: "다른 이름으로 저장...", run: onOpenSaveModal, shortcut: "Ctrl+Shift+S" },
        { label: "현재 버전 저장", run: () => store.saveSnapshot() },
        { label: "버전 기록...", run: () => onOpenModal("versionHistory") },
        "separator",
        modal("편집 용지...", "pageSetup"),
        { label: "인쇄...", run: onPrint, shortcut: "Ctrl+P" },
      ],
    },
    {
      label: "편집",
      entries: [
        dualEdit("실행 취소", () => chain().undo().run(), (html) => html.undo(), {
          shortcut: "Ctrl+Z",
          disabled: htmlController ? !htmlController.canUndo() : false,
        }),
        dualEdit("다시 실행", () => chain().redo().run(), (html) => html.redo(), {
          shortcut: "Ctrl+Y",
          disabled: htmlController ? !htmlController.canRedo() : false,
        }),
        "separator",
        edit("잘라내기", () => copyOrCut("cut"), { shortcut: "Ctrl+X" }),
        { label: "복사", run: () => copyOrCut("copy"), shortcut: "Ctrl+C", disabled: noTarget },
        edit("붙여넣기", () => void paste(), { shortcut: "Ctrl+V" }),
        edit("서식 없이 붙여넣기", () => void paste(), { shortcut: "Ctrl+Shift+V" }),
        {
          label: "모두 선택",
          run: () => (htmlController ? htmlController.exec("selectAll") : chain().selectAll().run()),
          shortcut: "Ctrl+A",
          disabled: noTarget,
        },
        "separator",
        { label: "찾기...", run: () => store.setRightSidebarTab("find"), shortcut: "Ctrl+F" },
        { label: "바꾸기...", run: () => store.setRightSidebarTab("find"), shortcut: "Ctrl+H" },
      ],
    },
    {
      label: "보기",
      entries: [
        { label: "쪽 모양", run: () => store.setViewLayout("paged"), checked: viewLayout === "paged" },
        { label: "페이지 없음", run: () => store.setViewLayout("pageless"), checked: viewLayout === "pageless" },
        "separator",
        { label: "확대", run: () => store.setZoom(zoom + 10), disabled: zoom >= 200 },
        { label: "축소", run: () => store.setZoom(zoom - 10), disabled: zoom <= 50 },
        { label: "100%", run: () => store.setZoom(100), checked: zoom === 100 },
        "separator",
        { label: "리본 메뉴", run: () => store.setRibbonCollapsed(!ribbonCollapsed), checked: !ribbonCollapsed },
        { label: "왼쪽 패널", run: () => store.setLeftSidebarOpen(!leftSidebarOpen), checked: leftSidebarOpen },
        "separator",
        { label: "라이트 테마", run: () => store.setTheme("light"), checked: theme === "light" },
        { label: "다크 테마", run: () => store.setTheme("dark"), checked: theme === "dark" },
        { label: "세피아 테마", run: () => store.setTheme("sepia"), checked: theme === "sepia" },
      ],
    },
    {
      label: "삽입",
      entries: [
        modal("그림...", "image"),
        edit("표...", onOpenTableDialog),
        modal("링크...", "link", "Ctrl+K"),
        modal("수식...", "math"),
        modal("메모", "comment"),
        "separator",
        dualEdit(
          "글상자 (콜아웃)",
          () =>
            chain()
              .insertContent({ type: "calloutBox", content: [{ type: "paragraph" }] })
              .run(),
          (html) => html.insertCallout(),
        ),
        dualEdit(
          "오늘 날짜",
          () =>
            chain()
              .insertContent({
                type: "smartChip",
                attrs: { chipType: "date", text: new Date().toLocaleDateString("ko-KR") },
              })
              .run(),
          (html) => html.insertSmartChip("date", new Date().toLocaleDateString("ko-KR")),
        ),
        dualEdit(
          "구분선",
          () => chain().setHorizontalRule().run(),
          (html) => html.exec("insertHorizontalRule"),
        ),
        pageBreak(),
      ],
    },
    {
      label: "서식",
      entries: [
        modal("글자 모양...", "charShape", "Alt+C"),
        modal("문단 모양...", "paraShape"),
        "separator",
        dualEdit("진하게", () => chain().toggleBold().run(), (html) => html.exec("bold"), {
          shortcut: "Ctrl+B",
          checked: htmlState ? htmlState.bold : active("bold"),
        }),
        dualEdit("기울임", () => chain().toggleItalic().run(), (html) => html.exec("italic"), {
          shortcut: "Ctrl+I",
          checked: htmlState ? htmlState.italic : active("italic"),
        }),
        dualEdit("밑줄", () => chain().toggleUnderline().run(), (html) => html.exec("underline"), {
          shortcut: "Ctrl+U",
          checked: htmlState ? htmlState.underline : active("underline"),
        }),
        dualEdit("취소선", () => chain().toggleStrike().run(), (html) => html.exec("strikeThrough"), {
          checked: htmlState ? htmlState.strikethrough : active("strike"),
        }),
        dualEdit(
          "위 첨자",
          () => chain().unsetSubscript().toggleSuperscript().run(),
          (html) => html.exec("superscript"),
          { checked: htmlState ? htmlState.superscript : active("superscript") },
        ),
        dualEdit(
          "아래 첨자",
          () => chain().unsetSuperscript().toggleSubscript().run(),
          (html) => html.exec("subscript"),
          { checked: htmlState ? htmlState.subscript : active("subscript") },
        ),
        "separator",
        adjustLetterSpacing(-1),
        adjustLetterSpacing(1),
        adjustCharScale(-1),
        adjustCharScale(1),
        "separator",
        dualEdit("왼쪽 정렬", () => chain().setParagraphAlign("left").run(), (html) => html.setAlign("left"), {
          checked: htmlState ? htmlState.align === "left" : active({ align: "left" }),
        }),
        dualEdit("가운데 정렬", () => chain().setParagraphAlign("center").run(), (html) => html.setAlign("center"), {
          checked: htmlState ? htmlState.align === "center" : active({ align: "center" }),
        }),
        dualEdit("오른쪽 정렬", () => chain().setParagraphAlign("right").run(), (html) => html.setAlign("right"), {
          checked: htmlState ? htmlState.align === "right" : active({ align: "right" }),
        }),
        dualEdit("양쪽 정렬", () => chain().setParagraphAlign("justify").run(), (html) => html.setAlign("justify"), {
          checked: htmlState ? htmlState.align === "justify" : active({ align: "justify" }),
        }),
        dualEdit(
          "배분 정렬",
          () => chain().setParagraphAlign("distribute").run(),
          (html) => html.setAlign("distribute"),
          { checked: htmlState ? htmlState.align === "distribute" : active({ align: "distribute" }) },
        ),
        "separator",
        dualEdit(
          "글머리표 목록",
          () => chain().toggleBulletList().run(),
          (html) => html.exec("insertUnorderedList"),
          { checked: htmlState ? htmlState.unorderedList : active("bulletList") },
        ),
        dualEdit(
          "번호 목록",
          () => chain().toggleOrderedList().run(),
          (html) => html.exec("insertOrderedList"),
          { checked: htmlState ? htmlState.orderedList : active("orderedList") },
        ),
        dualEdit("할 일 목록", () => chain().toggleTaskList().run(), (html) => html.toggleTaskList(), {
          checked: htmlState ? htmlState.taskList : active("taskList"),
        }),
        dualEdit(
          "서식 지우기",
          () => chain().unsetAllMarks().run(),
          (html) => html.clearFormatting(),
        ),
      ],
    },
    {
      label: "표",
      entries: [
        edit("표 만들기...", onOpenTableDialog),
        "separator",
        tableEdit("위에 줄 추가", () => chain().addRowBefore().run(), (html) => html.addRowBefore()),
        tableEdit("아래에 줄 추가", () => chain().addRowAfter().run(), (html) => html.addRowAfter()),
        tableEdit("왼쪽에 칸 추가", () => chain().addColumnBefore().run(), (html) => html.addColumnBefore()),
        tableEdit("오른쪽에 칸 추가", () => chain().addColumnAfter().run(), (html) => html.addColumnAfter()),
        "separator",
        tableEdit("줄 삭제", () => chain().deleteRow().run(), (html) => html.deleteRow()),
        tableEdit("칸 삭제", () => chain().deleteColumn().run(), (html) => html.deleteColumn()),
        tableEdit("표 삭제", () => chain().deleteTable().run(), (html) => html.deleteTable()),
        "separator",
        tableEdit("셀 합치기", () => chain().mergeCells().run(), (html) => html.mergeCells(), {
          shortcut: "M",
          disabled: htmlState ? !htmlState.canMergeCells : false,
        }),
        tableEdit("셀 나누기", () => chain().splitCell().run(), (html) => html.splitCell(), {
          shortcut: "S",
          disabled: htmlState ? !htmlState.canSplitCell : false,
        }),
        tableEdit("제목 줄 전환", () => chain().toggleHeaderRow().run(), (html) => html.toggleHeaderRow()),
        "separator",
        borderEdit("테두리: 모두", "all"),
        borderEdit("테두리: 공문서 양식", "gov"),
        borderEdit("테두리: 가로선만", "horizontal"),
        borderEdit("테두리: 바깥쪽만", "outer"),
        borderEdit("테두리: 없음", "none"),
      ],
    },
    {
      label: "쪽",
      entries: [
        modal("편집 용지...", "pageSetup"),
        pageBreak(),
        "separator",
        edit(
          "쪽 번호 표시",
          () => store.updatePageSetup({ showPageNumbers: !store.activeTab.doc.pageSetup.showPageNumbers }),
          { checked: store.activeTab.doc.pageSetup.showPageNumbers },
        ),
        edit(
          "편집 용지 여백 표시",
          () => store.updatePageSetup({ showCropMarks: !store.activeTab.doc.pageSetup.showCropMarks }),
          { checked: store.activeTab.doc.pageSetup.showCropMarks },
        ),
      ],
    },
    {
      label: "검토",
      entries: [
        { label: "편집 모드", run: () => store.setEditorMode("edit"), checked: editorMode === "edit" },
        { label: "제안 모드", run: () => store.setEditorMode("suggest"), checked: editorMode === "suggest" },
        { label: "읽기 모드", run: () => store.setEditorMode("view"), checked: editorMode === "view" },
        "separator",
        modal("새 메모...", "comment"),
        {
          label: "메모 패널",
          run: () => store.setRightSidebarTab(rightSidebarTab === "comments" ? null : "comments"),
          checked: rightSidebarTab === "comments",
        },
        "separator",
        edit("문서 자동 정리", onRunCleanup),
        { label: "글자 수 세기...", run: () => onOpenModal("wordCount") },
      ],
    },
    {
      label: "도움말",
      entries: [
        { label: "단축키 안내", run: () => onOpenModal("shortcuts") },
        { label: "DDoocs Studio 정보", run: () => onOpenModal("about") },
      ],
    },
  ];

  return (
    <nav
      ref={rootRef}
      aria-label="메뉴"
      className="relative z-30 flex h-7 shrink-0 items-center gap-0.5 border-b border-slate-200/80 bg-white px-2 text-xs text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300 print:hidden [.theme-sepia_&]:border-[#d9ccab] [.theme-sepia_&]:bg-[#f4ecd8] [.theme-sepia_&]:text-[#43342a]"
    >
      {menus.map((menu) => {
        const open = openMenu === menu.label;
        return (
          <div key={menu.label} className="relative">
            <button
              type="button"
              aria-haspopup="menu"
              aria-expanded={open}
              // Keeps the editor selection while using the menu.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => setOpenMenu(open ? null : menu.label)}
              onMouseEnter={() => {
                if (openMenu) setOpenMenu(menu.label);
              }}
              className={`rounded px-2.5 py-1 hover:bg-slate-100 dark:hover:bg-slate-800 [.theme-sepia_&]:hover:bg-[#e9dfc6] ${
                open ? "bg-slate-100 dark:bg-slate-800 [.theme-sepia_&]:bg-[#e9dfc6]" : ""
              }`}
            >
              {menu.label}
            </button>
            {open && (
              <div
                role="menu"
                aria-label={menu.label}
                className="absolute left-0 top-full mt-1 max-h-[70vh] w-60 overflow-y-auto rounded-lg border border-slate-200 bg-white py-1 shadow-xl dark:border-slate-700 dark:bg-slate-800 [.theme-sepia_&]:border-[#d9ccab] [.theme-sepia_&]:bg-[#fbf6e9]"
              >
                {menu.entries.map((entry, index) =>
                  entry === "separator" ? (
                    <div
                      key={index}
                      role="separator"
                      className="my-1 border-t border-slate-200 dark:border-slate-700 [.theme-sepia_&]:border-[#d9ccab]"
                    />
                  ) : (
                    <button
                      key={index}
                      type="button"
                      role={entry.checked === undefined ? "menuitem" : "menuitemcheckbox"}
                      aria-checked={entry.checked}
                      disabled={entry.disabled}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        setOpenMenu(null);
                        entry.run();
                      }}
                      className="flex w-full items-center gap-2 px-2 py-1.5 text-left enabled:hover:bg-blue-50 disabled:cursor-default disabled:opacity-40 dark:enabled:hover:bg-slate-700 [.theme-sepia_&]:enabled:hover:bg-[#efe5cc]"
                    >
                      <span className="flex w-4 shrink-0 justify-center">{entry.checked && <Check size={13} />}</span>
                      <span className="flex-1 truncate">{entry.label}</span>
                      {entry.shortcut && (
                        <kbd className="font-sans text-[11px] text-slate-400 dark:text-slate-500">{entry.shortcut}</kbd>
                      )}
                    </button>
                  ),
                )}
              </div>
            )}
          </div>
        );
      })}
    </nav>
  );
}
