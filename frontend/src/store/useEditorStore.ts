/**
 * Editor state shared by every component: document tabs, UI settings and backend calls.
 * A module-level store read through `useSyncExternalStore`, so all callers see one state.
 */
import type { JSONContent } from "@tiptap/core";
import { useSyncExternalStore } from "react";
import { DOCUMENT_TEMPLATES } from "../templates/presets";
import {
  FORMAT_LABELS,
  createEmptyDocument,
  type AppView,
  type BlockNode,
  type CommentNode,
  type DDoocsDocument,
  type DocumentFormat,
  type EditorMode,
  type EditorTheme,
  type ImportResponse,
  type PageSetup,
  type RecentDocEntry,
  type TextStyle,
} from "../types/document";

/* ---------------------------------- Types --------------------------------- */

export interface DocumentSnapshot {
  id: string;
  timestamp: string;
  label: string;
  doc: DDoocsDocument;
}

export interface DocumentTab {
  id: string;
  /** Single source of truth for the document. */
  doc: DDoocsDocument;
  /** Editor cache of `doc`; cleared whenever `doc` changes without one. */
  tiptapJson?: JSONContent;
  dirty: boolean;
  currentFormat: DocumentFormat;
  workspacePath?: string | null;
  originalPdfBase64?: string | null;
  warnings?: string[];
  snapshots: DocumentSnapshot[];
}

export interface WorkspaceFile {
  name: string;
  path: string;
  size: number;
  format: DocumentFormat;
  modifiedAt: string;
}

export type ViewLayout = "paged" | "pageless";
export type RibbonTab = "home" | "insert" | "layout" | "table" | "review";
export type LeftSidebarTab = "outline" | "templates" | "files";
export type RightSidebarTab = null | "comments" | "find" | "pdf";
export type ToastType = "info" | "success" | "error";

export interface Toast {
  message: string;
  type: ToastType;
}

export interface EditorState {
  activeView: AppView;
  tabs: DocumentTab[];
  activeTabId: string;
  recentDocs: RecentDocEntry[];
  editorMode: EditorMode;
  theme: EditorTheme;
  zoom: number;
  viewLayout: ViewLayout;
  ribbonCollapsed: boolean;
  activeRibbonTab: RibbonTab;
  leftSidebarOpen: boolean;
  leftSidebarTab: LeftSidebarTab;
  rightSidebarTab: RightSidebarTab;
  formatPainter: TextStyle | null;
  toast: Toast | null;
}

/* ------------------------------- Persistence ------------------------------ */

const STORAGE_KEY = "ddoocs_studio_state_v1";
const RECENT_KEY = "ddoocs_recent_docs_v1";
const SAVE_DELAY_MS = 800;
const TOAST_MS = 3500;
const MAX_SNAPSHOTS = 20;
const MAX_RECENTS = 30;
const DEFAULT_AUTHOR = "사용자";

/** Visible text of a raw HTML source, without styles, scripts, tags or source indentation. */
function htmlToText(html: string): string {
  let text: string;
  if (typeof DOMParser !== "undefined") {
    const parsed = new DOMParser().parseFromString(html, "text/html");
    parsed.querySelectorAll("style, script").forEach((node) => node.remove());
    text = parsed.body.textContent ?? "";
  } else {
    text = html.replace(/<(style|script)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, "").replace(/<[^>]*>/g, "");
  }
  return text.replace(/\s*[\r\n]\s*/g, "").trim();
}

function countDocChars(doc: DDoocsDocument): number {
  if (doc.rawHtml && !doc.blocks?.length) return htmlToText(doc.rawHtml).length;
  let total = 0;
  const walk = (blocks: BlockNode[]) => {
    for (const block of blocks) {
      for (const inline of block.inlines ?? []) {
        if (inline.style?.changeType !== "delete") total += (inline.text ?? "").length;
      }
      if (block.rows) {
        for (const row of block.rows) {
          for (const cell of row.cells) walk(cell.blocks ?? []);
        }
      }
    }
  };
  walk(doc.blocks ?? []);
  return total;
}

function loadRecentDocs(): RecentDocEntry[] {
  try {
    const raw = JSON.parse(localStorage.getItem(RECENT_KEY) ?? "[]");
    if (!Array.isArray(raw)) return [];
    return raw.filter((r) => r && typeof r.id === "string" && typeof r.title === "string");
  } catch {
    return [];
  }
}

function saveRecentDocs(list: RecentDocEntry[]): void {
  const reducers: Array<(r: RecentDocEntry) => RecentDocEntry> = [
    (r) => r,
    ({ snapshotDoc: _s, ...r }) => r,
  ];
  for (const reduce of reducers) {
    try {
      localStorage.setItem(RECENT_KEY, JSON.stringify(list.slice(0, MAX_RECENTS).map(reduce)));
      return;
    } catch {
      // Retry without embedded snapshots when storage is full.
    }
  }
}

export function isDesktopMode(): boolean {
  return typeof window !== "undefined" && Boolean(window.ddoocsDesktop?.isDesktop);
}

function desktopHeaders(extra: Record<string, string> = {}): Record<string, string> {
  const token = typeof window !== "undefined" ? window.ddoocsDesktop?.authToken : undefined;
  return token ? { ...extra, "X-DDoocs-Token": token } : extra;
}

const PERSISTED_UI = [
  "editorMode",
  "theme",
  "zoom",
  "viewLayout",
  "ribbonCollapsed",
  "activeRibbonTab",
  "leftSidebarOpen",
  "leftSidebarTab",
] as const;

const uid = () => crypto.randomUUID();
const now = () => new Date().toISOString();

function makeTab(doc: DDoocsDocument, extra: Partial<DocumentTab> = {}): DocumentTab {
  const source = doc.metadata.sourceFormat;
  return {
    id: uid(),
    doc,
    dirty: false,
    currentFormat: isFormat(source) ? source : "html",
    snapshots: [],
    ...extra,
  };
}

function isFormat(value: string): value is DocumentFormat {
  return Object.prototype.hasOwnProperty.call(FORMAT_LABELS, value);
}

function initialState(): EditorState {
  const base: EditorState = {
    activeView: "lobby",
    tabs: [],
    activeTabId: "",
    recentDocs: loadRecentDocs(),
    editorMode: "edit",
    theme: "light",
    zoom: 100,
    viewLayout: "paged",
    ribbonCollapsed: false,
    activeRibbonTab: "home",
    leftSidebarOpen: true,
    leftSidebarTab: "outline",
    rightSidebarTab: null,
    formatPainter: null,
    toast: null,
  };

  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null") as Partial<EditorState> | null;
    if (saved) {
      for (const key of PERSISTED_UI) {
        if (saved[key] !== undefined) Object.assign(base, { [key]: saved[key] });
      }
      base.tabs = (saved.tabs ?? [])
        .filter((tab) => tab?.id && Array.isArray(tab.doc?.blocks))
        .map((tab) => ({ ...tab, snapshots: tab.snapshots ?? [] }));
      base.activeTabId = saved.activeTabId ?? "";
    }
  } catch {
    // Unreadable or blocked storage: start fresh.
  }

  if (!base.tabs.length) base.tabs = [];
  if (base.tabs.length && !base.tabs.some((tab) => tab.id === base.activeTabId)) {
    base.activeTabId = base.tabs[0].id;
  }
  return base;
}

let state: EditorState = initialState();
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let toastTimer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

function persist(): void {
  clearTimeout(saveTimer);
  saveTimer = undefined;

  const ui = Object.fromEntries(PERSISTED_UI.map((key) => [key, state[key]]));
  // Drop the heavy data step by step when the storage quota is exceeded.
  const reducers: Array<(tab: DocumentTab) => DocumentTab> = [
    (tab) => tab,
    ({ originalPdfBase64: _pdf, ...tab }) => tab,
    // `rawHtml` is never dropped: saving a reloaded tab would overwrite the original file with `blocks`.
    ({ originalPdfBase64: _pdf, tiptapJson: _json, ...tab }) => ({ ...tab, snapshots: [] }),
  ];
  for (const reduce of reducers) {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ ...ui, activeTabId: state.activeTabId, tabs: state.tabs.map(reduce) }),
      );
      return;
    } catch {
      // Try the next, smaller form.
    }
  }
  showToast("저장 공간이 부족하여 자동 저장에 실패했습니다.", "error");
}

if (typeof window !== "undefined") {
  window.addEventListener("beforeunload", () => {
    if (saveTimer !== undefined) persist();
  });
}

function setState(patch: Partial<EditorState>): void {
  state = { ...state, ...patch };
  listeners.forEach((listener) => listener());

  const persisted = "tabs" in patch || "activeTabId" in patch || PERSISTED_UI.some((key) => key in patch);
  if (persisted) {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(persist, SAVE_DELAY_MS);
  }
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const getState = () => state;

/* ------------------------------- Tab helpers ------------------------------ */

const findTab = (tabId: string = state.activeTabId) => state.tabs.find((tab) => tab.id === tabId);

function patchTab(tabId: string, update: (tab: DocumentTab) => DocumentTab): void {
  if (!findTab(tabId)) return;
  setState({ tabs: state.tabs.map((tab) => (tab.id === tabId ? update(tab) : tab)) });
}

/** Applies a document change and marks the tab dirty. */
function editDoc(
  tabId: string,
  change: (doc: DDoocsDocument) => DDoocsDocument,
  tiptapJson?: JSONContent,
): void {
  patchTab(tabId, (tab) => {
    const doc = change(tab.doc);
    return {
      ...tab,
      doc: { ...doc, metadata: { ...doc.metadata, modifiedAt: now() } },
      tiptapJson,
      dirty: true,
    };
  });
}

function upsertRecent(entry: {
  title: string;
  format: DocumentFormat;
  path?: string | null;
  isDesktopPath?: boolean;
  doc: DDoocsDocument;
}): void {
  const path = entry.path ?? null;
  const existing = state.recentDocs.find((r) =>
    path ? r.path === path : !r.path && r.title === entry.title && r.format === entry.format,
  );
  const next: RecentDocEntry = {
    id: existing?.id ?? uid(),
    title: entry.title || "제목 없는 문서",
    format: entry.format,
    path,
    isDesktopPath: entry.isDesktopPath ?? existing?.isDesktopPath ?? false,
    updatedAt: now(),
    pinned: existing?.pinned ?? false,
    charCount: countDocChars(entry.doc),
    snapshotDoc: path ? undefined : structuredClone(entry.doc),
  };
  const merged = [next, ...state.recentDocs.filter((r) => r.id !== next.id)].slice(0, MAX_RECENTS);
  saveRecentDocs(merged);
  setState({ recentDocs: merged });
}

function togglePinRecent(id: string): void {
  const merged = state.recentDocs.map((r) => (r.id === id ? { ...r, pinned: !r.pinned } : r));
  saveRecentDocs(merged);
  setState({ recentDocs: merged });
}

function removeRecent(id: string): void {
  const merged = state.recentDocs.filter((r) => r.id !== id);
  saveRecentDocs(merged);
  setState({ recentDocs: merged });
}

function addTab(tab: DocumentTab, switchToEditor = true): DocumentTab {
  setState({
    tabs: [...state.tabs, tab],
    activeTabId: tab.id,
    ...(switchToEditor ? { activeView: "editor" } : {}),
  });
  return tab;
}

/* ------------------------------- Tab actions ------------------------------ */

function goToLobby(): void {
  setState({ activeView: "lobby" });
}

function goToEditor(): void {
  if (!state.tabs.length) {
    createNewTab(createEmptyDocument());
    return;
  }
  setState({ activeView: "editor" });
}

function createNewTab(doc: DDoocsDocument = createEmptyDocument()): DocumentTab {
  const tab = addTab(makeTab(doc), true);
  upsertRecent({ title: doc.metadata.title, format: tab.currentFormat, doc });
  return tab;
}

function openTemplate(templateId: string): DocumentTab {
  const template = DOCUMENT_TEMPLATES.find((t) => t.id === templateId);
  if (!template) showToast("템플릿을 찾을 수 없습니다.", "error");
  return createNewTab(template?.create());
}

function setActiveTab(tabId: string): void {
  if (findTab(tabId)) setState({ activeTabId: tabId, activeView: "editor" });
}

/** Closing the last tab returns to the lobby screen. */
function closeTab(tabId: string): void {
  const index = state.tabs.findIndex((tab) => tab.id === tabId);
  if (index < 0) return;
  const tabs = state.tabs.filter((tab) => tab.id !== tabId);
  if (!tabs.length) {
    setState({ tabs: [], activeTabId: "", activeView: "lobby" });
    return;
  }
  const activeTabId =
    state.activeTabId === tabId ? tabs[Math.min(index, tabs.length - 1)].id : state.activeTabId;
  setState({ tabs, activeTabId });
}

function updateTitle(title: string, tabId: string = state.activeTabId): void {
  const tiptapJson = findTab(tabId)?.tiptapJson;
  editDoc(tabId, (doc) => ({ ...doc, metadata: { ...doc.metadata, title } }), tiptapJson);
}

function updateDocument(
  doc: DDoocsDocument,
  tabId: string = state.activeTabId,
  tiptapJson?: JSONContent,
): void {
  editDoc(tabId, () => doc, tiptapJson);
}

function updatePageSetup(patch: Partial<PageSetup>, tabId: string = state.activeTabId): void {
  const tiptapJson = findTab(tabId)?.tiptapJson;
  editDoc(tabId, (doc) => ({ ...doc, pageSetup: { ...doc.pageSetup, ...patch } }), tiptapJson);
}

/* -------------------------------- Snapshots ------------------------------- */

function pushSnapshot(tabId: string, label?: string): void {
  const tab = findTab(tabId);
  if (!tab) return;
  const timestamp = now();
  const snapshot: DocumentSnapshot = {
    id: uid(),
    timestamp,
    label: label?.trim() || `버전 ${new Date(timestamp).toLocaleString("ko-KR")}`,
    doc: structuredClone(tab.doc),
  };
  patchTab(tab.id, (t) => ({ ...t, snapshots: [snapshot, ...t.snapshots].slice(0, MAX_SNAPSHOTS) }));
}

function saveSnapshot(label?: string): void {
  const tab = findTab();
  if (!tab) return;
  pushSnapshot(tab.id, label);
  showToast("버전을 저장했습니다.", "success");
}

function restoreSnapshot(snapshotId: string): void {
  const tab = findTab();
  const snapshot = tab?.snapshots.find((s) => s.id === snapshotId);
  if (!tab || !snapshot) return;
  editDoc(tab.id, () => structuredClone(snapshot.doc));
  showToast(`'${snapshot.label}' 버전을 복원했습니다.`, "success");
}

/* -------------------------------- Raw HTML -------------------------------- */

/** Leaves `blocks` untouched so the block editor does not reload. */
function updateRawHtml(tabId: string, rawHtml: string): void {
  const target = findTab(tabId);
  // A late flush (e.g. iframe unmount) must not bring rawHtml back after conversion.
  if (!target || target.doc.rawHtml == null) return;
  patchTab(tabId, (tab) => ({
    ...tab,
    doc: { ...tab.doc, rawHtml, metadata: { ...tab.doc.metadata, modifiedAt: now() } },
    dirty: true,
  }));
}

/** Parses the raw HTML into the block document, keeping the original as a snapshot. */
async function convertRawHtmlToStandard(tabId?: string, overrideHtml?: string): Promise<void> {
  const tab = findTab(tabId);
  if (!tab) return;
  const html = overrideHtml ?? tab.doc.rawHtml;
  if (!html) return;
  if (overrideHtml !== undefined && overrideHtml !== tab.doc.rawHtml) updateRawHtml(tab.id, overrideHtml);
  pushSnapshot(tab.id, "원본 HTML 변환 전 백업");

  const response = await postJson("/api/documents/parse-html", { html, title: tab.doc.metadata.title });
  const parsed = (await response.json()) as DDoocsDocument;
  const latest = findTab(tab.id);
  if (!latest) return;
  if (latest.doc.rawHtml !== html) {
    showToast("변환 중 문서가 수정되어 변환을 취소했습니다. 다시 시도해 주세요.", "info");
    return;
  }
  patchTab(tab.id, (current) => ({
    ...current,
    doc: {
      ...parsed,
      rawHtml: null,
      metadata: {
        ...parsed.metadata,
        title: current.doc.metadata.title || parsed.metadata.title,
        author: current.doc.metadata.author || parsed.metadata.author,
        sourceFormat: current.doc.metadata.sourceFormat || "html",
        modifiedAt: now(),
      },
      comments: current.doc.comments,
    },
    tiptapJson: undefined,
    dirty: true,
  }));
  showToast("표준 문서 편집 모드로 변환했습니다. 버전 기록에서 원본 HTML을 복원할 수 있습니다.", "success");
}

/* -------------------------------- Comments -------------------------------- */

function editComments(change: (comments: CommentNode[]) => CommentNode[]): void {
  const tab = findTab();
  if (!tab) return;
  editDoc(tab.id, (doc) => ({ ...doc, comments: change(doc.comments) }), tab.tiptapJson);
}

/** Returns the new comment id so the editor can put the comment mark on the selection. */
function addComment(content: string, author: string = DEFAULT_AUTHOR): string | null {
  if (!content.trim()) return null;
  const id = uid();
  editComments((comments) => [
    ...comments,
    { id, author, text: content.trim(), createdAt: now(), resolved: false, replies: [] },
  ]);
  return id;
}

function replyComment(commentId: string, content: string): void {
  if (!content.trim()) return;
  const reply = { id: uid(), author: DEFAULT_AUTHOR, text: content.trim(), createdAt: now() };
  editComments((comments) =>
    comments.map((c) => (c.id === commentId ? { ...c, replies: [...c.replies, reply] } : c)),
  );
}

function resolveComment(commentId: string): void {
  editComments((comments) => comments.map((c) => (c.id === commentId ? { ...c, resolved: true } : c)));
}

/** Removes the comment anchor from every inline, including those in table cells. */
function stripComment(blocks: BlockNode[], commentId: string): BlockNode[] {
  return blocks.map((block) => ({
    ...block,
    inlines: block.inlines.map((inline) =>
      inline.style.commentId === commentId
        ? { ...inline, style: { ...inline.style, commentId: null } }
        : inline,
    ),
    ...(block.rows
      ? {
          rows: block.rows.map((r) => ({
            ...r,
            cells: r.cells.map((c) => ({ ...c, blocks: stripComment(c.blocks, commentId) })),
          })),
        }
      : {}),
  }));
}

function deleteComment(commentId: string): void {
  const tab = findTab();
  if (!tab) return;
  editDoc(tab.id, (doc) => ({
    ...doc,
    blocks: stripComment(doc.blocks, commentId),
    comments: doc.comments.filter((c) => c.id !== commentId),
  }));
}

/* ------------------------------- UI settings ------------------------------ */

const setEditorMode = (editorMode: EditorMode) => setState({ editorMode });
const setTheme = (theme: EditorTheme) => setState({ theme });
const setZoom = (zoom: number) => {
  if (Number.isFinite(zoom)) setState({ zoom: Math.min(200, Math.max(50, Math.round(zoom))) });
};
const setViewLayout = (viewLayout: ViewLayout) => setState({ viewLayout });
const setRibbonCollapsed = (ribbonCollapsed: boolean) => setState({ ribbonCollapsed });
const setActiveRibbonTab = (activeRibbonTab: RibbonTab) => setState({ activeRibbonTab });
const setLeftSidebarOpen = (leftSidebarOpen: boolean) => setState({ leftSidebarOpen });
const setLeftSidebarTab = (leftSidebarTab: LeftSidebarTab) => setState({ leftSidebarTab });
const setRightSidebarTab = (rightSidebarTab: RightSidebarTab) => setState({ rightSidebarTab });
const setFormatPainter = (formatPainter: TextStyle | null) => setState({ formatPainter });

function dismissToast(): void {
  clearTimeout(toastTimer);
  setState({ toast: null });
}

function showToast(message: string, type: ToastType = "info"): void {
  clearTimeout(toastTimer);
  setState({ toast: { message, type } });
  toastTimer = setTimeout(dismissToast, TOAST_MS);
}

/* ------------------------------- Backend API ------------------------------ */

/** Fetches and turns failures into an error toast plus a thrown `Error`. */
async function request(url: string, init?: RequestInit): Promise<Response> {
  try {
    const response = await fetch(url, init);
    if (response.ok) return response;
    const body: unknown = await response.json().catch(() => null);
    const detail = (body as { detail?: unknown } | null)?.detail;
    throw new Error(typeof detail === "string" ? detail : `요청에 실패했습니다. (HTTP ${response.status})`);
  } catch (error) {
    showToast(error instanceof Error ? error.message : "서버에 연결할 수 없습니다.", "error");
    throw error;
  }
}

const postJson = (url: string, body: unknown, extraHeaders: Record<string, string> = {}) =>
  request(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...extraHeaders },
    body: JSON.stringify(body),
  });

function openImported(result: ImportResponse, extra: Partial<DocumentTab> = {}): DocumentTab {
  const format = result.originalFormat === "htm" ? "html" : result.originalFormat;
  const docFormat: DocumentFormat = isFormat(format) ? format : "html";
  const tab = addTab(
    makeTab(result.document, {
      currentFormat: docFormat,
      originalPdfBase64: result.originalPdfBase64 ?? null,
      warnings: result.warnings,
      ...extra,
    }),
    true,
  );
  upsertRecent({
    title: result.document.metadata.title,
    format: docFormat,
    path: extra.workspacePath ?? null,
    isDesktopPath: Boolean(extra.workspacePath && isDesktopMode() && /^([A-Za-z]:\\|\/)/.test(extra.workspacePath)),
    doc: result.document,
  });
  if (tab.originalPdfBase64) {
    setState({ rightSidebarTab: "pdf" });
    showToast("PDF를 가져왔습니다. 오른쪽 패널에서 원본을 비교할 수 있습니다.", "info");
  } else {
    showToast("문서를 열었습니다.", "success");
  }
  return tab;
}

async function importFile(file: File): Promise<DocumentTab> {
  const form = new FormData();
  form.append("file", file);
  const response = await request("/api/documents/import", { method: "POST", body: form });
  return openImported((await response.json()) as ImportResponse);
}

/** Marks a tab saved unless it was edited while the request was running. */
function markSaved(sent: DocumentTab, extra: Partial<DocumentTab>): void {
  patchTab(sent.id, (tab) => ({ ...tab, ...extra, dirty: tab.doc === sent.doc ? false : tab.dirty }));
}

function downloadName(disposition: string | null): string | null {
  const encoded = disposition?.match(/filename\*=UTF-8''([^;]+)/i)?.[1];
  if (!encoded) return null;
  try {
    return decodeURIComponent(encoded);
  } catch {
    return null;
  }
}

async function exportAndDownload(format: DocumentFormat, filename?: string): Promise<void> {
  const tab = findTab();
  if (!tab) return;
  const response = await postJson("/api/documents/export", { document: tab.doc, format, filename });
  const blob = await response.blob();

  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download =
    downloadName(response.headers.get("Content-Disposition")) ??
    `${filename || tab.doc.metadata.title || "document"}${FORMAT_LABELS[format].extensions[0]}`;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);

  // A copy in another format leaves the workspace file unsaved: keep `dirty` and `currentFormat`.
  if (!tab.workspacePath || format === tab.currentFormat) markSaved(tab, { currentFormat: format });
  showToast(`${FORMAT_LABELS[format].label} 파일을 내보냈습니다.`, "success");
}

async function fetchWorkspaceFiles(): Promise<WorkspaceFile[]> {
  const response = await request("/api/workspace/files");
  return ((await response.json()) as { files: WorkspaceFile[] }).files;
}

/** Activates the existing tab when the file is already open. */
async function openWorkspaceFile(path: string): Promise<void> {
  const open = state.tabs.find((tab) => tab.workspacePath === path);
  if (open) {
    setActiveTab(open.id);
    return;
  }
  const response = await postJson("/api/workspace/open", { path });
  openImported((await response.json()) as ImportResponse, { workspacePath: path });
}

async function saveWorkspaceFile(
  path: string,
  format: DocumentFormat,
): Promise<{ savedPath: string; size: number }> {
  const tab = findTab();
  if (!tab) throw new Error("저장할 문서가 없습니다.");
  const response = await postJson("/api/workspace/save", { path, format, document: tab.doc });
  const { savedPath, size } = (await response.json()) as { savedPath: string; size: number };
  markSaved(tab, { currentFormat: format, workspacePath: savedPath });
  upsertRecent({
    title: tab.doc.metadata.title,
    format,
    path: savedPath,
    isDesktopPath: false,
    doc: tab.doc,
  });
  showToast(`${savedPath}에 저장했습니다.`, "success");
  return { savedPath, size };
}

async function openDesktopPath(filePath: string): Promise<void> {
  const open = state.tabs.find((tab) => tab.workspacePath === filePath);
  if (open) {
    setActiveTab(open.id);
    return;
  }
  const response = await postJson("/api/desktop/open-path", { path: filePath }, desktopHeaders());
  openImported((await response.json()) as ImportResponse, { workspacePath: filePath });
}

async function saveDesktopPath(
  filePath: string,
  format: DocumentFormat,
  tabId?: string,
): Promise<{ savedPath: string; size: number }> {
  const tab = findTab(tabId);
  if (!tab) throw new Error("저장할 문서가 없습니다.");
  const response = await postJson(
    "/api/desktop/save-path",
    { path: filePath, format, document: tab.doc },
    desktopHeaders(),
  );
  const { savedPath, size } = (await response.json()) as { savedPath: string; size: number };
  markSaved(tab, { currentFormat: format, workspacePath: savedPath });
  upsertRecent({
    title: tab.doc.metadata.title,
    format,
    path: savedPath,
    isDesktopPath: true,
    doc: tab.doc,
  });
  showToast(`${savedPath}에 저장했습니다.`, "success");
  return { savedPath, size };
}

async function openNativeFile(): Promise<boolean> {
  const bridge = window.ddoocsDesktop;
  if (!bridge?.isDesktop) return false;
  const paths = await bridge.openFileDialog();
  if (!paths.length) return true;
  for (const filePath of paths) {
    await openDesktopPath(filePath);
  }
  return true;
}

/** Resolves `false` when nothing was saved, including a cancelled dialog. */
async function saveNativeFile(format?: DocumentFormat, suggestedName?: string, tabId?: string): Promise<boolean> {
  const bridge = window.ddoocsDesktop;
  const tab = findTab(tabId);
  if (!bridge?.isDesktop || !tab) return false;
  const fmt = format ?? tab.currentFormat;
  const defaultName = suggestedName || tab.doc.metadata.title || "제목 없는 문서";
  const target = await bridge.saveFileDialog(defaultName, fmt);
  if (!target) return false;
  await saveDesktopPath(target, fmt, tab.id);
  return true;
}

async function openRecentDoc(entry: RecentDocEntry): Promise<void> {
  const existing = state.tabs.find((t) =>
    entry.path ? t.workspacePath === entry.path : t.doc.metadata.title === entry.title && t.currentFormat === entry.format,
  );
  if (existing) {
    setActiveTab(existing.id);
    return;
  }
  if (entry.path) {
    try {
      if (entry.isDesktopPath && isDesktopMode()) {
        await openDesktopPath(entry.path);
      } else {
        await openWorkspaceFile(entry.path);
      }
      return;
    } catch {
      if (entry.snapshotDoc) {
        createNewTab(structuredClone(entry.snapshotDoc));
      }
      return;
    }
  }
  if (entry.snapshotDoc) {
    createNewTab(structuredClone(entry.snapshotDoc));
    return;
  }
  showToast("원본 파일이나 스냅샷을 찾을 수 없습니다.", "error");
}

/* ---------------------------------- Hook ---------------------------------- */

const actions = {
  goToLobby,
  goToEditor,
  createNewTab,
  openTemplate,
  setActiveTab,
  closeTab,
  updateTitle,
  updateDocument,
  updatePageSetup,
  updateRawHtml,
  convertRawHtmlToStandard,
  saveSnapshot,
  restoreSnapshot,
  togglePinRecent,
  removeRecent,
  openRecentDoc,
  addComment,
  replyComment,
  resolveComment,
  deleteComment,
  setEditorMode,
  setTheme,
  setZoom,
  setViewLayout,
  setRibbonCollapsed,
  setActiveRibbonTab,
  setLeftSidebarOpen,
  setLeftSidebarTab,
  setRightSidebarTab,
  setFormatPainter,
  showToast,
  dismissToast,
  importFile,
  exportAndDownload,
  fetchWorkspaceFiles,
  openWorkspaceFile,
  saveWorkspaceFile,
  openDesktopPath,
  saveDesktopPath,
  openNativeFile,
  saveNativeFile,
};

export type EditorStore = EditorState & typeof actions & { activeTab: DocumentTab };

const FALLBACK_TAB: DocumentTab = makeTab(createEmptyDocument());

/** Action functions are stable references and safe in effect dependency lists. */
export function useEditorStore(): EditorStore {
  const snapshot = useSyncExternalStore(subscribe, getState, getState);
  const activeTab =
    snapshot.tabs.find((tab) => tab.id === snapshot.activeTabId) ?? snapshot.tabs[0] ?? FALLBACK_TAB;
  return { ...snapshot, ...actions, activeTab };
}
