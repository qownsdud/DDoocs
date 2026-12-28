import {
  ArrowRight,
  Clock,
  FilePlus2,
  FileText,
  FolderOpen,
  Home,
  LayoutGrid,
  List,
  Moon,
  Plus,
  Search,
  Star,
  Sun,
  Trash2,
  Upload,
  BookOpen,
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useEditorStore, type WorkspaceFile } from "../store/useEditorStore";
import { DOCUMENT_TEMPLATES, type DocumentTemplate } from "../templates/presets";
import {
  FORMAT_LABELS,
  type DocumentFormat,
  type EditorTheme,
  type RecentDocEntry,
} from "../types/document";

type LobbySection = "home" | "templates" | "files";
type RecentFilter = "all" | "pinned";
type FormatFilter = "all" | DocumentFormat;

interface LobbyScreenProps {
  onOpenFile: () => void;
}

const NEXT_THEME: Record<EditorTheme, EditorTheme> = {
  light: "dark",
  dark: "sepia",
  sepia: "light",
};

const THEME_LABEL: Record<EditorTheme, string> = {
  light: "라이트",
  dark: "다크",
  sepia: "세피아",
};

function formatRelativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();
  const min = Math.floor(diffMs / 60000);
  if (Number.isNaN(min) || min < 1) return "방금 전";
  if (min < 60) return `${min}분 전`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}시간 전`;
  const day = Math.floor(hr / 24);
  if (day < 7) return `${day}일 전`;
  return new Date(iso).toLocaleDateString("ko-KR", { month: "short", day: "numeric" });
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** Crisp A4 miniature thumbnail tailored to each Korean document template. */
function TemplateThumbnail({ id }: { id: string }) {
  const frame =
    "relative w-full aspect-[210/260] rounded-lg border border-slate-200/90 bg-white overflow-hidden shadow-[0_1px_2px_rgba(15,23,42,0.04)] transition-all duration-200 group-hover:border-blue-400 group-hover:shadow-[0_8px_20px_rgba(37,99,235,0.10)] group-hover:-translate-y-0.5 dark:bg-slate-900 dark:border-slate-700/80 dark:group-hover:border-blue-500";

  if (id === "blank") {
    return (
      <div className={frame}>
        <div className="absolute inset-0 flex items-center justify-center">
          <div className="flex h-10 w-10 items-center justify-center rounded-full bg-blue-50 text-blue-600 transition-transform duration-200 group-hover:scale-110 dark:bg-blue-950/60 dark:text-blue-400">
            <Plus className="h-5 w-5" strokeWidth={2.2} />
          </div>
        </div>
        <div className="absolute left-2.5 top-2.5 h-2 w-2 border-l border-t border-slate-300 dark:border-slate-600" />
        <div className="absolute right-2.5 top-2.5 h-2 w-2 border-r border-t border-slate-300 dark:border-slate-600" />
        <div className="absolute bottom-2.5 left-2.5 h-2 w-2 border-b border-l border-slate-300 dark:border-slate-600" />
        <div className="absolute bottom-2.5 right-2.5 h-2 w-2 border-b border-r border-slate-300 dark:border-slate-600" />
      </div>
    );
  }

  if (id === "gov_notice") {
    return (
      <div className={`${frame} p-3.5 flex flex-col gap-2`}>
        <div className="h-1 w-full bg-blue-700 rounded-full" />
        <div className="mx-auto h-2 w-3/4 rounded-sm bg-slate-800 dark:bg-slate-200" />
        <div className="border-y border-blue-600/70 py-1.5 flex flex-col gap-1">
          <div className="flex gap-1.5">
            <div className="h-1.5 w-6 rounded-sm bg-slate-300 dark:bg-slate-600" />
            <div className="h-1.5 flex-1 rounded-sm bg-slate-200 dark:bg-slate-700" />
          </div>
          <div className="flex gap-1.5">
            <div className="h-1.5 w-6 rounded-sm bg-slate-300 dark:bg-slate-600" />
            <div className="h-1.5 w-4/5 rounded-sm bg-slate-400 dark:bg-slate-500" />
          </div>
        </div>
        <div className="flex flex-col gap-1.5 pt-1">
          <div className="h-1.5 w-full rounded-sm bg-slate-200 dark:bg-slate-700" />
          <div className="h-1.5 w-11/12 rounded-sm bg-slate-200 dark:bg-slate-700" />
          <div className="h-1.5 w-4/5 rounded-sm bg-slate-200 dark:bg-slate-700" />
          <div className="h-1.5 w-3/4 rounded-sm bg-slate-200 dark:bg-slate-700" />
        </div>
        <div className="mt-auto grid grid-cols-3 gap-0.5 border border-slate-200 p-0.5 dark:border-slate-700">
          <div className="h-4 bg-slate-50 dark:bg-slate-800" />
          <div className="h-4 bg-slate-50 dark:bg-slate-800" />
          <div className="h-4 bg-slate-50 dark:bg-slate-800" />
        </div>
      </div>
    );
  }

  if (id === "weekly_report") {
    return (
      <div className={`${frame} p-3.5 flex flex-col gap-2`}>
        <div className="flex items-center justify-between">
          <div className="h-2.5 w-1/2 rounded-sm bg-slate-800 dark:bg-slate-200" />
          <div className="h-2.5 w-8 rounded-full bg-blue-100 dark:bg-blue-900/60" />
        </div>
        <div className="rounded bg-blue-50/90 border-l-2 border-blue-500 p-1.5 flex flex-col gap-1 dark:bg-blue-950/40">
          <div className="h-1.5 w-full rounded-sm bg-blue-200 dark:bg-blue-800" />
          <div className="h-1.5 w-3/4 rounded-sm bg-blue-200 dark:bg-blue-800" />
        </div>
        <div className="border border-slate-200 rounded overflow-hidden dark:border-slate-700">
          <div className="h-3 bg-slate-100 dark:bg-slate-800" />
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            <div className="flex items-center justify-between px-1.5 py-1">
              <div className="h-1.5 w-1/2 rounded-sm bg-slate-300 dark:bg-slate-600" />
              <div className="h-2 w-5 rounded-full bg-emerald-100 dark:bg-emerald-900/60" />
            </div>
            <div className="flex items-center justify-between px-1.5 py-1">
              <div className="h-1.5 w-2/5 rounded-sm bg-slate-300 dark:bg-slate-600" />
              <div className="h-2 w-5 rounded-full bg-amber-100 dark:bg-amber-900/60" />
            </div>
          </div>
        </div>
        <div className="flex flex-col gap-1 pt-0.5">
          {[0, 1, 2].map((i) => (
            <div key={i} className="flex items-center gap-1.5">
              <div className="h-2 w-2 rounded-[2px] border border-slate-300 dark:border-slate-600" />
              <div className="h-1.5 flex-1 rounded-sm bg-slate-200 dark:bg-slate-700" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (id === "meeting_minutes") {
    return (
      <div className={`${frame} p-3.5 flex flex-col gap-2`}>
        <div className="h-2.5 w-3/5 rounded-sm bg-slate-800 dark:bg-slate-200" />
        <div className="grid grid-cols-2 gap-1 border border-slate-200 rounded p-1.5 bg-slate-50/70 dark:bg-slate-800/60 dark:border-slate-700">
          <div className="h-1.5 w-3/4 rounded-sm bg-slate-300 dark:bg-slate-600" />
          <div className="h-1.5 w-4/5 rounded-sm bg-slate-300 dark:bg-slate-600" />
          <div className="h-1.5 w-2/3 rounded-sm bg-slate-300 dark:bg-slate-600" />
          <div className="h-1.5 w-3/5 rounded-sm bg-slate-300 dark:bg-slate-600" />
        </div>
        <div className="h-1.5 w-1/3 rounded-sm bg-blue-600/80 mt-0.5" />
        <div className="flex flex-col gap-1">
          <div className="h-1.5 w-full rounded-sm bg-slate-200 dark:bg-slate-700" />
          <div className="h-1.5 w-10/12 rounded-sm bg-slate-200 dark:bg-slate-700" />
        </div>
        <div className="h-1.5 w-2/5 rounded-sm bg-blue-600/80 mt-0.5" />
        <div className="flex flex-col gap-1">
          <div className="h-1.5 w-11/12 rounded-sm bg-slate-200 dark:bg-slate-700" />
          <div className="h-1.5 w-4/5 rounded-sm bg-slate-200 dark:bg-slate-700" />
        </div>
      </div>
    );
  }

  if (id === "academic_paper") {
    return (
      <div className={`${frame} p-3.5 flex flex-col gap-2`}>
        <div className="mx-auto h-2 w-4/5 rounded-sm bg-slate-800 dark:bg-slate-200" />
        <div className="mx-auto h-1 w-1/3 rounded-sm bg-slate-400 dark:bg-slate-500" />
        <div className="rounded bg-slate-50 border border-slate-200 p-1.5 flex flex-col gap-1 dark:bg-slate-800/70 dark:border-slate-700">
          <div className="h-1 w-full rounded-sm bg-slate-300 dark:bg-slate-600" />
          <div className="h-1 w-5/6 rounded-sm bg-slate-300 dark:bg-slate-600" />
        </div>
        <div className="grid grid-cols-2 gap-2 flex-1 pt-0.5">
          {[0, 1].map((col) => (
            <div key={col} className="flex flex-col gap-1">
              <div className="h-1.5 w-2/3 rounded-sm bg-slate-500 dark:bg-slate-400" />
              <div className="h-1 w-full rounded-sm bg-slate-200 dark:bg-slate-700" />
              <div className="h-1 w-11/12 rounded-sm bg-slate-200 dark:bg-slate-700" />
              <div className="h-1 w-4/5 rounded-sm bg-slate-200 dark:bg-slate-700" />
              <div className="h-1 w-full rounded-sm bg-slate-200 dark:bg-slate-700" />
              {col === 1 && (
                <div className="my-0.5 h-3.5 rounded bg-slate-100 border border-slate-200 flex items-center justify-center text-[7px] font-serif text-slate-500 dark:bg-slate-800 dark:border-slate-700">
                  E=mc²
                </div>
              )}
              <div className="h-1 w-5/6 rounded-sm bg-slate-200 dark:bg-slate-700" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  return (
    <div className={`${frame} p-3.5 flex flex-col gap-2`}>
      <div className="flex items-center gap-2 border-b border-slate-200 pb-2 dark:border-slate-700">
        <div className="h-6 w-6 rounded-full bg-slate-200 dark:bg-slate-700 shrink-0" />
        <div className="flex flex-col gap-1 flex-1">
          <div className="h-2 w-2/3 rounded-sm bg-slate-800 dark:bg-slate-200" />
          <div className="h-1 w-1/2 rounded-sm bg-slate-400 dark:bg-slate-500" />
        </div>
      </div>
      <div className="flex flex-col gap-1">
        <div className="h-1.5 w-1/3 rounded-sm bg-blue-600/80" />
        <div className="h-1.5 w-full rounded-sm bg-slate-200 dark:bg-slate-700" />
        <div className="h-1.5 w-5/6 rounded-sm bg-slate-200 dark:bg-slate-700" />
      </div>
      <div className="flex flex-col gap-1 pt-0.5">
        <div className="h-1.5 w-1/3 rounded-sm bg-blue-600/80" />
        <div className="grid grid-cols-3 gap-1">
          <div className="h-3 rounded-sm bg-slate-100 dark:bg-slate-800" />
          <div className="col-span-2 h-3 rounded-sm bg-slate-50 dark:bg-slate-800/60" />
        </div>
        <div className="grid grid-cols-3 gap-1">
          <div className="h-3 rounded-sm bg-slate-100 dark:bg-slate-800" />
          <div className="col-span-2 h-3 rounded-sm bg-slate-50 dark:bg-slate-800/60" />
        </div>
      </div>
    </div>
  );
}

const FORMAT_PILLS: Array<{ value: FormatFilter; label: string }> = [
  { value: "all", label: "전체" },
  { value: "hwpx", label: "HWPX" },
  { value: "hwp", label: "HWP" },
  { value: "docx", label: "DOCX" },
  { value: "doc", label: "DOC" },
  { value: "pdf", label: "PDF" },
  { value: "html", label: "HTML" },
];

export function LobbyScreen({ onOpenFile }: LobbyScreenProps) {
  const {
    tabs,
    recentDocs,
    theme,
    setTheme,
    openTemplate,
    createNewTab,
    goToEditor,
    openRecentDoc,
    togglePinRecent,
    removeRecent,
    fetchWorkspaceFiles,
    openWorkspaceFile,
  } = useEditorStore();

  const [section, setSection] = useState<LobbySection>("home");
  const [query, setQuery] = useState("");
  const [recentFilter, setRecentFilter] = useState<RecentFilter>("all");
  const [formatFilter, setFormatFilter] = useState<FormatFilter>("all");
  const [viewMode, setViewMode] = useState<"list" | "grid">("list");
  const [workspaceFiles, setWorkspaceFiles] = useState<WorkspaceFile[]>([]);
  const [filesLoading, setFilesLoading] = useState(false);

  useEffect(() => {
    if (section !== "files" && section !== "home") return;
    let alive = true;
    setFilesLoading(true);
    fetchWorkspaceFiles()
      .then((list) => {
        if (alive) setWorkspaceFiles(list);
      })
      .catch(() => {
        // Toast already shown by store.
      })
      .finally(() => {
        if (alive) setFilesLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [section, fetchWorkspaceFiles]);

  const normalizedQuery = query.trim().toLowerCase();

  const filteredRecents = useMemo(() => {
    return recentDocs
      .filter((doc) => {
        if (recentFilter === "pinned" && !doc.pinned) return false;
        if (formatFilter !== "all" && doc.format !== formatFilter) return false;
        if (!normalizedQuery) return true;
        return (
          doc.title.toLowerCase().includes(normalizedQuery) ||
          (doc.path ?? "").toLowerCase().includes(normalizedQuery)
        );
      })
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt));
  }, [recentDocs, recentFilter, formatFilter, normalizedQuery]);

  const filteredWorkspaceFiles = useMemo(() => {
    return workspaceFiles.filter((file) => {
      if (formatFilter !== "all" && file.format !== formatFilter) return false;
      if (!normalizedQuery) return true;
      return (
        file.name.toLowerCase().includes(normalizedQuery) ||
        file.path.toLowerCase().includes(normalizedQuery)
      );
    });
  }, [workspaceFiles, formatFilter, normalizedQuery]);

  const visibleTemplates: DocumentTemplate[] = useMemo(() => {
    if (!normalizedQuery || section === "home") return DOCUMENT_TEMPLATES;
    return DOCUMENT_TEMPLATES.filter(
      (t) =>
        t.name.toLowerCase().includes(normalizedQuery) ||
        t.description.toLowerCase().includes(normalizedQuery) ||
        t.category.toLowerCase().includes(normalizedQuery),
    );
  }, [normalizedQuery, section]);

  const renderRecentRow = (entry: RecentDocEntry) => {
    const meta = FORMAT_LABELS[entry.format] ?? FORMAT_LABELS.html;
    if (viewMode === "grid") {
      return (
        <div
          key={entry.id}
          role="button"
          tabIndex={0}
          onClick={() => void openRecentDoc(entry)}
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              e.preventDefault();
              void openRecentDoc(entry);
            }
          }}
          className="group relative flex flex-col justify-between rounded-xl border border-slate-200/90 bg-white p-4 text-left transition-all duration-150 hover:border-blue-300 hover:shadow-sm cursor-pointer dark:bg-slate-900 dark:border-slate-800 dark:hover:border-blue-600"
        >
          <div className="flex items-start justify-between gap-2">
            <span className={`inline-flex items-center rounded-md px-2 py-0.5 text-[11px] font-semibold ${meta.badgeClass}`}>
              {meta.label}
            </span>
            <div className="flex items-center gap-0.5 opacity-80 group-hover:opacity-100">
              <button
                type="button"
                aria-label={entry.pinned ? "고정 해제" : "상단 고정"}
                onClick={(e) => {
                  e.stopPropagation();
                  togglePinRecent(entry.id);
                }}
                className="rounded-md p-1 text-slate-400 hover:bg-slate-100 hover:text-amber-500 dark:hover:bg-slate-800"
              >
                <Star className={`h-3.5 w-3.5 ${entry.pinned ? "fill-amber-400 text-amber-500" : ""}`} />
              </button>
              <button
                type="button"
                aria-label="목록에서 제거"
                onClick={(e) => {
                  e.stopPropagation();
                  removeRecent(entry.id);
                }}
                className="rounded-md p-1 text-slate-400 hover:bg-red-50 hover:text-red-500 dark:hover:bg-red-950/40"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
          <div className="mt-3">
            <div className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
              {entry.title}
            </div>
            <div className="mt-1 flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
              <span className="truncate">{entry.path || "임시 문서"}</span>
              <span className="shrink-0 ml-2">{formatRelativeTime(entry.updatedAt)}</span>
            </div>
          </div>
        </div>
      );
    }

    return (
      <div
        key={entry.id}
        role="button"
        tabIndex={0}
        onClick={() => void openRecentDoc(entry)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            void openRecentDoc(entry);
          }
        }}
        className="group flex items-center gap-3 rounded-lg px-3 py-2.5 transition-colors hover:bg-slate-100/80 cursor-pointer dark:hover:bg-slate-800/70"
      >
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400">
          <FileText className="h-4 w-4" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
              {entry.title}
            </span>
            <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold leading-none ${meta.badgeClass}`}>
              {meta.label}
            </span>
          </div>
          <div className="truncate text-xs text-slate-500 dark:text-slate-400">
            {entry.path || `약 ${entry.charCount.toLocaleString("ko-KR")}자`}
          </div>
        </div>
        <div className="hidden sm:flex items-center gap-1 text-xs text-slate-400 shrink-0 tabular-nums">
          <Clock className="h-3.5 w-3.5" />
          <span>{formatRelativeTime(entry.updatedAt)}</span>
        </div>
        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            aria-label={entry.pinned ? "고정 해제" : "상단 고정"}
            onClick={(e) => {
              e.stopPropagation();
              togglePinRecent(entry.id);
            }}
            className="rounded-md p-1.5 text-slate-400 hover:bg-white hover:text-amber-500 dark:hover:bg-slate-700"
          >
            <Star className={`h-3.5 w-3.5 ${entry.pinned ? "fill-amber-400 text-amber-500" : ""}`} />
          </button>
          <button
            type="button"
            aria-label="목록에서 제거"
            onClick={(e) => {
              e.stopPropagation();
              removeRecent(entry.id);
            }}
            className="rounded-md p-1.5 text-slate-400 opacity-0 group-hover:opacity-100 hover:bg-red-50 hover:text-red-500 transition-opacity dark:hover:bg-red-950/40"
          >
            <Trash2 className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    );
  };

  return (
    <div className="lobby-root flex h-screen w-screen overflow-hidden bg-[#f8fafc] text-slate-900 dark:bg-[#0f172a] dark:text-slate-100">
      {/* Left Navigation Rail */}
      <aside className="flex w-[228px] shrink-0 flex-col border-r border-slate-200/80 bg-white px-3.5 py-5 dark:bg-slate-900 dark:border-slate-800">
        <div className="flex items-center gap-2.5 px-2 pb-6">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-600 text-white shadow-sm">
            <FileText className="h-4 w-4" strokeWidth={2.2} />
          </div>
          <div className="leading-tight">
            <div className="text-[15px] font-bold tracking-tight text-slate-900 dark:text-white">
              DDoocs
            </div>
            <div className="text-[11px] font-medium text-slate-400">통합 문서 스튜디오</div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => createNewTab()}
          className="mb-4 flex w-full items-center justify-center gap-2 rounded-lg bg-blue-600 px-3 py-2.5 text-sm font-medium text-white shadow-sm transition-colors hover:bg-blue-700 active:scale-[0.99]"
        >
          <Plus className="h-4 w-4" strokeWidth={2.2} />
          새 문서 만들기
        </button>

        <nav className="flex flex-col gap-1">
          {[
            { id: "home" as const, label: "홈", icon: Home },
            { id: "templates" as const, label: "서식 템플릿", icon: FilePlus2 },
            { id: "files" as const, label: "문서 보관함", icon: FolderOpen },
          ].map(({ id, label, icon: Icon }) => {
            const active = section === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => setSection(id)}
                className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                  active
                    ? "bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300"
                    : "text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                }`}
              >
                <Icon className="h-4 w-4" />
                {label}
              </button>
            );
          })}
          <button
            type="button"
            onClick={onOpenFile}
            className="flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm font-medium text-slate-600 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          >
            <Upload className="h-4 w-4" />
            PC에서 열기
          </button>
        </nav>

        <div className="mt-auto flex flex-col gap-3 pt-4 border-t border-slate-100 dark:border-slate-800">
          {tabs.length > 0 && (
            <button
              type="button"
              onClick={goToEditor}
              className="flex w-full items-center justify-between rounded-lg border border-blue-200 bg-blue-50/70 px-3 py-2 text-xs font-medium text-blue-700 transition-colors hover:bg-blue-100 dark:border-blue-900 dark:bg-blue-950/40 dark:text-blue-300"
            >
              <span>편집 중인 문서 ({tabs.length})</span>
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          )}

          <div className="px-2">
            <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
              지원 형식
            </div>
            <div className="flex flex-wrap gap-1">
              {(["hwpx", "hwp", "docx", "doc", "pdf", "html"] as const).map((fmt) => (
                <span
                  key={fmt}
                  className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400"
                >
                  {fmt.toUpperCase()}
                </span>
              ))}
            </div>
          </div>

          <button
            type="button"
            onClick={() => setTheme(NEXT_THEME[theme])}
            className="flex items-center justify-between rounded-lg px-2.5 py-1.5 text-xs font-medium text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
          >
            <span className="flex items-center gap-2">
              {theme === "dark" ? (
                <Moon className="h-3.5 w-3.5" />
              ) : theme === "sepia" ? (
                <BookOpen className="h-3.5 w-3.5" />
              ) : (
                <Sun className="h-3.5 w-3.5" />
              )}
              화면 테마
            </span>
            <span className="text-[11px] text-slate-400">{THEME_LABEL[theme]}</span>
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="flex min-w-0 flex-1 flex-col overflow-hidden">
        {/* Top Search Header */}
        <header className="flex h-16 shrink-0 items-center justify-between gap-4 border-b border-slate-200/80 bg-white/80 px-8 backdrop-blur-sm dark:bg-slate-900/80 dark:border-slate-800">
          <div className="relative flex-1 max-w-lg">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="문서 제목, 경로 또는 템플릿 검색..."
              className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 transition-colors focus:border-blue-500 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-500/15 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:bg-slate-900"
            />
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onOpenFile}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 transition-colors hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
            >
              <FolderOpen className="h-4 w-4" />
              열기
            </button>
          </div>
        </header>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto px-8 py-7">
          <div className="mx-auto max-w-5xl flex flex-col gap-9">
            {/* Template Row (shown on Home & Templates) */}
            {(section === "home" || section === "templates") && (
              <section>
                <div className="mb-4 flex items-end justify-between">
                  <div>
                    <h1 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-white">
                      {section === "home" ? "새 문서 시작하기" : "서식 템플릿 갤러리"}
                    </h1>
                    <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
                      한글 공문서부터 학술 논문까지, 원하는 양식을 선택해 바로 편집하세요.
                    </p>
                  </div>
                  {section === "home" && (
                    <button
                      type="button"
                      onClick={() => setSection("templates")}
                      className="text-xs font-medium text-blue-600 hover:text-blue-700 dark:text-blue-400"
                    >
                      전체 보기
                    </button>
                  )}
                </div>

                <div
                  className={
                    section === "templates"
                      ? "grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-5"
                      : "grid grid-cols-3 sm:grid-cols-6 gap-3.5"
                  }
                >
                  {visibleTemplates.map((tpl) => (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => openTemplate(tpl.id)}
                      className="group flex flex-col text-left focus:outline-none"
                    >
                      <TemplateThumbnail id={tpl.id} />
                      <div className="mt-2.5 px-0.5">
                        <div className="truncate text-[13px] font-medium text-slate-800 group-hover:text-blue-600 transition-colors dark:text-slate-200 dark:group-hover:text-blue-400">
                          {tpl.name}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-400 truncate">
                          {tpl.category}
                        </div>
                      </div>
                    </button>
                  ))}
                </div>
              </section>
            )}

            {/* Recent Documents & Workspace Files */}
            {(section === "home" || section === "files") && (
              <section>
                <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-1 rounded-lg bg-slate-100 p-0.5 dark:bg-slate-800">
                    {section === "home" ? (
                      <>
                        <button
                          type="button"
                          onClick={() => setRecentFilter("all")}
                          className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                            recentFilter === "all"
                              ? "bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white"
                              : "text-slate-500 hover:text-slate-900 dark:text-slate-400"
                          }`}
                        >
                          최근 문서
                        </button>
                        <button
                          type="button"
                          onClick={() => setRecentFilter("pinned")}
                          className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${
                            recentFilter === "pinned"
                              ? "bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white"
                              : "text-slate-500 hover:text-slate-900 dark:text-slate-400"
                          }`}
                        >
                          고정됨
                        </button>
                      </>
                    ) : (
                      <span className="px-3 py-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100">
                        문서 보관함 ({filteredWorkspaceFiles.length})
                      </span>
                    )}
                  </div>

                  <div className="flex items-center gap-2">
                    <div className="hidden md:flex items-center gap-1">
                      {FORMAT_PILLS.map((pill) => (
                        <button
                          key={pill.value}
                          type="button"
                          onClick={() => setFormatFilter(pill.value)}
                          className={`rounded-md px-2 py-1 text-[11px] font-medium transition-colors ${
                            formatFilter === pill.value
                              ? "bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900"
                              : "text-slate-500 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
                          }`}
                        >
                          {pill.label}
                        </button>
                      ))}
                    </div>

                    {section === "home" && (
                      <div className="flex items-center rounded-lg border border-slate-200 bg-white p-0.5 dark:border-slate-700 dark:bg-slate-800">
                        <button
                          type="button"
                          aria-label="목록 보기"
                          onClick={() => setViewMode("list")}
                          className={`rounded p-1 ${
                            viewMode === "list"
                              ? "bg-slate-100 text-slate-900 dark:bg-slate-700 dark:text-white"
                              : "text-slate-400 hover:text-slate-600"
                          }`}
                        >
                          <List className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          aria-label="카드 보기"
                          onClick={() => setViewMode("grid")}
                          className={`rounded p-1 ${
                            viewMode === "grid"
                              ? "bg-slate-100 text-slate-900 dark:bg-slate-700 dark:text-white"
                              : "text-slate-400 hover:text-slate-600"
                          }`}
                        >
                          <LayoutGrid className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {section === "home" ? (
                  filteredRecents.length > 0 ? (
                    <div
                      className={
                        viewMode === "grid"
                          ? "grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3"
                          : "rounded-xl border border-slate-200/80 bg-white p-1.5 divide-y divide-slate-100/80 dark:bg-slate-900 dark:border-slate-800 dark:divide-slate-800/80"
                      }
                    >
                      {filteredRecents.map(renderRecentRow)}
                    </div>
                  ) : (
                    <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-white/60 py-14 text-center dark:border-slate-800 dark:bg-slate-900/40">
                      <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-full bg-slate-100 text-slate-400 dark:bg-slate-800">
                        <FileText className="h-5 w-5" />
                      </div>
                      <p className="text-sm font-medium text-slate-700 dark:text-slate-300">
                        {recentFilter === "pinned"
                          ? "고정된 문서가 없습니다"
                          : normalizedQuery || formatFilter !== "all"
                            ? "검색 조건에 맞는 문서가 없습니다"
                            : "아직 최근 문서가 없습니다"}
                      </p>
                      <p className="mt-1 text-xs text-slate-400">
                        위 템플릿을 선택하거나 HWP·HWPX·DOCX·DOC·PDF·HTML 파일을 끌어다 놓으세요.
                      </p>
                    </div>
                  )
                ) : filesLoading ? (
                  <div className="py-12 text-center text-sm text-slate-400">
                    문서 목록을 불러오는 중…
                  </div>
                ) : filteredWorkspaceFiles.length > 0 ? (
                  <div className="rounded-xl border border-slate-200/80 bg-white p-1.5 divide-y divide-slate-100/80 dark:bg-slate-900 dark:border-slate-800 dark:divide-slate-800/80">
                    {filteredWorkspaceFiles.map((file) => {
                      const meta = FORMAT_LABELS[file.format] ?? FORMAT_LABELS.html;
                      return (
                        <button
                          key={file.path}
                          type="button"
                          onClick={() => void openWorkspaceFile(file.path)}
                          className="flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left transition-colors hover:bg-slate-100/80 dark:hover:bg-slate-800/70"
                        >
                          <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                            <FileText className="h-4 w-4" />
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="truncate text-sm font-medium text-slate-900 dark:text-slate-100">
                                {file.name}
                              </span>
                              <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold leading-none ${meta.badgeClass}`}>
                                {meta.label}
                              </span>
                            </div>
                            <div className="truncate text-xs text-slate-500 dark:text-slate-400">
                              {file.path}
                            </div>
                          </div>
                          <div className="text-right text-xs text-slate-400 shrink-0 tabular-nums">
                            <div>{formatSize(file.size)}</div>
                            <div>{formatRelativeTime(file.modifiedAt)}</div>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                ) : (
                  <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-slate-200 bg-white/60 py-14 text-center dark:border-slate-800 dark:bg-slate-900/40">
                    <FolderOpen className="mb-2 h-8 w-8 text-slate-300 dark:text-slate-600" />
                    <p className="text-sm font-medium text-slate-600 dark:text-slate-300">
                      저장된 문서 파일이 없습니다
                    </p>
                  </div>
                )}
              </section>
            )}
          </div>
        </div>
      </main>
    </div>
  );
}
