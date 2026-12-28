import {
  ChevronDown,
  ChevronUp,
  Coffee,
  FolderOpen,
  Home,
  Moon,
  Plus,
  Printer,
  Save,
  SaveAll,
  Sun,
  X,
} from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useEditorStore, type DocumentTab } from "../store/useEditorStore";
import { FORMAT_LABELS, type DocumentFormat, type EditorMode, type EditorTheme } from "../types/document";

export interface TitleBarProps {
  onOpenFile: () => void;
  onSave: () => void;
  onOpenSaveModal: () => void;
  onPrint: () => void;
}

const UNTITLED = "제목 없는 문서";

const MODE_LABELS: Record<EditorMode, string> = {
  edit: "편집",
  suggest: "제안",
  view: "읽기",
};

const MODE_CLASSES: Record<EditorMode, string> = {
  edit: "text-blue-700 bg-blue-50 border-blue-200 dark:bg-blue-950/60 dark:text-blue-300 dark:border-blue-800",
  suggest:
    "text-emerald-700 bg-emerald-50 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800",
  view: "text-slate-600 bg-slate-100 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700",
};

const THEMES: Record<EditorTheme, { label: string; next: EditorTheme; icon: typeof Sun }> = {
  light: { label: "라이트", next: "dark", icon: Sun },
  dark: { label: "다크", next: "sepia", icon: Moon },
  sepia: { label: "세피아", next: "light", icon: Coffee },
};

function FormatDot({ format }: { format: DocumentFormat }) {
  const meta = FORMAT_LABELS[format];
  return (
    <span
      className={`shrink-0 rounded px-1 py-0.5 text-[9px] font-bold leading-none tracking-wide ${meta.badgeClass}`}
      title={meta.description}
    >
      {meta.label}
    </span>
  );
}

function ActionButton({
  title,
  onClick,
  children,
  className = "",
}: {
  title: string;
  onClick: () => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <button
      type="button"
      title={title}
      aria-label={title}
      onClick={onClick}
      className={`inline-flex h-7 items-center justify-center gap-1 rounded-md px-1.5 text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-white [.theme-sepia_&]:text-[#5b4636] [.theme-sepia_&]:hover:bg-[#e9dfc6] ${className}`}
    >
      {children}
    </button>
  );
}

export default function TitleBar({ onOpenFile, onSave, onOpenSaveModal, onPrint }: TitleBarProps) {
  const {
    tabs,
    activeTabId,
    activeTab,
    editorMode,
    theme,
    ribbonCollapsed,
    goToLobby,
    createNewTab,
    setActiveTab,
    closeTab,
    updateTitle,
    setEditorMode,
    setTheme,
    setRibbonCollapsed,
  } = useEditorStore();

  const [editingTitle, setEditingTitle] = useState(false);
  const activeTabRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    activeTabRef.current?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [activeTabId, tabs.length]);

  useEffect(() => {
    if (editingTitle) inputRef.current?.select();
  }, [editingTitle]);

  const requestClose = (tab: DocumentTab) => {
    const title = tab.doc.metadata.title || UNTITLED;
    if (tab.dirty && !window.confirm(`'${title}' 문서에 저장하지 않은 변경 사항이 있습니다. 닫을까요?`)) return;
    closeTab(tab.id);
  };

  const themeMeta = THEMES[theme];
  const ThemeIcon = themeMeta.icon;

  return (
    <header className="flex h-11 shrink-0 items-center gap-2 border-b border-slate-200/80 bg-[#f8fafc] px-2.5 text-slate-800 dark:border-slate-800 dark:bg-slate-950 dark:text-slate-100 print:hidden [.theme-sepia_&]:border-[#d9ccab] [.theme-sepia_&]:bg-[#efe5ce] [.theme-sepia_&]:text-[#43342a]">
      {/* Home / Lobby Button */}
      <button
        type="button"
        onClick={goToLobby}
        title="로비 화면으로 돌아가기"
        className="flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-semibold text-slate-700 transition-colors hover:bg-white hover:text-blue-600 hover:shadow-sm dark:text-slate-200 dark:hover:bg-slate-800 dark:hover:text-blue-400 [.theme-sepia_&]:hover:bg-[#fbf6e9]"
      >
        <span className="flex h-5 w-5 items-center justify-center rounded bg-blue-600 text-white">
          <Home size={11} strokeWidth={2.4} />
        </span>
        <span className="hidden sm:inline tracking-tight">DDoocs</span>
      </button>

      <span className="h-4 w-px bg-slate-200 dark:bg-slate-800 shrink-0" aria-hidden />

      {/* Clean Browser-Style Document Tabs (Active tab title editable on double-click) */}
      <div className="flex min-w-0 flex-1 items-center gap-1">
        <div
          role="tablist"
          aria-label="열린 문서"
          className="flex min-w-0 items-center gap-1 overflow-x-auto py-0.5 [scrollbar-width:none]"
        >
          {tabs.map((tab) => {
            const active = tab.id === activeTabId;
            const title = tab.doc.metadata.title || UNTITLED;
            return (
              <div
                key={tab.id}
                ref={active ? activeTabRef : undefined}
                onMouseDown={(event) => {
                  if (event.button === 1) event.preventDefault();
                }}
                onAuxClick={(event) => {
                  if (event.button === 1) requestClose(tab);
                }}
                className={`group flex h-8 max-w-[260px] shrink-0 items-center gap-1.5 rounded-lg border pr-1 text-xs transition-all ${
                  active
                    ? "border-slate-200/90 bg-white text-slate-900 shadow-[0_1px_2px_rgba(15,23,42,0.06)] font-medium dark:border-slate-700 dark:bg-slate-900 dark:text-white [.theme-sepia_&]:border-[#d3c29c] [.theme-sepia_&]:bg-[#fbf6e9]"
                    : "border-transparent text-slate-500 hover:bg-slate-200/50 hover:text-slate-700 dark:text-slate-400 dark:hover:bg-slate-800/70 [.theme-sepia_&]:hover:bg-[#e5d9bc]"
                }`}
              >
                {active && editingTitle && editorMode !== "view" ? (
                  <div className="flex items-center gap-1.5 pl-2">
                    <FormatDot format={tab.currentFormat} />
                    <input
                      ref={inputRef}
                      value={tab.doc.metadata.title}
                      onChange={(e) => updateTitle(e.target.value, tab.id)}
                      onBlur={() => {
                        if (!tab.doc.metadata.title.trim()) updateTitle(UNTITLED, tab.id);
                        setEditingTitle(false);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                          e.currentTarget.blur();
                        } else if (e.key === "Escape") {
                          setEditingTitle(false);
                        }
                      }}
                      aria-label="문서 제목"
                      className="w-40 rounded border border-blue-400 bg-transparent px-1 py-0.5 text-xs font-medium outline-none"
                    />
                  </div>
                ) : (
                  <button
                    type="button"
                    role="tab"
                    aria-selected={active}
                    title={`${tab.workspacePath || title} (더블클릭하여 제목 변경)`}
                    onClick={() => setActiveTab(tab.id)}
                    onDoubleClick={() => {
                      if (editorMode !== "view") {
                        setActiveTab(tab.id);
                        setEditingTitle(true);
                      }
                    }}
                    className="flex h-full min-w-0 items-center gap-1.5 pl-2.5"
                  >
                    <FormatDot format={tab.currentFormat} />
                    <span className="truncate max-w-[175px]">{title}</span>
                    {tab.dirty ? (
                      <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full bg-amber-500"
                        title="저장되지 않은 변경 사항"
                      />
                    ) : null}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => requestClose(tab)}
                  aria-label={`${title} 탭 닫기`}
                  className="rounded p-0.5 text-slate-400 opacity-60 transition-opacity hover:bg-slate-200/80 hover:text-slate-700 hover:opacity-100 dark:hover:bg-slate-700 dark:hover:text-slate-200"
                >
                  <X size={12} />
                </button>
              </div>
            );
          })}
        </div>
        <ActionButton title="새 문서 탭 (Ctrl+N)" onClick={() => createNewTab()}>
          <Plus size={15} />
        </ActionButton>
      </div>

      {/* Right Utility Actions */}
      <div className="flex shrink-0 items-center gap-0.5">
        <span className="mr-1.5 hidden xl:inline text-[11px] text-slate-400 tabular-nums">
          {activeTab.dirty ? "미저장" : "저장됨"}
        </span>
        <ActionButton title="열기 (Ctrl+O)" onClick={onOpenFile}>
          <FolderOpen size={15} />
        </ActionButton>
        <ActionButton title={`${FORMAT_LABELS[activeTab.currentFormat].label}로 저장 (Ctrl+S)`} onClick={onSave}>
          <Save size={15} />
        </ActionButton>
        <ActionButton title="다른 이름으로 저장 / 내보내기 (Ctrl+Shift+S)" onClick={onOpenSaveModal}>
          <SaveAll size={15} />
        </ActionButton>
        <ActionButton title="인쇄 (Ctrl+P)" onClick={onPrint}>
          <Printer size={15} />
        </ActionButton>
        <span className="mx-1 h-4 w-px bg-slate-200 dark:bg-slate-800" aria-hidden />
        <select
          value={editorMode}
          onChange={(event) => setEditorMode(event.target.value as EditorMode)}
          aria-label="편집 상태"
          className={`h-7 cursor-pointer rounded-md border px-2 text-[11px] font-semibold outline-none transition-colors ${MODE_CLASSES[editorMode]}`}
        >
          {(Object.keys(MODE_LABELS) as EditorMode[]).map((mode) => (
            <option key={mode} value={mode}>
              {MODE_LABELS[mode]}
            </option>
          ))}
        </select>
        <ActionButton title={`화면 테마: ${themeMeta.label}`} onClick={() => setTheme(themeMeta.next)}>
          <ThemeIcon size={15} />
        </ActionButton>
        <ActionButton
          title={ribbonCollapsed ? "리본 펼치기" : "리본 접기"}
          onClick={() => setRibbonCollapsed(!ribbonCollapsed)}
        >
          {ribbonCollapsed ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
        </ActionButton>
      </div>
    </header>
  );
}
