import type { Editor } from "@tiptap/core";
import { FileText, FolderOpen, LayoutTemplate, ListTree, PanelLeftClose, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useReducer, useState } from "react";
import { extractOutline } from "../ast/converter";
import { useEditorStore, type LeftSidebarTab, type WorkspaceFile } from "../store/useEditorStore";
import { DOCUMENT_TEMPLATES } from "../templates/presets";
import { FORMAT_LABELS, type DocumentFormat } from "../types/document";
import type { HtmlEditorController } from "../types/htmlEditor";

export interface LeftSidebarProps {
  editor: Editor | null;
  htmlController?: HtmlEditorController | null;
}

const TABS = [
  { key: "outline", label: "개요", Icon: ListTree },
  { key: "templates", label: "템플릿", Icon: LayoutTemplate },
  { key: "files", label: "파일", Icon: FolderOpen },
] as const satisfies ReadonlyArray<{ key: LeftSidebarTab; label: string; Icon: typeof ListTree }>;

const HOVER = "hover:bg-slate-100 dark:hover:bg-slate-800 [.theme-sepia_&]:hover:bg-[#e9dfc6]";
const CARD =
  "rounded-lg border border-slate-200/80 bg-white transition-all hover:border-blue-300 hover:shadow-xs dark:bg-slate-900/60 dark:border-slate-800 dark:hover:border-blue-600 [.theme-sepia_&]:border-[#d9ccab] [.theme-sepia_&]:bg-[#fbf6e9]";
const EMPTY = "px-2 py-6 text-center text-xs text-slate-400";

function HtmlOutline({ htmlController }: { htmlController: HtmlEditorController }) {
  const [, refresh] = useReducer((x: number) => x + 1, 0);

  useEffect(() => {
    refresh();
    return htmlController.subscribe(refresh);
  }, [htmlController]);

  const headings = htmlController.getMetrics().headings;

  if (!headings.length) return <p className={EMPTY}>제목(H1~H4)이 없습니다.</p>;

  return (
    <ul className="space-y-0.5">
      {headings.map((item) => (
        <li key={item.index}>
          <button
            type="button"
            title={item.text}
            onClick={() => htmlController.scrollToHeading(item.index)}
            className={`block w-full truncate rounded py-1 pr-2 text-left text-xs ${HOVER} ${
              item.level === 1 ? "font-semibold" : ""
            }`}
            style={{ paddingLeft: 8 + (item.level - 1) * 14 }}
          >
            {item.text || "(제목 없음)"}
          </button>
        </li>
      ))}
    </ul>
  );
}

function Outline({ editor }: Pick<LeftSidebarProps, "editor">) {
  const [, rerender] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    if (!editor) return;
    editor.on("transaction", rerender);
    return () => {
      editor.off("transaction", rerender);
    };
  }, [editor]);

  const doc = editor?.state.doc;
  const items = useMemo(
    () => (editor && doc ? extractOutline(editor.getJSON()).filter((item) => item.level <= 4) : []),
    [editor, doc],
  );

  if (!items.length) return <p className={EMPTY}>제목(H1~H4)을 추가하면 목차가 표시됩니다.</p>;

  return (
    <ul className="space-y-0.5">
      {items.map((item) => (
        <li key={`${item.id}-${item.pos}`}>
          <button
            type="button"
            title={item.text}
            onClick={() => editor?.chain().focus().setTextSelection(item.pos + 1).scrollIntoView().run()}
            className={`block w-full truncate rounded py-1 pr-2 text-left text-xs ${HOVER} ${
              item.level === 1 ? "font-semibold" : ""
            }`}
            style={{ paddingLeft: 8 + (item.level - 1) * 14 }}
          >
            {item.text || "(제목 없음)"}
          </button>
        </li>
      ))}
    </ul>
  );
}

function Templates() {
  const { openTemplate } = useEditorStore();
  return (
    <ul className="space-y-2">
      {DOCUMENT_TEMPLATES.map((tpl) => (
        <li key={tpl.id}>
          <button type="button" onClick={() => openTemplate(tpl.id)} className={`block w-full p-2.5 text-left ${CARD} ${HOVER}`}>
            <span className="rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-medium text-blue-700 dark:bg-blue-900/60 dark:text-blue-200 [.theme-sepia_&]:bg-[#e3d3a8] [.theme-sepia_&]:text-[#5b3a12]">
              {tpl.category}
            </span>
            <span className="mt-1.5 block text-xs font-semibold text-slate-800 dark:text-slate-100">{tpl.name}</span>
            <span className="mt-0.5 block text-[11px] leading-relaxed text-slate-500 line-clamp-2 [word-break:keep-all] dark:text-slate-400">
              {tpl.description}
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function Files() {
  const { fetchWorkspaceFiles, openWorkspaceFile } = useEditorStore();
  const [files, setFiles] = useState<WorkspaceFile[]>([]);
  const [filter, setFilter] = useState<DocumentFormat | "all">("all");
  const [loading, setLoading] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      setFiles(await fetchWorkspaceFiles());
    } catch {
      // The store has already shown an error toast.
    } finally {
      setLoading(false);
    }
  }, [fetchWorkspaceFiles]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const open = async (path: string) => {
    setOpening(path);
    try {
      await openWorkspaceFile(path);
    } catch {
      // The store has already shown an error toast.
    } finally {
      setOpening(null);
    }
  };

  const visible = filter === "all" ? files : files.filter((file) => file.format === filter);

  return (
    <div className="space-y-2">
      <div className="flex items-center gap-1">
        <select
          aria-label="포맷 필터"
          value={filter}
          onChange={(event) => setFilter(event.target.value as DocumentFormat | "all")}
          className={`h-7 min-w-0 flex-1 bg-white px-1 text-xs outline-none dark:bg-slate-800 ${CARD}`}
        >
          <option value="all">모든 포맷</option>
          {Object.entries(FORMAT_LABELS).map(([key, meta]) => (
            <option key={key} value={key}>
              {meta.label}
            </option>
          ))}
        </select>
        <button
          type="button"
          title="새로고침"
          aria-label="새로고침"
          disabled={loading}
          onClick={() => void refresh()}
          className={`inline-flex h-7 w-7 items-center justify-center rounded disabled:opacity-40 ${HOVER}`}
        >
          <RefreshCw size={14} className={loading ? "animate-spin" : ""} />
        </button>
      </div>

      {!visible.length && <p className={EMPTY}>{loading ? "불러오는 중..." : "파일이 없습니다."}</p>}

      <ul className="space-y-0.5">
        {visible.map((file) => (
          <li key={file.path}>
            <button
              type="button"
              title={file.path}
              disabled={opening !== null}
              onClick={() => void open(file.path)}
              className={`flex w-full items-start gap-2 rounded px-2 py-1.5 text-left disabled:opacity-50 ${HOVER}`}
            >
              <FileText size={14} className="mt-0.5 shrink-0 text-slate-400" />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-xs">{file.name}</span>
                <span className="block text-[10px] text-slate-400">
                  {formatSize(file.size)} · {new Date(file.modifiedAt).toLocaleDateString("ko-KR")}
                </span>
              </span>
              <span className={`shrink-0 rounded px-1 text-[9px] font-semibold ${FORMAT_LABELS[file.format]?.badgeClass ?? ""}`}>
                {FORMAT_LABELS[file.format]?.label ?? file.format}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export default function LeftSidebar({ editor, htmlController = null }: LeftSidebarProps) {
  const { leftSidebarOpen, leftSidebarTab, setLeftSidebarTab, setLeftSidebarOpen } = useEditorStore();
  if (!leftSidebarOpen) return null;

  return (
    <aside
      aria-label="왼쪽 패널"
      className="flex min-h-0 w-[236px] shrink-0 flex-col border-r border-slate-200/80 bg-[#fcfcfd] text-slate-700 print:hidden dark:border-slate-800 dark:bg-slate-900 dark:text-slate-200 [.theme-sepia_&]:border-[#d9ccab] [.theme-sepia_&]:bg-[#f4ecd8] [.theme-sepia_&]:text-[#43342a]"
    >
      <div className="flex items-center gap-1 border-b border-slate-200/80 px-1.5 dark:border-slate-800 [.theme-sepia_&]:border-[#d9ccab]">
        <div role="tablist" className="flex min-w-0 flex-1">
          {TABS.map(({ key, label, Icon }) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={leftSidebarTab === key}
              onClick={() => setLeftSidebarTab(key)}
              className={`flex min-w-0 flex-1 items-center justify-center gap-1 border-b-2 py-2 text-[11px] whitespace-nowrap ${
                leftSidebarTab === key
                  ? "border-blue-600 font-semibold text-blue-700 dark:text-blue-300 [.theme-sepia_&]:border-[#8a5a1f] [.theme-sepia_&]:text-[#5b3a12]"
                  : "border-transparent text-slate-500 hover:text-slate-800 dark:text-slate-400"
              }`}
            >
              <Icon size={12} className="shrink-0" />
              {label}
            </button>
          ))}
        </div>
        <button
          type="button"
          title="패널 접기"
          aria-label="패널 접기"
          onClick={() => setLeftSidebarOpen(false)}
          className={`shrink-0 rounded p-1 text-slate-400 hover:text-slate-700 ${HOVER}`}
        >
          <PanelLeftClose size={13} />
        </button>
      </div>
      <div role="tabpanel" className="min-h-0 flex-1 overflow-y-auto p-2">
        {leftSidebarTab === "outline" &&
          (htmlController ? <HtmlOutline htmlController={htmlController} /> : <Outline editor={editor} />)}
        {leftSidebarTab === "templates" && <Templates />}
        {leftSidebarTab === "files" && <Files />}
      </div>
    </aside>
  );
}
