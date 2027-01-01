import { Extension, type Editor as CoreEditor } from "@tiptap/core";
import Color from "@tiptap/extension-color";
import Highlight from "@tiptap/extension-highlight";
import Link from "@tiptap/extension-link";
import Placeholder from "@tiptap/extension-placeholder";
import Subscript from "@tiptap/extension-subscript";
import Superscript from "@tiptap/extension-superscript";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import Underline from "@tiptap/extension-underline";
import { AllSelection, Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from "@tiptap/pm/state";
import { CellSelection, isInTable, selectedRect } from "@tiptap/pm/tables";
import type { EditorView } from "@tiptap/pm/view";
import { liftListItem, sinkListItem } from "@tiptap/pm/schema-list";
import { useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { documentToTiptap, tiptapToDocument } from "./ast/converter";
import ContextMenu, { safeHref } from "./components/ContextMenu";
import HtmlVisualCanvas, { type HtmlVisualCanvasProps } from "./components/HtmlVisualCanvas";
import LeftSidebar from "./components/LeftSidebar";
import { LobbyScreen } from "./components/LobbyScreen";
import MenuBar from "./components/MenuBar";
import Modals, { type ActiveModal, type InitialMath } from "./components/Modals";
import PageCanvas from "./components/PageCanvas";
import RibbonToolbar from "./components/RibbonToolbar";
import RightSidebar from "./components/RightSidebar";
import Ruler from "./components/Ruler";
import SelectionBubble from "./components/SelectionBubble";
import SlashMenu from "./components/SlashMenu";
import StatusBar from "./components/StatusBar";
import TitleBar from "./components/TitleBar";
import {
  CalloutBox,
  CommentMark,
  MathBlock,
  MathInline,
  PageBreak,
  ResizableImage,
  SmartChip,
  TrackChangeMark,
  type EditMathDetail,
} from "./extensions/CustomNodes";
import {
  applyTableBorderPreset,
  EnhancedTable,
  EnhancedTableCell,
  EnhancedTableHeader,
  EnhancedTableRow,
  type TableBorderPreset,
} from "./extensions/EnhancedTable";
import { FontStyle } from "./extensions/FontStyle";
import { Pagination } from "./extensions/Pagination";
import { ParagraphStyle } from "./extensions/ParagraphStyle";
import { isDesktopMode, useEditorStore } from "./store/useEditorStore";
import {
  DEFAULT_TEXT_STYLE,
  FORMAT_LABELS,
  type DDoocsDocument,
  type DocumentFormat,
  type PageSetup,
} from "./types/document";
import type { HtmlContextMenuEvent, HtmlEditorController } from "./types/htmlEditor";

const DEBOUNCE_MS = 150;
const INDENT_STEP_PT = 10;
const LINE_HEIGHT_STEP = 5;
const AUTHOR = "사용자";
const PLACEHOLDER = "'/'를 입력해 표·이미지·수식을 빠르게 삽입하거나 바로 작성을 시작하세요...";
const EXTENSIONS_BY_FORMAT = Object.entries(FORMAT_LABELS).flatMap(([format, meta]) =>
  meta.extensions.map((ext) => [ext, format as DocumentFormat] as const),
);
const ACCEPT = EXTENSIONS_BY_FORMAT.map(([ext]) => ext).join(",");

const formatOfName = (name: string): DocumentFormat | undefined =>
  EXTENSIONS_BY_FORMAT.find(([ext]) => name.toLowerCase().endsWith(ext))?.[1];

/* ------------------------------ Suggest mode ------------------------------ */

interface Range {
  from: number;
  to: number;
}

const suggestKey = new PluginKey<Range[]>("ddoocsSuggestMode");

/** Puts the insertion mark on the text collected by the plugin state. */
function markInsertions(state: EditorState): Transaction | null {
  const ranges = suggestKey.getState(state);
  const type = state.schema.marks.trackChange;
  if (!ranges?.length || !type) return null;
  const tr = state.tr;
  for (const { from, to } of ranges) {
    // Continues the neighbouring change so that typing stays a single suggestion.
    const neighbour = [tr.doc.resolve(from).nodeBefore, tr.doc.resolve(to).nodeAfter]
      .flatMap((node) => node?.marks ?? [])
      .find((m) => m.type === type && m.attrs.changeType === "insert" && m.attrs.changeAuthor === AUTHOR);
    const changeId: string = neighbour?.attrs.changeId ?? crypto.randomUUID();
    tr.addMark(from, to, type.create({ changeType: "insert", changeId, changeAuthor: AUTHOR }));
  }
  return tr.setMeta(suggestKey, "clear").setMeta("skipTrackChanges", true);
}

/**
 * Turns Backspace/Delete into a deletion suggestion. Returns false to keep the default behaviour
 * (block joins, node or cell selections, content that cannot carry the mark).
 */
function suggestDeletion(view: EditorView, event: KeyboardEvent): boolean {
  if (event.key !== "Backspace" && event.key !== "Delete") return false;
  // Shift+Delete is "cut"; keys pressed during an IME composition belong to the IME.
  if (event.shiftKey && event.key === "Delete") return false;
  if (view.composing || event.isComposing) return false;
  const { state } = view;
  const { selection } = state;
  const type = state.schema.marks.trackChange;
  if (!type || !(selection instanceof TextSelection || selection instanceof AllSelection)) return false;

  const backward = event.key === "Backspace";
  let { from, to } = selection;
  if (selection.empty) {
    const node = backward ? selection.$from.nodeBefore : selection.$from.nodeAfter;
    if (!node) return false;
    let size = node.nodeSize;
    if (node.isText) {
      const byWord = event.ctrlKey || event.altKey || event.metaKey;
      const pattern = byWord ? (backward ? /(\S+\s*|\s+)$/u : /^(\s*\S+|\s+)/u) : backward ? /.$/su : /^./su;
      size = node.text?.match(pattern)?.[0].length ?? size;
    }
    if (backward) from -= size;
    else to += size;
  }

  const targets: Range[] = [];
  let markable = false;
  state.doc.nodesBetween(from, to, (node, pos, parent) => {
    if (!node.isInline) return true;
    const mark = type.isInSet(node.marks);
    if (!parent?.type.allowsMarkType(type) || (!mark && node.marks.some((m) => m.type.excludes(type)))) {
      return false;
    }
    markable = true;
    if (mark?.attrs.changeType !== "delete") {
      targets.push({ from: Math.max(from, pos), to: Math.min(to, pos + node.nodeSize) });
    }
    return false;
  });
  if (!markable) return false;

  // Continues the neighbouring deletion so that repeated key presses stay a single suggestion.
  const neighbour = [state.doc.resolve(from).nodeBefore, state.doc.resolve(to).nodeAfter]
    .flatMap((node) => node?.marks ?? [])
    .find((m) => m.type === type && m.attrs.changeType === "delete" && m.attrs.changeAuthor === "나");
  const changeId: string = neighbour?.attrs.changeId ?? crypto.randomUUID();
  const tr = state.tr;
  for (const range of targets) {
    tr.addMark(range.from, range.to, type.create({ changeType: "delete", changeId, changeAuthor: "나" }));
  }
  tr.setSelection(TextSelection.near(tr.doc.resolve(backward ? from : to), backward ? -1 : 1));
  view.dispatch(tr.setMeta("skipTrackChanges", true).scrollIntoView());
  return true;
}

function createSuggestMode(isSuggesting: () => boolean) {
  return Extension.create({
    name: "suggestMode",
    // Must see Backspace/Delete before the default keymaps do.
    priority: 1000,
    addProseMirrorPlugins() {
      let view: EditorView | null = null;
      let timer: ReturnType<typeof setTimeout> | undefined;

      // Marking during an IME composition would break Hangul input, so it waits.
      const flushWhenIdle = () => {
        if (!view) return;
        if (view.composing) {
          timer = setTimeout(flushWhenIdle, 200);
          return;
        }
        const tr = markInsertions(view.state);
        if (tr) view.dispatch(tr);
      };

      return [
        new Plugin<Range[]>({
          key: suggestKey,
          state: {
            init: () => [],
            apply(tr, pending) {
              if (tr.getMeta(suggestKey) === "clear") return [];
              const next = pending
                .map((r) => ({ from: tr.mapping.map(r.from, 1), to: tr.mapping.map(r.to, -1) }))
                .filter((r) => r.to > r.from);
              const skipped =
                tr.getMeta("skipTrackChanges") || tr.getMeta("history$") || tr.getMeta("preventUpdate");
              if (!tr.docChanged || skipped || !isSuggesting()) return next;
              tr.steps.forEach((step, i) => {
                const rest = tr.mapping.slice(i + 1);
                step.getMap().forEach((_oldFrom, _oldTo, newFrom, newTo) => {
                  const from = rest.map(newFrom, -1);
                  const to = rest.map(newTo, 1);
                  if (to > from) next.push({ from, to });
                });
              });
              return next;
            },
          },
          appendTransaction: (_transactions, _oldState, newState) =>
            view?.composing ? null : markInsertions(newState),
          props: {
            handleKeyDown: (editorView, event) => isSuggesting() && suggestDeletion(editorView, event),
            handleDOMEvents: {
              compositionend: () => {
                clearTimeout(timer);
                timer = setTimeout(flushWhenIdle, 80);
                return false;
              },
            },
          },
          view(editorView) {
            view = editorView;
            return {
              destroy() {
                clearTimeout(timer);
                view = null;
              },
            };
          },
        }),
      ];
    },
  });
}

/* ------------------------------ Editor helpers ---------------------------- */

/** F5 block selection: 1 = cell, 2 = row, 3 = table. */
function selectCellBlock(editor: CoreEditor, level: number): boolean {
  const { state, view } = editor;
  if (!isInTable(state)) return false;
  const { map, tableStart, top, left } = selectedRect(state);
  const $cell = state.doc.resolve(tableStart + map.map[top * map.width + left]);
  const selection =
    level === 1
      ? new CellSelection($cell)
      : level === 2
        ? CellSelection.rowSelection($cell)
        : CellSelection.create(state.doc, tableStart + map.map[0], tableStart + map.map[map.map.length - 1]);
  view.dispatch(state.tr.setSelection(selection));
  return true;
}

/** Collapses runs of spaces outside code; returns the number of runs fixed. */
function collapseSpaces(editor: CoreEditor): number {
  const { state } = editor;
  const code = state.schema.marks.code;
  const ranges: Range[] = [];
  state.doc.descendants((node, pos) => {
    if (node.type.spec.code) return false;
    if (!node.isTextblock) return true;
    // One placeholder per inline leaf keeps string offsets equal to positions.
    const text = node.textBetween(0, node.content.size, undefined, "\ufffc");
    for (const match of text.matchAll(/[ \u00a0]{2,}/g)) {
      const from = pos + 1 + match.index + 1;
      const to = pos + 1 + match.index + match[0].length;
      if (!code || !state.doc.rangeHasMark(from - 1, to, code)) ranges.push({ from, to });
    }
    return false;
  });
  if (ranges.length) {
    const tr = state.tr;
    for (const { from, to } of ranges.reverse()) tr.delete(from, to);
    editor.view.dispatch(tr.setMeta("skipTrackChanges", true));
  }
  return ranges.length;
}

/** Prints a standalone HTML document from a hidden frame (web mode). */
function printInFrame(html: string): void {
  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden";
  frame.onload = async () => {
    const target = frame.contentWindow;
    if (!target) return frame.remove();
    await frame.contentDocument?.fonts?.ready;
    // Some browsers never fire `afterprint`, hence the timeout.
    const timer = setTimeout(() => frame.remove(), 5 * 60_000);
    target.addEventListener("afterprint", () => {
      clearTimeout(timer);
      setTimeout(() => frame.remove(), 0);
    });
    target.focus();
    target.print();
  };
  // No `allow-scripts`: printed raw HTML must never run in the app origin.
  frame.setAttribute("sandbox", "allow-same-origin allow-modals");
  frame.srcdoc = html;
  document.body.appendChild(frame);
}

const readAsDataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

/** Reads image files as data URLs and inserts them at `pos`, or over the selection. */
function insertImageFiles(
  editor: CoreEditor,
  files: File[],
  pos: number | undefined,
  isSameDocument: () => boolean,
  onError: () => void,
): Promise<void> {
  const reads = files.map(async (file) => ({
    type: "resizableImage",
    attrs: { src: await readAsDataUrl(file), alt: file.name },
  }));
  return Promise.all(reads).then((nodes) => {
    // A document switch during the read must not receive the images.
    if (editor.isDestroyed || !editor.isEditable || !isSameDocument()) return;
    const chain = editor.chain().focus();
    if (pos === undefined) chain.insertContent(nodes).run();
    else chain.insertContentAt(Math.min(pos, editor.state.doc.content.size), nodes).run();
  }, onError);
}

/** Tab / Shift+Tab inside the body. Returns false to keep the default (table cell movement). */
function handleTab(view: EditorView, event: KeyboardEvent): boolean {
  if (event.key !== "Tab" || event.ctrlKey || event.metaKey || event.altKey) return false;
  if (view.composing || event.isComposing) return false;
  const { state } = view;
  if (isInTable(state)) return false;
  const { $from, empty, from, to } = state.selection;

  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const { type } = $from.node(depth);
    if (type.name !== "listItem" && type.name !== "taskItem") continue;
    const command = event.shiftKey ? liftListItem(type) : sinkListItem(type);
    command(state, view.dispatch);
    return true;
  }

  if (!$from.parent.isTextblock) return false;
  if ($from.parent.type.spec.code) {
    if (!event.shiftKey) view.dispatch(state.tr.insertText("  ").scrollIntoView());
    return true;
  }

  if (empty && !event.shiftKey && $from.parentOffset > 0) {
    view.dispatch(state.tr.insertText("\t").scrollIntoView());
    return true;
  }

  const delta = event.shiftKey ? -INDENT_STEP_PT : INDENT_STEP_PT;
  const tr = state.tr;
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.name !== "paragraph" && node.type.name !== "heading") return true;
    const left: number = node.attrs.indentLeftPt ?? 0;
    const next = Math.max(0, left + delta);
    if (next !== left) tr.setNodeMarkup(pos, undefined, { ...node.attrs, indentLeftPt: next });
    return false;
  });
  if (tr.docChanged) view.dispatch(tr.scrollIntoView());
  return true;
}

/** Shows the find panel, optionally pre-filled with `query`. */
function openFindPanel(showPanel: () => void, query?: string): void {
  showPanel();
  // The panel may not be mounted yet.
  setTimeout(() => window.dispatchEvent(new CustomEvent("ddoocs:find", { detail: { query } })), 0);
}

/* ----------------------------------- App ---------------------------------- */

export default function App() {
  const store = useEditorStore();
  const { activeView, activeTab, editorMode, theme, zoom, toast } = store;
  const storeRef = useRef(store);
  storeRef.current = store;

  const [activeModal, setActiveModal] = useState<ActiveModal>(null);
  const [initialMath, setInitialMath] = useState<InitialMath | null>(null);
  const [pageMetrics, setPageMetrics] = useState({ current: 1, total: 1 });
  const [f5Level, setF5Level] = useState(0);
  const [dragging, setDragging] = useState(false);
  const [closingUnsaved, setClosingUnsaved] = useState(false);
  const [savingBeforeClose, setSavingBeforeClose] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const modalRef = useRef(activeModal);
  modalRef.current = activeModal;
  const closingRef = useRef(closingUnsaved);
  closingRef.current = closingUnsaved;

  const [htmlController, setHtmlController] = useState<HtmlEditorController | null>(null);
  const htmlControllerRef = useRef<HtmlEditorController | null>(null);
  htmlControllerRef.current = htmlController;
  const isRawHtml = Boolean(activeTab.doc.rawHtml);
  const [htmlContextMenu, setHtmlContextMenu] = useState<HtmlContextMenuEvent | null>(null);
  const slashKeyHandlerRef = useRef<((key: "ArrowUp" | "ArrowDown" | "Enter" | "Escape") => boolean) | null>(null);
  /** Page setup the raw HTML already reflects; only later changes are written into it. */
  const userPageSetupRef = useRef<{ tabId: string; setup: PageSetup } | null>(null);

  const handleHtmlControllerReady = useCallback((controller: HtmlEditorController | null) => {
    htmlControllerRef.current = controller;
    setHtmlController(controller);
  }, []);

  useEffect(() => {
    if (!isRawHtml || activeView !== "editor") setHtmlController(null);
  }, [isRawHtml, activeView]);

  useEffect(() => {
    setHtmlContextMenu(null);
  }, [activeTab.id, activeView, isRawHtml]);

  useEffect(() => {
    if (!isRawHtml || !htmlController) return;
    const setup = activeTab.doc.pageSetup;
    const previous = userPageSetupRef.current;
    userPageSetupRef.current = { tabId: activeTab.id, setup };
    if (previous?.tabId === activeTab.id && JSON.stringify(previous.setup) !== JSON.stringify(setup)) {
      htmlController.applyPageSetup(setup);
    }
  }, [isRawHtml, htmlController, activeTab.id, activeTab.doc.pageSetup]);

  /** Which tab and which `blocks` array the editor currently shows. */
  const loadedRef = useRef<{ tabId: string; blocks: unknown } | null>(null);
  const pendingRef = useRef<{ editor: CoreEditor; tabId: string; timer: ReturnType<typeof setTimeout> } | null>(null);

  const cancelPending = useCallback(() => {
    clearTimeout(pendingRef.current?.timer);
    pendingRef.current = null;
  }, []);

  /** Writes the editor content to the tab it was loaded from and returns what was written. */
  const flush = useCallback((): { tabId: string; doc: DDoocsDocument } | null | undefined => {
    const pending = pendingRef.current;
    const { activeTab: active } = storeRef.current;
    const controller = htmlControllerRef.current;
    // A pending Tiptap edit belongs to a block document and is written first.
    if (!pending && active.doc.rawHtml && controller) {
      const latest = controller.flush();
      if (latest === null || latest === active.doc.rawHtml) return null;
      return { tabId: active.id, doc: { ...active.doc, rawHtml: latest } };
    }
    if (!pending) return;
    cancelPending();
    const tab = storeRef.current.tabs.find((t) => t.id === pending.tabId);
    if (!tab || pending.editor.isDestroyed) return;
    const json = pending.editor.getJSON();
    const doc = tiptapToDocument(json, tab.doc);
    loadedRef.current = { tabId: tab.id, blocks: doc.blocks };
    storeRef.current.updateDocument(doc, tab.id, json);
    return { tabId: tab.id, doc };
  }, [cancelPending]);

  const extensions = useMemo(
    () => [
      StarterKit.configure({ heading: { levels: [1, 2, 3, 4, 5, 6] } }),
      Underline,
      FontStyle,
      Color,
      Highlight.configure({ multicolor: true }),
      ParagraphStyle,
      EnhancedTable.configure({ resizable: true }),
      EnhancedTableRow,
      EnhancedTableCell,
      EnhancedTableHeader,
      TaskList,
      TaskItem.configure({ nested: true }),
      Link.configure({ openOnClick: false }),
      Subscript,
      Superscript,
      Placeholder.configure({ placeholder: PLACEHOLDER }),
      ResizableImage,
      PageBreak,
      Pagination,
      MathInline,
      MathBlock,
      CalloutBox,
      SmartChip,
      CommentMark,
      TrackChangeMark,
      createSuggestMode(() => storeRef.current.editorMode === "suggest"),
    ],
    [],
  );

  const editorRef = useRef<CoreEditor | null>(null);

  const editor = useEditor({
    extensions,
    editorProps: {
      handleKeyDown: handleTab,
      handlePaste: (_view, event) => {
        const current = editorRef.current;
        if (!current || storeRef.current.editorMode === "view") return false;
        // Office/Excel puts both HTML/text and a screenshot image on the clipboard; prefer structured content.
        const htmlText = event.clipboardData?.getData("text/html") ?? "";
        const plainText = event.clipboardData?.getData("text/plain") ?? "";
        if (htmlText.trim() || plainText.trim()) return false;
        const files = Array.from(event.clipboardData?.items ?? [])
          .filter((item) => item.kind === "file" && item.type.startsWith("image/"))
          .map((item) => item.getAsFile())
          .filter((file): file is File => file !== null);
        if (!files.length) return false;
        event.preventDefault();
        const tabId = loadedRef.current?.tabId;
        void insertImageFiles(
          current,
          files,
          undefined,
          () => loadedRef.current?.tabId === tabId,
          () => storeRef.current.showToast("이미지를 읽을 수 없습니다.", "error"),
        );
        return true;
      },
      handleClick: (_view, _pos, event) => {
        if (event.button !== 0) return false;
        if (!(event.ctrlKey || event.metaKey || storeRef.current.editorMode === "view")) return false;
        const anchor = event.target instanceof Element ? event.target.closest("a[href]") : null;
        const url = safeHref(anchor?.getAttribute("href"));
        if (!url) return false;
        window.open(url, "_blank", "noopener,noreferrer");
        return true;
      },
      handleDOMEvents: {
        // Links never navigate the app itself; `handleClick` opens them.
        click: (_view, event) => {
          if (event.target instanceof Element && event.target.closest("a[href]")) event.preventDefault();
          return false;
        },
      },
    },
    onUpdate:({ editor: current }) => {
      const tabId = loadedRef.current?.tabId;
      if (!tabId) return;
      cancelPending();
      pendingRef.current = { editor: current, tabId, timer: setTimeout(flush, DEBOUNCE_MS) };
    },
  });
  editorRef.current = editor;

  /* ------------------------------ Synchronization --------------------------- */

  useEffect(() => {
    const bridge = window.ddoocsDesktop;
    if (!bridge?.onOpenExternalFile) return;
    return bridge.onOpenExternalFile((filePath) => {
      flush();
      storeRef.current.openDesktopPath(filePath).catch(() => {});
    });
  }, [flush]);

  useEffect(() => {
    if (!editor || storeRef.current.activeView !== "editor" || !storeRef.current.tabs.length) return;
    // Outside React's commit, because React node views render synchronously.
    queueMicrotask(() => {
      if (editor.isDestroyed) return;
      const { activeTab: tab } = storeRef.current;
      const loaded = loadedRef.current;
      // Raw HTML is shown by `HtmlVisualCanvas`; the hidden editor is not refilled.
      if (tab.doc.rawHtml) {
        if (pendingRef.current?.tabId === tab.id) cancelPending();
        else if (pendingRef.current) flush();
        setF5Level(0);
        return;
      }
      // Title, page setup and comment edits keep `blocks`, so the cursor stays put.
      if (loaded?.tabId === tab.id && loaded.blocks === tab.doc.blocks) return;
      // Unsaved typing goes to the previous tab; an external change to this tab wins.
      if (loaded && loaded.tabId !== tab.id) flush();
      else cancelPending();
      loadedRef.current = { tabId: tab.id, blocks: tab.doc.blocks };

      // A fresh state empties the undo history, which must not cross documents.
      editor.view.updateState(
        editor.state.reconfigure({ plugins: [] }).reconfigure({ plugins: editor.state.plugins }),
      );
      editor
        .chain()
        .setMeta("addToHistory", false)
        .setMeta("skipTrackChanges", true)
        .setContent(tab.tiptapJson ?? documentToTiptap(tab.doc), false)
        .run();
      setF5Level(0);
    });
  }, [editor, activeView, activeTab.id, activeTab.doc, flush, cancelPending]);

  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      // `storeRef` is not re-rendered yet, so a just-flushed edit counts as dirty on its own.
      const flushed = flush();
      if (isDesktopMode() || !(flushed || storeRef.current.tabs.some((t) => t.dirty))) return;
      event.preventDefault();
      event.returnValue = "";
    };
    // Capture phase: runs before the store's own `beforeunload` persistence.
    window.addEventListener("beforeunload", onBeforeUnload, true);
    return () => window.removeEventListener("beforeunload", onBeforeUnload, true);
  }, [flush]);

  useEffect(() => {
    const bridge = window.ddoocsDesktop;
    if (!bridge?.onRequestClose) return;
    return bridge.onRequestClose(() => {
      const flushed = flush();
      if (flushed || storeRef.current.tabs.some((t) => t.dirty)) setClosingUnsaved(true);
      else bridge.confirmClose?.();
    });
  }, [flush]);

  useEffect(() => {
    editor?.setEditable(editorMode !== "view", false);
  }, [editor, editorMode]);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", theme === "dark");
    document.documentElement.classList.toggle("theme-sepia", theme === "sepia");
  }, [theme]);

  /* ---------------------------------- Actions ------------------------------- */

  const openModal = useCallback(
    (name: Exclude<ActiveModal, null>) => {
      flush();
      setInitialMath(null);
      setActiveModal(name);
    },
    [flush],
  );
  const closeModal = useCallback(() => {
    setActiveModal(null);
    setInitialMath(null);
  }, []);

  const openFile = useCallback(() => {
    if (isDesktopMode()) {
      flush();
      storeRef.current.openNativeFile().catch(() => {});
      return;
    }
    fileRef.current?.click();
  }, [flush]);

  const importDocument = useCallback(
    (file: File) => {
      flush();
      // The store reports failures with a toast.
      storeRef.current.importFile(file).catch(() => {});
    },
    [flush],
  );

  const onFileChosen = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (file) importDocument(file);
  };

  const save = useCallback(() => {
    flush();
    const {
      activeTab: tab,
      saveWorkspaceFile,
      saveDesktopPath,
      saveNativeFile,
      exportAndDownload,
    } = storeRef.current;
    const path = tab.workspacePath;
    if (isDesktopMode()) {
      const request =
        path && /^([A-Za-z]:\\|\/)/.test(path)
          ? saveDesktopPath(path, formatOfName(path) ?? tab.currentFormat)
          : saveNativeFile(tab.currentFormat);
      request.catch(() => {});
      return;
    }
    // A workspace file keeps the format of its extension.
    const request = path
      ? saveWorkspaceFile(path, formatOfName(path) ?? tab.currentFormat)
      : exportAndDownload(tab.currentFormat);
    request.catch(() => {});
  }, [flush]);

  const print = useCallback(async () => {
    const flushed = flush();
    const { activeTab: tab } = storeRef.current;
    // The store snapshot in `storeRef` is not re-rendered yet right after `flush`.
    const doc = flushed?.tabId === tab.id ? flushed.doc : tab.doc;

    let html: string;
    try {
      const response = await fetch("/api/documents/render-html", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(doc),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      html = await response.text();
    } catch {
      storeRef.current.showToast("인쇄용 문서를 만들지 못해 화면 인쇄로 대신합니다.", "error");
      window.print();
      return;
    }

    const printHtml = window.ddoocsDesktop?.printHtml;
    if (!printHtml) {
      printInFrame(html);
      return;
    }
    try {
      // `false` also means the user cancelled the dialog, so it is not reported.
      await printHtml(html);
    } catch {
      storeRef.current.showToast("인쇄하지 못했습니다.", "error");
    }
  }, [flush]);

  const handleHtmlShortcut = useCallback(
    (action: Parameters<HtmlVisualCanvasProps["onShortcut"]>[0]) => {
      if (modalRef.current || closingRef.current) return;
      const actions: Record<typeof action, () => void> = {
        save,
        saveAs: () => openModal("save"),
        open: openFile,
        print: () => void print(),
        find: () => openFindPanel(() => storeRef.current.setRightSidebarTab("find")),
        newTab: () => {
          flush();
          storeRef.current.createNewTab();
        },
      };
      actions[action]();
    },
    [save, openModal, openFile, print, flush],
  );

  const runCleanup = useCallback(() => {
    let count: number;
    if (storeRef.current.activeTab.doc.rawHtml) {
      const controller = htmlControllerRef.current;
      if (!controller || storeRef.current.editorMode === "view") return;
      count = controller.collapseSpaces();
    } else {
      if (!editor || !editor.isEditable) return;
      count = collapseSpaces(editor);
    }
    storeRef.current.showToast(
      count ? `겹공백 ${count}곳을 정리했습니다.` : "정리할 겹공백이 없습니다.",
      count ? "success" : "info",
    );
  }, [editor]);

  const applyBorder = useCallback(
    (preset: TableBorderPreset) => {
      if (storeRef.current.activeTab.doc.rawHtml) {
        if (storeRef.current.editorMode !== "view") htmlControllerRef.current?.applyTableBorderPreset(preset);
      } else if (editor) {
        applyTableBorderPreset(editor, preset);
      }
    },
    [editor],
  );

  /* ------------------------------ Unsaved close ----------------------------- */

  const discardAndClose = () => {
    setClosingUnsaved(false);
    window.ddoocsDesktop?.confirmClose?.();
  };

  const saveAndClose = async () => {
    setSavingBeforeClose(true);
    try {
      flush();
      const { tabs, saveDesktopPath, saveNativeFile } = storeRef.current;
      for (const tab of tabs.filter((t) => t.dirty)) {
        const path = tab.workspacePath;
        if (path && /^([A-Za-z]:\\|\/)/.test(path)) {
          await saveDesktopPath(path, formatOfName(path) ?? tab.currentFormat, tab.id);
        } else if (!(await saveNativeFile(tab.currentFormat, tab.doc.metadata.title, tab.id))) {
          return;
        }
      }
      discardAndClose();
    } catch {
      // The store already shows an error toast; the dialog stays open for a retry.
    } finally {
      setSavingBeforeClose(false);
    }
  };

  useEffect(() => {
    if (!closingUnsaved) return;
    const onEscape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (!savingBeforeClose) setClosingUnsaved(false);
    };
    window.addEventListener("keydown", onEscape, true);
    return () => window.removeEventListener("keydown", onEscape, true);
  }, [closingUnsaved, savingBeforeClose]);

  /* ---------------------------- Keyboard and events ------------------------- */

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = event.ctrlKey || event.metaKey;
      let action: (() => void) | undefined;

      // Tiptap commands must not reach the hidden editor while raw HTML is shown.
      const raw = Boolean(storeRef.current.activeTab.doc.rawHtml);
      const editable = !!editor && !raw && storeRef.current.editorMode !== "view";
      const openFind = () => {
        let query: string | undefined;
        if (!raw && editor && !editor.state.selection.empty) {
          const { from, to } = editor.state.selection;
          const text = editor.state.doc.textBetween(from, to, "\n");
          if (text && text.length <= 100 && !text.includes("\n")) query = text;
        }
        openFindPanel(() => storeRef.current.setRightSidebarTab("find"), query);
      };

      if (mod && !event.altKey) {
        const current = storeRef.current;
        if (event.shiftKey) {
          const align = (value: "left" | "center" | "right" | "justify") =>
            editable ? () => editor.commands.setParagraphAlign(value) : undefined;
          if (event.code === "KeyS") action = () => openModal("save");
          // Only with the body focused, so inputs keep their own plain paste.
          if (event.code === "KeyV" && editable && editor.view.hasFocus()) {
            action = () => {
              navigator.clipboard.readText().then(
                (text) => {
                  if (text && !editor.isDestroyed) editor.view.pasteText(text);
                },
                () => storeRef.current.showToast("클립보드를 읽을 수 없습니다. Ctrl+V를 사용하세요.", "error"),
              );
            };
          }
          if (event.code === "KeyL") action = align("left");
          if (event.code === "KeyE") action = align("center");
          if (event.code === "KeyR") action = align("right");
          if (event.code === "KeyJ") action = align("justify");
        } else {
          const stepFontSize = (delta: number) =>
            editable
              ? () => {
                  const size: number =
                    editor.getAttributes("textStyle").fontSizePt ?? DEFAULT_TEXT_STYLE.fontSizePt;
                  editor.commands.setFontSizePt(Math.max(1, size + delta));
                }
              : undefined;
          const closeActiveTab = () => {
            if (current.activeView !== "editor") return;
            const flushed = flush();
            const tab = current.activeTab;
            const dirty = tab.dirty || flushed?.tabId === tab.id;
            const title = tab.doc.metadata.title || "제목 없는 문서";
            if (dirty && !window.confirm(`'${title}' 문서에 저장하지 않은 변경 사항이 있습니다. 닫을까요?`)) return;
            current.closeTab(tab.id);
          };
          const shortcuts: Record<string, (() => void) | undefined> = {
            BracketRight: stepFontSize(1),
            BracketLeft: stepFontSize(-1),
            KeyW: closeActiveTab,
            F10: () => {
              if (current.editorMode !== "view") openModal("symbol");
            },
            KeyS: save,
            KeyO: openFile,
            KeyN: () => {
              flush();
              current.createNewTab();
            },
            KeyP: print,
            KeyF: openFind,
            KeyH: openFind,
            KeyK: () => {
              if (current.editorMode !== "view") openModal("link");
            },
            Equal: () => current.setZoom(current.zoom + 10),
            NumpadAdd: () => current.setZoom(current.zoom + 10),
            Minus: () => current.setZoom(current.zoom - 10),
            NumpadSubtract: () => current.setZoom(current.zoom - 10),
            Digit0: () => current.setZoom(100),
            Numpad0: () => current.setZoom(100),
          };
          action = shortcuts[event.code];
        }
      } else if (mod && event.altKey && !event.shiftKey && event.code === "KeyM" && editable) {
        action = () => openModal("comment");
      } else if (!mod && event.altKey && event.shiftKey && !raw && editor?.isEditable) {
        if (event.code === "KeyA") action = () => editor.commands.adjustLineHeightPct(LINE_HEIGHT_STEP);
        if (event.code === "KeyZ") action = () => editor.commands.adjustLineHeightPct(-LINE_HEIGHT_STEP);
      }

      if (!action) return;
      event.preventDefault();
      event.stopPropagation();
      // An open dialog only swallows the browser's own shortcut.
      if (!modalRef.current && !closingRef.current) action();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [editor, save, openFile, openModal, print, flush]);

  useEffect(() => {
    const onWheel = (event: WheelEvent) => {
      if (!(event.ctrlKey || event.metaKey)) return;
      if (storeRef.current.activeView !== "editor") return;
      // `HtmlVisualCanvas` zooms on its own container; do not zoom twice.
      if (event.defaultPrevented && storeRef.current.activeTab.doc.rawHtml) return;
      event.preventDefault();
      const step = event.deltaY < 0 ? 10 : -10;
      storeRef.current.setZoom(storeRef.current.zoom + step);
    };
    window.addEventListener("wheel", onWheel, { passive: false });
    return () => window.removeEventListener("wheel", onWheel);
  }, []);

  useEffect(() => {
    if (!editor) return;
    let level = 0;
    let block: CellSelection | null = null;
    const update = (next: number) => {
      level = next;
      setF5Level(next);
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (event.key === "F5") {
        const next = Math.min(3, level + 1);
        if (!selectCellBlock(editor, next)) return;
        block = editor.state.selection as CellSelection;
        update(next);
      } else if (event.key === "Escape" && level > 0) {
        const { state, view } = editor;
        if (state.selection instanceof CellSelection) {
          const $cell = state.selection.$anchorCell;
          view.dispatch(state.tr.setSelection(TextSelection.near(state.doc.resolve($cell.pos + 1))));
        }
        update(0);
      } else {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
    };
    const onSelection = () => {
      if (level > 0 && !(block && editor.state.selection.eq(block))) update(0);
    };

    const dom = editor.view.dom;
    dom.addEventListener("keydown", onKeyDown, true);
    editor.on("selectionUpdate", onSelection);
    return () => {
      dom.removeEventListener("keydown", onKeyDown, true);
      editor.off("selectionUpdate", onSelection);
    };
  }, [editor, activeTab.id]);

  useEffect(() => {
    const onEditMath = (event: Event) => {
      const { latex, displayMode, pos } = (event as CustomEvent<EditMathDetail>).detail;
      flush();
      setInitialMath({ latex, mode: displayMode ? "block" : "inline", pos });
      setActiveModal("math");
    };
    window.addEventListener("ddoocs:edit-math", onEditMath);
    return () => window.removeEventListener("ddoocs:edit-math", onEditMath);
  }, [flush]);

  useEffect(() => {
    // Drags that start inside the page (moving text or images) are left alone.
    let internal = false;
    const isFileDrag = (event: DragEvent) => !internal && !!event.dataTransfer?.types.includes("Files");

    const onDragStart = () => {
      internal = true;
    };
    const onDragEnd = () => {
      internal = false;
    };
    const onDragOver = (event: DragEvent) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      setDragging(true);
    };
    const onDragLeave = (event: DragEvent) => {
      if (!event.relatedTarget) setDragging(false);
    };
    const onDrop = (event: DragEvent) => {
      if (!isFileDrag(event)) return;
      event.preventDefault();
      event.stopPropagation();
      setDragging(false);
      const files = Array.from(event.dataTransfer?.files ?? []);
      const { activeView: view, editorMode: mode, showToast, activeTab: tab } = storeRef.current;
      const raw = Boolean(tab.doc.rawHtml);
      const controller = htmlControllerRef.current;
      const takesImages = view === "editor" && mode !== "view" && (!raw || !!controller);
      const images = takesImages ? files.filter((file) => file.type.startsWith("image/")) : [];
      const documents = files.filter((file) => !images.includes(file) && formatOfName(file.name));
      if (!documents.length && !images.length) {
        showToast("지원하지 않는 파일 형식입니다.", "error");
        return;
      }
      if (raw && controller && images.length) {
        void Promise.all(images.map(readAsDataUrl))
          .then(
            (sources) => {
              // A document switch during the read must not receive the images.
              if (htmlControllerRef.current !== controller || storeRef.current.activeTab.id !== tab.id) return;
              sources.forEach((src, i) => controller.insertImage(src, images[i].name));
            },
            () => showToast("이미지를 읽을 수 없습니다.", "error"),
          )
          .then(() => documents.forEach(importDocument));
        return;
      }
      if (editor && images.length) {
        const pos = editor.view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
        const tabId = loadedRef.current?.tabId;
        // Documents open only after the images are in, so the tab cannot change in between.
        void insertImageFiles(
          editor,
          images,
          pos,
          () => loadedRef.current?.tabId === tabId,
          () => showToast("이미지를 읽을 수 없습니다.", "error"),
        ).then(() => documents.forEach(importDocument));
        return;
      }
      documents.forEach(importDocument);
    };

    const listeners = [
      ["dragstart", onDragStart],
      ["dragend", onDragEnd],
      ["dragenter", onDragOver],
      ["dragover", onDragOver],
      ["dragleave", onDragLeave],
      ["drop", onDrop],
    ] as const;
    listeners.forEach(([type, listener]) => window.addEventListener(type, listener, true));
    return () => listeners.forEach(([type, listener]) => window.removeEventListener(type, listener, true));
  }, [editor, importDocument]);

  useEffect(() => {
    const onEditImage = () => openModal("image");
    window.addEventListener("ddoocs:edit-image", onEditImage);
    return () => window.removeEventListener("ddoocs:edit-image", onEditImage);
  }, [openModal]);

  /* ----------------------------------- Layout ------------------------------- */

  const activeHtmlController = isRawHtml ? htmlController : null;
  const setup = activeTab.doc.pageSetup;
  const landscape = setup.orientation === "landscape";
  const pageWidthMm = landscape ? Math.max(setup.widthMm, setup.heightMm) : setup.widthMm;
  const pageHeightMm = landscape ? Math.min(setup.widthMm, setup.heightMm) : setup.heightMm;

  const toastEl = toast && (
    <div
      role={toast.type === "error" ? "alert" : "status"}
      className={`fixed bottom-10 right-4 z-[70] flex max-w-sm items-start gap-3 rounded-lg px-4 py-2.5 text-sm text-white shadow-xl print:hidden ${
        toast.type === "error" ? "bg-red-600" : toast.type === "success" ? "bg-emerald-600" : "bg-slate-800"
      }`}
    >
      <span className="break-words">{toast.message}</span>
      <button type="button" aria-label="알림 닫기" onClick={store.dismissToast} className="opacity-70 hover:opacity-100">
        ✕
      </button>
    </div>
  );

  const dropOverlayEl = dragging && (
    <div className="pointer-events-none fixed inset-0 z-[60] flex items-center justify-center bg-blue-600/15 backdrop-blur-[1px] print:hidden">
      <div className="rounded-xl border-2 border-dashed border-blue-600 bg-white px-8 py-6 text-center text-slate-800 shadow-xl dark:bg-slate-800 dark:text-slate-100">
        <p className="text-base font-semibold">파일을 놓으면 문서를 엽니다</p>
        <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">{ACCEPT.replaceAll(",", "  ")}</p>
      </div>
    </div>
  );

  const closeButton = "rounded-md px-3 py-1.5 text-sm font-medium disabled:cursor-not-allowed disabled:opacity-50";
  const closeConfirmEl = closingUnsaved && (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-900/50 p-4 print:hidden">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="ddoocs-unsaved-title"
        className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-5 text-slate-800 shadow-2xl dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 [.theme-sepia_&]:border-[#d8c9a8] [.theme-sepia_&]:bg-[#f4ecd8] [.theme-sepia_&]:text-[#43342a]"
      >
        <h2 id="ddoocs-unsaved-title" className="text-base font-semibold">
          저장하지 않은 변경 사항이 있습니다
        </h2>
        <ul className="mt-3 max-h-48 space-y-1 overflow-y-auto text-sm">
          {store.tabs
            .filter((tab) => tab.dirty)
            .map((tab) => (
              <li key={tab.id} className="break-words">
                • {tab.doc.metadata.title || "제목 없는 문서"}
              </li>
            ))}
        </ul>
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <button
            type="button"
            autoFocus
            disabled={savingBeforeClose}
            onClick={() => setClosingUnsaved(false)}
            className={`${closeButton} border border-slate-300 hover:bg-slate-100 dark:border-slate-600 dark:hover:bg-slate-700 [.theme-sepia_&]:border-[#c9b78f] [.theme-sepia_&]:hover:bg-[#e9e0cf]`}
          >
            취소
          </button>
          <button
            type="button"
            disabled={savingBeforeClose}
            onClick={discardAndClose}
            className={`${closeButton} bg-red-600 text-white hover:bg-red-700`}
          >
            저장하지 않고 종료
          </button>
          <button
            type="button"
            disabled={savingBeforeClose}
            onClick={() => void saveAndClose()}
            className={`${closeButton} bg-blue-600 text-white hover:bg-blue-700`}
          >
            저장 후 종료
          </button>
        </div>
      </div>
    </div>
  );

  if (activeView === "lobby" || !store.tabs.length) {
    return (
      <>
        <LobbyScreen onOpenFile={openFile} />
        <input ref={fileRef} type="file" accept={ACCEPT} className="hidden" onChange={onFileChosen} />
        {dropOverlayEl}
        {closeConfirmEl}
        {toastEl}
      </>
    );
  }

  return (
    <div className="ddoocs-app flex h-screen flex-col overflow-hidden bg-white text-slate-800 dark:bg-slate-900 dark:text-slate-100 [.theme-sepia_&]:bg-[#f4ecd8] [.theme-sepia_&]:text-[#43342a]">
      <style>{`@page { size: ${pageWidthMm}mm ${pageHeightMm}mm; margin: ${setup.marginTopMm}mm ${setup.marginRightMm}mm ${setup.marginBottomMm}mm ${setup.marginLeftMm}mm; }`}</style>

      <TitleBar onOpenFile={openFile} onSave={save} onOpenSaveModal={() => openModal("save")} onPrint={print} />
      <MenuBar
        editor={editor}
        onOpenFile={openFile}
        onOpenSaveModal={() => openModal("save")}
        onSave={save}
        onPrint={print}
        onOpenModal={openModal}
        onRunCleanup={runCleanup}
        onOpenTableDialog={() => openModal("table")}
        onApplyBorderPreset={applyBorder}
        htmlController={activeHtmlController}
      />
      <RibbonToolbar
        editor={editor}
        htmlController={activeHtmlController}
        onOpenModal={openModal}
        onRunCleanup={runCleanup}
        onAddComment={() => openModal("comment")}
        onInsertImage={() => openModal("image")}
        onEditLink={() => openModal("link")}
      />

      <div className="flex min-h-0 flex-1">
        <LeftSidebar editor={editor} htmlController={activeHtmlController} />
        <main className="ddoocs-canvas flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="shrink-0 overflow-hidden bg-[#eef1f5] dark:bg-[#0f172a] [.theme-sepia_&]:bg-[#e9e0cf] print:hidden">
            <Ruler
              widthMm={pageWidthMm}
              zoom={zoom}
              marginLeftMm={setup.marginLeftMm}
              marginRightMm={setup.marginRightMm}
              onMarginChange={(marginLeftMm, marginRightMm) => {
                store.updatePageSetup({ marginLeftMm, marginRightMm });
                const controller = htmlControllerRef.current;
                if (!isRawHtml || !controller) return;
                const { id, doc } = storeRef.current.activeTab;
                const next = { ...doc.pageSetup, marginLeftMm, marginRightMm };
                userPageSetupRef.current = { tabId: id, setup: next };
                controller.applyPageSetup(next);
              }}
            />
          </div>
          {isRawHtml ? (
            <HtmlVisualCanvas
              tabId={activeTab.id}
              rawHtml={activeTab.doc.rawHtml!}
              zoom={zoom}
              editorMode={editorMode}
              onChangeRawHtml={store.updateRawHtml}
              onControllerReady={handleHtmlControllerReady}
              onPageMetrics={(current, total) => setPageMetrics({ current, total })}
              onZoomDelta={(delta) => storeRef.current.setZoom(storeRef.current.zoom + delta)}
              onShortcut={handleHtmlShortcut}
              onContextMenu={setHtmlContextMenu}
              onEditMath={({ latex, mode, id }) => {
                flush();
                setInitialMath({ latex, mode, htmlMathId: id });
                setActiveModal("math");
              }}
              onDetectedPageSetup={(partial) => {
                const tab = storeRef.current.tabs.find((t) => t.id === activeTab.id);
                if (!tab) return;
                // Recorded as already reflected, so it is not written back as a user change.
                userPageSetupRef.current = { tabId: tab.id, setup: { ...tab.doc.pageSetup, ...partial } };
                storeRef.current.syncDetectedPageSetup(tab.id, partial);
              }}
              onSlashKey={(key) => slashKeyHandlerRef.current?.(key) ?? false}
            />
          ) : (
            <PageCanvas editor={editor} onPageMetrics={(current, total) => setPageMetrics({ current, total })} />
          )}
          {/* A stable wrapper: the bubble menus detach their own DOM nodes. */}
          <div className="contents">
            <SlashMenu
              editor={editor}
              htmlController={activeHtmlController}
              onRegisterSlashKey={(fn) => {
                slashKeyHandlerRef.current = fn;
              }}
              onInsertImage={() => openModal("image")}
              onOpenMath={() => openModal("math")}
            />
            <SelectionBubble
              editor={editor}
              htmlController={activeHtmlController}
              onAddComment={() => openModal("comment")}
              onEditLink={() => openModal("link")}
            />
            <ContextMenu
              editor={editor}
              htmlController={activeHtmlController}
              externalMenu={isRawHtml ? htmlContextMenu : null}
              onCloseExternal={() => setHtmlContextMenu(null)}
              onOpenModal={openModal}
              onApplyBorderPreset={applyBorder}
              onAddComment={() => openModal("comment")}
            />
          </div>
        </main>
        <RightSidebar editor={editor} htmlController={activeHtmlController} />
      </div>

      <StatusBar
        editor={editor}
        htmlController={activeHtmlController}
        currentPage={pageMetrics.current}
        totalPages={pageMetrics.total}
        f5Level={f5Level}
        onOpenWordCount={() => openModal("wordCount")}
      />

      <Modals
        activeModal={activeModal}
        onClose={closeModal}
        editor={editor}
        initialMath={initialMath}
        htmlController={activeHtmlController}
      />

      <input ref={fileRef} type="file" accept={ACCEPT} className="hidden" onChange={onFileChosen} />
      {dropOverlayEl}
      {closeConfirmEl}
      {toastEl}
    </div>
  );
}
