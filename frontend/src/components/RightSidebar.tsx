import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { Check, ChevronDown, ChevronUp, FileUp, RotateCcw, Trash2, X } from "lucide-react";
import { useEffect, useMemo, useReducer, useRef, useState, type KeyboardEvent } from "react";
import { useEditorStore, type RightSidebarTab } from "../store/useEditorStore";
import type { CommentNode } from "../types/document";
import type { HtmlEditorController } from "../types/htmlEditor";

export interface RightSidebarProps {
  editor: Editor | null;
  htmlController?: HtmlEditorController | null;
}

const TITLES: Record<Exclude<RightSidebarTab, null>, string> = {
  comments: "댓글 / 변경 추적",
  find: "찾기 및 바꾸기",
  pdf: "PDF 원본 대조",
};

const BORDER = "border-slate-200 dark:border-slate-700 [.theme-sepia_&]:border-[#d9ccab]";
const HOVER = "enabled:hover:bg-slate-100 dark:enabled:hover:bg-slate-800 [.theme-sepia_&]:enabled:hover:bg-[#e9dfc6]";
const CARD = `rounded-md border p-2 ${BORDER} [.theme-sepia_&]:bg-[#fbf6e9]`;
const FIELD = `w-full rounded border bg-white px-2 py-1 text-xs outline-none focus:border-blue-500 dark:bg-slate-800 ${BORDER} [.theme-sepia_&]:bg-[#fbf6e9]`;
const BUTTON = `inline-flex items-center justify-center gap-1 rounded border px-2 py-1 text-xs disabled:opacity-40 ${BORDER} ${HOVER}`;
const PRIMARY =
  "inline-flex items-center justify-center gap-1 rounded bg-blue-600 px-2 py-1 text-xs text-white enabled:hover:bg-blue-700 disabled:opacity-40 [.theme-sepia_&]:bg-[#8a5a1f]";
const EMPTY = "py-4 text-center text-xs text-slate-400";

const formatTime = (iso: string) => new Date(iso).toLocaleString("ko-KR", { dateStyle: "short", timeStyle: "short" });

/** Enter that only finishes a Hangul composition is not a submit. */
const isSubmit = (event: KeyboardEvent) => event.key === "Enter" && !event.nativeEvent.isComposing;

/** Selects a range and scrolls to it without taking focus from the panel. */
function revealRange(editor: Editor, from: number, to: number): void {
  const { state, view } = editor;
  view.dispatch(state.tr.setSelection(TextSelection.between(state.doc.resolve(from), state.doc.resolve(to))));
  const { node } = view.domAtPos(from);
  (node instanceof Element ? node : node.parentElement)?.scrollIntoView({ block: "center" });
}

/* ------------------------------ Tracked changes --------------------------- */

interface Change {
  key: string;
  type: "insert" | "delete";
  author: string | null;
  text: string;
  ranges: Array<{ from: number; to: number }>;
}

function collectChanges(doc: PMNode): Change[] {
  const changes = new Map<string, Change>();
  let anonymous = 0;
  let previous: Change | null = null;

  doc.descendants((node, pos) => {
    if (!node.isInline) return true;
    const mark = node.marks.find((m) => m.type.name === "trackChange");
    if (!mark) {
      previous = null;
      return false;
    }
    const type = mark.attrs.changeType === "delete" ? "delete" : "insert";
    const author: string | null = mark.attrs.changeAuthor ?? null;
    const id: string | null = mark.attrs.changeId ?? null;
    const to = pos + node.nodeSize;

    // Without an id, only directly adjacent runs belong to the same change.
    const adjacent =
      previous?.type === type && previous.author === author && previous.ranges.at(-1)?.to === pos;
    const key: string = id ? `${type}:${id}` : adjacent && previous ? previous.key : `${type}#${anonymous++}`;

    let change = changes.get(key);
    if (!change) {
      change = { key, type, author, text: "", ranges: [] };
      changes.set(key, change);
    }
    const last = change.ranges.at(-1);
    if (last?.to === pos) last.to = to;
    else change.ranges.push({ from: pos, to });
    change.text += node.isText ? (node.text ?? "") : (node.attrs.text ?? node.attrs.latex ?? "↵");
    previous = change;
    return false;
  });

  return [...changes.values()];
}

/** Accepting an insertion or rejecting a deletion keeps the text; the other two remove it. */
function resolveChanges(editor: Editor, changes: Change[], accept: boolean): void {
  const markType = editor.schema.marks.trackChange;
  if (!markType || !changes.length) return;
  const tr = editor.state.tr;
  // Back to front, so that deletions do not move the ranges still to be handled.
  changes
    .flatMap((change) => change.ranges.map((range) => ({ ...range, keep: (change.type === "insert") === accept })))
    .sort((a, b) => b.from - a.from)
    .forEach(({ from, to, keep }) => {
      if (keep) tr.removeMark(from, to, markType);
      else tr.delete(from, to);
    });
  // Tells a suggest-mode plugin not to track this transaction again.
  editor.view.dispatch(tr.setMeta("skipTrackChanges", true));
}

/* --------------------------------- Comments ------------------------------- */

function findCommentRange(doc: PMNode, commentId: string): { from: number; to: number } | null {
  let range: { from: number; to: number } | null = null;
  doc.descendants((node, pos) => {
    if (range || !node.isInline) return !range;
    if (node.marks.some((m) => m.type.name === "comment" && m.attrs.commentId === commentId)) {
      range = { from: pos, to: pos + node.nodeSize };
    }
    return false;
  });
  return range;
}

function removeCommentMark(editor: Editor, commentId: string): void {
  const tr = editor.state.tr;
  editor.state.doc.descendants((node, pos) => {
    const mark = node.marks.find((m) => m.type.name === "comment" && m.attrs.commentId === commentId);
    if (mark) tr.removeMark(pos, pos + node.nodeSize, mark);
  });
  if (tr.docChanged) editor.view.dispatch(tr.setMeta("skipTrackChanges", true));
}

function CommentThread({
  editor,
  htmlController,
  comment,
}: RightSidebarProps & { comment: CommentNode }) {
  const { activeTab, updateDocument, replyComment, resolveComment, deleteComment } = useEditorStore();
  const [reply, setReply] = useState("");

  const toggleResolved = () => {
    if (!comment.resolved) {
      resolveComment(comment.id);
      return;
    }
    const comments = activeTab.doc.comments.map((c) => (c.id === comment.id ? { ...c, resolved: false } : c));
    updateDocument({ ...activeTab.doc, comments }, activeTab.id, activeTab.tiptapJson);
  };

  const remove = () => {
    if (!window.confirm("이 댓글과 답글을 삭제할까요?")) return;
    // The editor goes first, so that its update cannot bring the mark back.
    if (htmlController) htmlController.removeCommentMark(comment.id);
    else if (editor) removeCommentMark(editor, comment.id);
    deleteComment(comment.id);
  };

  const jump = () => {
    if (htmlController) {
      htmlController.scrollToComment(comment.id);
      return;
    }
    if (!editor) return;
    const range = findCommentRange(editor.state.doc, comment.id);
    if (range) revealRange(editor, range.from, range.to);
  };

  const send = () => {
    if (!reply.trim()) return;
    replyComment(comment.id, reply);
    setReply("");
  };

  return (
    <li className={`${CARD} ${comment.resolved ? "opacity-60" : ""}`}>
      <div className="flex items-center gap-1">
        <button type="button" title="본문에서 보기" onClick={jump} className="min-w-0 flex-1 text-left">
          <span className="block truncate text-xs font-semibold">{comment.author}</span>
          <span className="block text-[10px] text-slate-400">{formatTime(comment.createdAt)}</span>
        </button>
        <button
          type="button"
          title={comment.resolved ? "다시 열기" : "해결"}
          aria-label={comment.resolved ? "다시 열기" : "해결"}
          onClick={toggleResolved}
          className={`rounded p-1 ${HOVER}`}
        >
          {comment.resolved ? <RotateCcw size={14} /> : <Check size={14} />}
        </button>
        <button type="button" title="삭제" aria-label="삭제" onClick={remove} className={`rounded p-1 ${HOVER}`}>
          <Trash2 size={14} />
        </button>
      </div>
      <p className="mt-1 whitespace-pre-wrap break-words text-xs">{comment.text}</p>
      {comment.replies.map((item) => (
        <div key={item.id} className={`mt-2 border-l-2 pl-2 ${BORDER}`}>
          <span className="text-[11px] font-semibold">{item.author}</span>
          <span className="ml-1 text-[10px] text-slate-400">{formatTime(item.createdAt)}</span>
          <p className="whitespace-pre-wrap break-words text-xs">{item.text}</p>
        </div>
      ))}
      {!comment.resolved && (
        <input
          aria-label="답글"
          placeholder="답글 입력 후 Enter"
          value={reply}
          onChange={(event) => setReply(event.target.value)}
          onKeyDown={(event) => {
            if (isSubmit(event)) send();
          }}
          className={`mt-2 ${FIELD}`}
        />
      )}
    </li>
  );
}

function CommentsPanel({ editor, htmlController }: RightSidebarProps) {
  const { activeTab, editorMode, addComment, deleteComment, showToast } = useEditorStore();
  const [draft, setDraft] = useState("");
  const [, refresh] = useReducer((n: number) => n + 1, 0);
  const locked = (!htmlController && !editor) || editorMode === "view";
  const doc = htmlController ? undefined : editor?.state.doc;
  const editorChanges = useMemo(() => (doc ? collectChanges(doc) : []), [doc]);
  const changes = htmlController ? htmlController.getTrackedChanges() : editorChanges;
  const comments = activeTab.doc.comments;

  useEffect(() => (htmlController ? htmlController.subscribe(refresh) : undefined), [htmlController]);

  /** Accepts or rejects the tracked changes with the given keys. */
  const resolve = (keys: string[], accept: boolean) => {
    if (htmlController) {
      htmlController.resolveTrackedChanges(keys, accept);
      refresh();
    } else if (editor) {
      resolveChanges(editor, editorChanges.filter((change) => keys.includes(change.key)), accept);
    }
  };

  const reveal = (key: string) => {
    const range = editorChanges.find((change) => change.key === key)?.ranges[0];
    if (editor && range) revealRange(editor, range.from, range.to);
  };

  const submit = () => {
    if (!draft.trim()) return;
    if (htmlController) {
      if (!htmlController.getSelectionState().hasSelection) {
        showToast("댓글을 달 텍스트를 먼저 선택하세요.", "info");
        return;
      }
      const id = addComment(draft);
      if (!id) return;
      // A comment that could not be anchored is not kept.
      if (!htmlController.addCommentMark(id)) {
        deleteComment(id);
        showToast("선택한 영역에는 댓글을 달 수 없습니다.", "error");
        return;
      }
      setDraft("");
      return;
    }
    if (!editor) return;
    const { from, to, empty } = editor.state.selection;
    if (empty) {
      showToast("댓글을 달 텍스트를 먼저 선택하세요.", "info");
      return;
    }
    const id = addComment(draft);
    if (!id) return;
    editor.chain().setTextSelection({ from, to }).setMark("comment", { commentId: id }).run();
    setDraft("");
  };

  return (
    <div className="space-y-4">
      <form
        className="space-y-1"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <textarea
          aria-label="새 댓글"
          placeholder="본문을 선택한 뒤 댓글을 입력하세요"
          rows={3}
          value={draft}
          disabled={locked}
          onChange={(event) => setDraft(event.target.value)}
          className={`resize-none ${FIELD}`}
        />
        <button type="submit" disabled={locked || !draft.trim()} className={`w-full ${PRIMARY}`}>
          댓글 추가
        </button>
      </form>

      <section>
        <h3 className="mb-1 text-xs font-semibold">댓글 ({comments.length})</h3>
        {!comments.length && <p className={EMPTY}>댓글이 없습니다.</p>}
        <ul className="space-y-2">
          {comments.map((comment) => (
            <CommentThread
              key={`${activeTab.id}-${comment.id}`}
              editor={editor}
              htmlController={htmlController}
              comment={comment}
            />
          ))}
        </ul>
      </section>

      <section>
        <h3 className="mb-1 text-xs font-semibold">변경 내용 ({changes.length})</h3>
        {changes.length > 0 && (
          <div className="mb-2 grid grid-cols-2 gap-1">
            <button type="button" disabled={locked} onClick={() => resolve(changes.map((c) => c.key), true)} className={BUTTON}>
              <Check size={13} /> 전체 수락
            </button>
            <button type="button" disabled={locked} onClick={() => resolve(changes.map((c) => c.key), false)} className={BUTTON}>
              <X size={13} /> 전체 거절
            </button>
          </div>
        )}
        {!changes.length && <p className={EMPTY}>추적된 변경이 없습니다.</p>}
        <ul className="space-y-2">
          {changes.map((change) => (
            <li key={change.key} className={CARD}>
              <button
                type="button"
                // The HTML controller has no way to scroll to a tracked change.
                title={htmlController ? undefined : "본문에서 보기"}
                disabled={Boolean(htmlController)}
                onClick={() => reveal(change.key)}
                className="block w-full text-left"
              >
                <span
                  className={`mr-1 rounded px-1 text-[10px] font-semibold ${
                    change.type === "insert"
                      ? "bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200"
                      : "bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200"
                  }`}
                >
                  {change.type === "insert" ? "추가" : "삭제"}
                </span>
                <span className="text-[10px] text-slate-400">{change.author ?? "알 수 없음"}</span>
                <span className="mt-1 line-clamp-3 break-words text-xs [overflow-wrap:anywhere]">{change.text}</span>
              </button>
              <div className="mt-1 flex justify-end gap-1">
                <button type="button" disabled={locked} onClick={() => resolve([change.key], true)} className={BUTTON}>
                  수락
                </button>
                <button type="button" disabled={locked} onClick={() => resolve([change.key], false)} className={BUTTON}>
                  거절
                </button>
              </div>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}

/* ----------------------------- Find and replace --------------------------- */

interface Match {
  from: number;
  to: number;
  groups: RegExpMatchArray;
}

/** Stands for an inline atom (chip, formula, image); matches never include one. */
const ATOM = "\uFFFC";

function findMatches(doc: PMNode, pattern: RegExp): Match[] {
  const matches: Match[] = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    // Every atom is one position wide, so string offsets equal document offsets.
    let text = "";
    node.forEach((child) => {
      text += child.isText ? (child.text ?? "") : child.type.name === "hardBreak" ? "\n" : ATOM;
    });
    for (const found of text.matchAll(pattern)) {
      if (!found[0] || found[0].includes(ATOM)) continue;
      const from = pos + 1 + found.index;
      matches.push({ from, to: from + found[0].length, groups: found });
    }
    return false;
  });
  return matches;
}

/** Expands `$1`, `$<name>`, `$&` and `$$` as `String.replace` does. */
function expandReplacement(template: string, found: RegExpMatchArray): string {
  return template.replace(/\$(\$|&|\d{1,2}|<([^>]*)>)/g, (token: string, key: string, name?: string) => {
    if (key === "$") return "$";
    if (key === "&") return found[0];
    if (name !== undefined) return found.groups ? (found.groups[name] ?? "") : token;
    const index = Number(key);
    return index > 0 && index < found.length ? (found[index] ?? "") : token;
  });
}

const findKey = new PluginKey<DecorationSet>("ddoocsFindHighlight");

const findHighlightPlugin = () =>
  new Plugin<DecorationSet>({
    key: findKey,
    state: {
      init: () => DecorationSet.empty,
      apply: (tr, set) => (tr.getMeta(findKey) as DecorationSet | undefined) ?? set.map(tr.mapping, tr.doc),
    },
    props: {
      decorations: (state) => findKey.getState(state),
    },
  });

function FindPanel({ editor }: RightSidebarProps) {
  const { editorMode, setRightSidebarTab } = useEditorStore();
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [useRegex, setUseRegex] = useState(false);
  const [current, setCurrent] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const locked = !editor || editorMode === "view";

  const { pattern, error } = useMemo(() => {
    if (!query) return { pattern: null, error: null };
    const source = useRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    try {
      return { pattern: new RegExp(source, caseSensitive ? "gu" : "giu"), error: null };
    } catch {
      return { pattern: null, error: "올바르지 않은 정규식입니다." };
    }
  }, [query, useRegex, caseSensitive]);

  const doc = editor?.state.doc;
  const matches = useMemo(() => (doc && pattern ? findMatches(doc, pattern) : []), [doc, pattern]);
  const active = current < matches.length ? current : -1;

  useEffect(() => inputRef.current?.focus(), []);
  useEffect(() => setCurrent(-1), [pattern, editor]);

  useEffect(() => {
    const onFind = (event: Event) => {
      const next = (event as CustomEvent<{ query?: string }>).detail?.query;
      if (next) setQuery(next);
      inputRef.current?.focus();
      // Select after the new value has been rendered.
      requestAnimationFrame(() => inputRef.current?.select());
    };
    window.addEventListener("ddoocs:find", onFind);
    return () => window.removeEventListener("ddoocs:find", onFind);
  }, []);

  useEffect(() => {
    if (!editor) return;
    editor.registerPlugin(findHighlightPlugin());
    return () => {
      if (editor.isDestroyed) return;
      editor.view.dispatch(editor.state.tr.setMeta(findKey, DecorationSet.empty));
      editor.unregisterPlugin(findKey);
    };
  }, [editor]);

  const close = () => {
    if (editor && !editor.isDestroyed) {
      editor.view.dispatch(editor.state.tr.setMeta(findKey, DecorationSet.empty));
    }
    setRightSidebarTab(null);
    editor?.commands.focus();
  };

  const onEscape = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return false;
    event.preventDefault();
    close();
    return true;
  };

  useEffect(() => {
    if (!editor || editor.isDestroyed) return;
    const decorations = matches.map((match, i) =>
      Decoration.inline(match.from, match.to, {
        style: `background-color: ${i === active ? "#fb923c" : "#fde68a"}; color: #111827`,
      }),
    );
    editor.view.dispatch(editor.state.tr.setMeta(findKey, DecorationSet.create(editor.state.doc, decorations)));
  }, [editor, matches, active]);

  const select = (list: Match[], index: number) => {
    setCurrent(index);
    const match = list[index];
    if (editor && match) revealRange(editor, match.from, match.to);
  };

  const step = (delta: 1 | -1) => {
    const count = matches.length;
    if (!count) return;
    select(matches, active < 0 ? (delta > 0 ? 0 : count - 1) : (active + delta + count) % count);
  };

  /** Replaces one match, keeping the formatting of its first character. */
  const applyReplacement = (tr: Editor["state"]["tr"], match: Match): number => {
    const text = useRegex ? expandReplacement(replacement, match.groups) : replacement;
    const marks = tr.doc.nodeAt(match.from)?.marks;
    if (text) tr.replaceWith(match.from, match.to, tr.doc.type.schema.text(text, marks));
    else tr.delete(match.from, match.to);
    return match.from + text.length;
  };

  const replaceOne = () => {
    if (!editor || !pattern) return;
    const match = matches[active];
    if (!match) {
      step(1);
      return;
    }
    const tr = editor.state.tr;
    const end = applyReplacement(tr, match);
    editor.view.dispatch(tr);
    const next = findMatches(editor.state.doc, pattern);
    const index = next.findIndex((item) => item.from >= end);
    select(next, index >= 0 ? index : next.length ? 0 : -1);
  };

  const replaceAll = () => {
    if (!editor || !matches.length) return;
    const tr = editor.state.tr;
    for (let i = matches.length - 1; i >= 0; i -= 1) applyReplacement(tr, matches[i]);
    editor.view.dispatch(tr);
    setCurrent(-1);
  };

  return (
    <div className="space-y-2">
      <input
        ref={inputRef}
        aria-label="찾을 문자열"
        placeholder="찾기"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (onEscape(event)) return;
          if (isSubmit(event)) step(event.shiftKey ? -1 : 1);
        }}
        className={FIELD}
      />
      <input
        aria-label="바꿀 문자열"
        placeholder="바꾸기"
        value={replacement}
        onChange={(event) => setReplacement(event.target.value)}
        onKeyDown={(event) => {
          if (onEscape(event)) return;
          if (isSubmit(event) && !locked) replaceOne();
        }}
        className={FIELD}
      />
      <div className="flex gap-3 text-xs">
        <label className="flex items-center gap-1">
          <input type="checkbox" checked={caseSensitive} onChange={(event) => setCaseSensitive(event.target.checked)} />
          대소문자 구분
        </label>
        <label className="flex items-center gap-1">
          <input type="checkbox" checked={useRegex} onChange={(event) => setUseRegex(event.target.checked)} />
          정규식
        </label>
      </div>
      <div className="flex items-center justify-between">
        <span role="status" className={`text-xs ${error ? "text-red-600" : "text-slate-500 dark:text-slate-400"}`}>
          {error ?? (query ? (matches.length ? `${active + 1} / ${matches.length}건` : "일치 항목 없음") : "")}
        </span>
        <div className="flex gap-1">
          <button type="button" title="이전" aria-label="이전 찾기" disabled={!matches.length} onClick={() => step(-1)} className={BUTTON}>
            <ChevronUp size={14} />
          </button>
          <button type="button" title="다음" aria-label="다음 찾기" disabled={!matches.length} onClick={() => step(1)} className={BUTTON}>
            <ChevronDown size={14} />
          </button>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-1">
        <button type="button" disabled={locked || !matches.length} onClick={replaceOne} className={BUTTON}>
          바꾸기
        </button>
        <button type="button" disabled={locked || !matches.length} onClick={replaceAll} className={PRIMARY}>
          모두 바꾸기
        </button>
      </div>
    </div>
  );
}

/** Find and replace on the HTML canvas; the controller owns the highlight marks. */
function HtmlFindPanel({ htmlController }: { htmlController: HtmlEditorController }) {
  const { editorMode, setRightSidebarTab, showToast } = useEditorStore();
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [matchCase, setMatchCase] = useState(false);
  const [counts, setCounts] = useState({ current: 0, total: 0 });
  const inputRef = useRef<HTMLInputElement>(null);
  const locked = editorMode === "view";

  const search = () => {
    if (!query) htmlController.clearFind();
    const total = query ? htmlController.findMatches(query, matchCase) : 0;
    setCounts({ current: total > 0 ? 1 : 0, total });
    return total;
  };

  useEffect(() => inputRef.current?.focus(), []);
  useEffect(() => () => htmlController.clearFind(), [htmlController]);
  useEffect(() => {
    search();
  }, [htmlController, query, matchCase]);

  useEffect(() => {
    const onFind = (event: Event) => {
      const next = (event as CustomEvent<{ query?: string }>).detail?.query;
      if (next) setQuery(next);
      inputRef.current?.focus();
      // Select after the new value has been rendered.
      requestAnimationFrame(() => inputRef.current?.select());
    };
    window.addEventListener("ddoocs:find", onFind);
    return () => window.removeEventListener("ddoocs:find", onFind);
  }, []);

  const onEscape = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing) return false;
    event.preventDefault();
    setRightSidebarTab(null);
    htmlController.focus();
    return true;
  };

  const step = (delta: 1 | -1) => {
    if (!counts.total) {
      search();
      return;
    }
    const next = htmlController.navigateFind(delta);
    setCounts({ current: next.current, total: next.total });
  };

  const replaceOne = () => {
    if (locked || !counts.total) return;
    if (!htmlController.replaceCurrent(replacement)) return;
    const total = search();
    if (!total) return;
    // The new search starts at the first match, so walk back past the replaced text.
    const fold = (text: string) => (matchCase ? text : text.toLowerCase());
    const inReplacement = fold(replacement).split(fold(query)).length - 1;
    const skip = (Math.max(counts.current - 1, 0) + inReplacement) % total;
    let position = { current: 1, total };
    for (let i = 0; i < skip; i += 1) position = htmlController.navigateFind(1);
    setCounts({ current: position.current, total: position.total });
  };

  const replaceAll = () => {
    if (locked || !counts.total) return;
    const count = htmlController.replaceAll(query, replacement, matchCase);
    setCounts({ current: 0, total: 0 });
    showToast(`${count}곳을 바꿨습니다.`, "info");
  };

  return (
    <div className="space-y-2">
      <input
        ref={inputRef}
        aria-label="찾을 문자열"
        placeholder="찾기"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (onEscape(event)) return;
          if (isSubmit(event)) step(event.shiftKey ? -1 : 1);
        }}
        className={FIELD}
      />
      <input
        aria-label="바꿀 문자열"
        placeholder="바꾸기"
        value={replacement}
        onChange={(event) => setReplacement(event.target.value)}
        onKeyDown={(event) => {
          if (onEscape(event)) return;
          if (isSubmit(event)) replaceOne();
        }}
        className={FIELD}
      />
      <div className="flex gap-3 text-xs">
        <label className="flex items-center gap-1">
          <input type="checkbox" checked={matchCase} onChange={(event) => setMatchCase(event.target.checked)} />
          대소문자 구분
        </label>
      </div>
      <div className="flex items-center justify-between">
        <span role="status" className="text-xs text-slate-500 dark:text-slate-400">
          {query ? (counts.total ? `${counts.current} / ${counts.total}건` : "일치 항목 없음") : ""}
        </span>
        <div className="flex gap-1">
          <button type="button" title="이전" aria-label="이전 찾기" disabled={!counts.total} onClick={() => step(-1)} className={BUTTON}>
            <ChevronUp size={14} />
          </button>
          <button type="button" title="다음" aria-label="다음 찾기" disabled={!counts.total} onClick={() => step(1)} className={BUTTON}>
            <ChevronDown size={14} />
          </button>
        </div>
      </div>
      <div className="grid grid-cols-2 gap-1">
        <button type="button" disabled={locked || !counts.total} onClick={replaceOne} className={BUTTON}>
          바꾸기
        </button>
        <button type="button" disabled={locked || !counts.total} onClick={replaceAll} className={PRIMARY}>
          모두 바꾸기
        </button>
      </div>
    </div>
  );
}

/* -------------------------------- PDF viewer ------------------------------ */

function PdfPanel() {
  const { activeTab, importFile } = useEditorStore();
  const fileRef = useRef<HTMLInputElement>(null);

  if (activeTab.originalPdfBase64) {
    return (
      <iframe
        title="PDF 원본"
        src={`data:application/pdf;base64,${activeTab.originalPdfBase64}`}
        className="h-full w-full border-0"
      />
    );
  }

  return (
    <div className="flex flex-col items-center gap-3 px-4 py-10 text-center">
      <p className="text-xs text-slate-400">
        이 문서에는 PDF 원본이 없습니다. PDF 파일을 열면 편집기 옆에서 원본을 비교할 수 있습니다.
      </p>
      <button type="button" onClick={() => fileRef.current?.click()} className={PRIMARY}>
        <FileUp size={14} /> PDF 파일 열기
      </button>
      <input
        ref={fileRef}
        type="file"
        accept=".pdf,application/pdf"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          // The store shows its own error toast.
          if (file) void importFile(file).catch(() => {});
        }}
      />
    </div>
  );
}

/* ---------------------------------- Panel --------------------------------- */

export default function RightSidebar({ editor, htmlController = null }: RightSidebarProps) {
  const { rightSidebarTab, setRightSidebarTab } = useEditorStore();
  const [, rerender] = useReducer((n: number) => n + 1, 0);

  useEffect(() => {
    if (!editor) return;
    editor.on("transaction", rerender);
    return () => {
      editor.off("transaction", rerender);
    };
  }, [editor]);

  if (!rightSidebarTab) return null;

  return (
    <aside
      aria-label={TITLES[rightSidebarTab]}
      className={`flex min-h-0 shrink-0 flex-col border-l bg-white text-slate-700 print:hidden dark:bg-slate-900 dark:text-slate-200 [.theme-sepia_&]:bg-[#f4ecd8] [.theme-sepia_&]:text-[#43342a] ${BORDER} ${
        rightSidebarTab === "pdf" ? "w-[420px]" : "w-[320px]"
      }`}
    >
      <div className={`flex items-center justify-between border-b px-3 py-2 ${BORDER}`}>
        <h2 className="text-xs font-semibold">{TITLES[rightSidebarTab]}</h2>
        <button type="button" title="닫기" aria-label="닫기" onClick={() => setRightSidebarTab(null)} className={`rounded p-1 ${HOVER}`}>
          <X size={14} />
        </button>
      </div>
      <div className={`min-h-0 flex-1 overflow-y-auto ${rightSidebarTab === "pdf" ? "" : "p-3"}`}>
        {rightSidebarTab === "comments" && <CommentsPanel editor={editor} htmlController={htmlController} />}
        {rightSidebarTab === "find" &&
          (htmlController ? <HtmlFindPanel htmlController={htmlController} /> : <FindPanel editor={editor} />)}
        {rightSidebarTab === "pdf" && <PdfPanel />}
      </div>
    </aside>
  );
}
