import { Mark, Node, mergeAttributes } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from "@tiptap/react";
import katex from "katex";
import "katex/dist/katex.min.css";
import {
  createElement as h,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
} from "react";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    pageBreak: {
      setPageBreak: () => ReturnType;
    };
  }
}

/** String/number attribute stored as a data-* attribute. */
function dataAttr(dataName: string, key: string, fallback: unknown = null, isNumber = false) {
  return {
    default: fallback,
    parseHTML: (el: HTMLElement) => {
      const raw = el.getAttribute(dataName);
      if (raw === null) return null;
      return isNumber ? Number(raw) : raw;
    },
    renderHTML: (attrs: Record<string, any>) =>
      attrs[key] == null ? {} : { [dataName]: attrs[key] },
  };
}

/* ---------------------------------- Image --------------------------------- */

const PX_PER_MM = 96 / 25.4;
const MIN_IMAGE_MM = 10;
const HANDLE_SIDES = ["left", "right"] as const;

function ImageView({ node, updateAttributes, selected, editor, getPos }: NodeViewProps) {
  const { src, alt, caption, widthMm, heightMm, align } = node.attrs;
  const imgRef = useRef<HTMLImageElement>(null);
  const drag = useRef<{ x: number; width: number; zoom: number; sign: number } | null>(null);
  const [liveMm, setLiveMm] = useState<number | null>(null);

  const shownMm: number | null = liveMm ?? widthMm;

  const widthAt = (clientX: number): number | null => {
    const start = drag.current;
    if (!start) return null;
    const delta = ((clientX - start.x) / start.zoom) * start.sign;
    // A centred image grows on both sides, so the handle moves half as far.
    const px = start.width + delta * (align === "center" ? 2 : 1);
    return Math.max(MIN_IMAGE_MM, Number((px / PX_PER_MM).toFixed(2)));
  };

  const handle = (side: (typeof HANDLE_SIDES)[number]) =>
    h("span", {
      key: side,
      "aria-label": "이미지 크기 조절",
      style: {
        position: "absolute",
        top: "50%",
        [side]: -5,
        width: 10,
        height: 32,
        marginTop: -16,
        borderRadius: 4,
        background: "#2563eb",
        cursor: "ew-resize",
        touchAction: "none",
      },
      onPointerDown: (e: ReactPointerEvent<HTMLSpanElement>) => {
        const img = imgRef.current;
        if (!img) return;
        e.preventDefault();
        e.stopPropagation();
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = {
          x: e.clientX,
          width: img.offsetWidth,
          zoom: img.getBoundingClientRect().width / img.offsetWidth || 1,
          sign: side === "right" ? 1 : -1,
        };
      },
      onPointerMove: (e: ReactPointerEvent<HTMLSpanElement>) => {
        const next = widthAt(e.clientX);
        if (next !== null) setLiveMm(next);
      },
      onPointerUp: (e: ReactPointerEvent<HTMLSpanElement>) => {
        const next = widthAt(e.clientX);
        const moved = drag.current !== null && e.clientX !== drag.current.x;
        drag.current = null;
        setLiveMm(null);
        if (next === null || !moved) return;
        updateAttributes({
          widthMm: next,
          heightMm:
            heightMm && widthMm ? Number(((heightMm * next) / widthMm).toFixed(2)) : null,
        });
      },
      onPointerCancel: () => {
        drag.current = null;
        setLiveMm(null);
      },
    });

  return h(
    NodeViewWrapper,
    { style: { textAlign: align ?? "center" } },
    h(
      "figure",
      { style: { display: "inline-block", maxWidth: "100%", margin: 0 } },
      h(
        "span",
        {
          style: {
            position: "relative",
            display: "inline-block",
            maxWidth: "100%",
            outline: selected ? "2px solid #2563eb" : "none",
          },
        },
        h("img", {
          ref: imgRef,
          src,
          alt: alt ?? "",
          "data-drag-handle": true,
          onDoubleClick: () => {
            const pos = getPos();
            if (!editor.isEditable || typeof pos !== "number") return;
            const { state, view } = editor;
            view.dispatch(state.tr.setSelection(NodeSelection.create(state.doc, pos)));
            view.dom.dispatchEvent(new CustomEvent("ddoocs:edit-image", { bubbles: true }));
          },
          style: {
            display: "block",
            maxWidth: "100%",
            width: shownMm ? `${shownMm}mm` : undefined,
            height:
              heightMm && widthMm && shownMm ? "auto" : heightMm ? `${heightMm}mm` : "auto",
            aspectRatio: heightMm && widthMm ? `${widthMm} / ${heightMm}` : undefined,
          },
        }),
        selected && editor.isEditable ? HANDLE_SIDES.map(handle) : null,
      ),
      caption
        ? h("figcaption", { style: { textAlign: "center", fontSize: "9pt" } }, caption)
        : null,
    ),
  );
}

export const ResizableImage = Node.create({
  name: "resizableImage",
  group: "block",
  atom: true,
  draggable: true,
  selectable: true,

  addAttributes() {
    // Values are written by renderHTML below, not as attributes of the wrapper.
    const hidden = (key: string, fallback: unknown = null) => ({
      default: fallback,
      rendered: false,
      key,
    });
    return {
      src: hidden("src", ""),
      widthMm: hidden("widthMm"),
      heightMm: hidden("heightMm"),
      align: hidden("align", "center"),
      caption: hidden("caption"),
      alt: hidden("alt"),
    };
  },

  parseHTML() {
    const read = (figure: HTMLElement | null, img: HTMLImageElement) => {
      const num = (name: string) => {
        const n = Number.parseFloat(figure?.getAttribute(name) ?? "");
        return Number.isFinite(n) ? n : null;
      };
      return {
        src: img.getAttribute("src") ?? "",
        alt: img.getAttribute("alt"),
        widthMm: num("data-width-mm"),
        heightMm: num("data-height-mm"),
        align: figure?.getAttribute("data-align") ?? "center",
        caption: figure?.querySelector("figcaption")?.textContent || null,
      };
    };
    return [
      {
        tag: "figure[data-ddoocs-image]",
        getAttrs: (el: HTMLElement) => {
          const img = el.querySelector("img");
          return img ? read(el, img) : false;
        },
      },
      { tag: "img[src]", getAttrs: (el: HTMLElement) => read(null, el as HTMLImageElement) },
    ];
  },

  renderHTML({ node }) {
    const { src, alt, caption, widthMm, heightMm, align } = node.attrs;
    const figure: Record<string, string | number> = {
      "data-ddoocs-image": "",
      "data-align": align ?? "center",
      style: `text-align: ${align ?? "center"}`,
    };
    if (widthMm) figure["data-width-mm"] = widthMm;
    if (heightMm) figure["data-height-mm"] = heightMm;
    const size = [widthMm ? `width: ${widthMm}mm` : "", heightMm ? `height: ${heightMm}mm` : ""]
      .filter(Boolean)
      .join("; ");
    const img = ["img", { src, alt: alt ?? "", style: size }] as const;
    return caption ? ["figure", figure, img, ["figcaption", {}, caption]] : ["figure", figure, img];
  },

  addNodeView() {
    return ReactNodeViewRenderer(ImageView);
  },
});

/* ------------------------------- Page break ------------------------------- */

export const PageBreak = Node.create({
  name: "pageBreak",
  // Must outrank HardBreak, which also binds Mod-Enter.
  priority: 1000,
  group: "block",
  atom: true,
  selectable: true,

  parseHTML() {
    return [{ tag: "div[data-ddoocs-page-break]", priority: 100 }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-ddoocs-page-break": "",
        contenteditable: "false",
        style:
          "break-after: page; border-top: 1px dashed #94a3b8; text-align: center; " +
          "color: #94a3b8; font-size: 9pt; margin: 4pt 0 0 0; user-select: none",
      }),
      ["span", {}, "── 쪽 나누기 ──"],
    ];
  },

  addCommands() {
    return {
      setPageBreak:
        () =>
        ({ chain }) =>
          chain()
            .insertContent({ type: this.name })
            .command(({ tr, dispatch }) => {
              if (!dispatch) return true;
              const { $to } = tr.selection;
              if ($to.parent.isTextblock) return true;
              const pos = $to.pos;
              if (!$to.nodeAfter) {
                const paragraph = tr.doc.type.schema.nodes.paragraph.create();
                tr.insert(pos, paragraph);
              }
              tr.setSelection(TextSelection.near(tr.doc.resolve(pos), 1)).scrollIntoView();
              return true;
            })
            .run(),
    };
  },

  addKeyboardShortcuts() {
    return { "Mod-Enter": () => this.editor.commands.setPageBreak() };
  },
});

/* ---------------------------------- Math ---------------------------------- */

export interface EditMathDetail {
  latex: string;
  displayMode: boolean;
  pos: number;
}

function MathView({ node, editor, getPos, selected }: NodeViewProps) {
  const displayMode = node.type.name === "mathBlock";
  const latex: string = node.attrs.latex ?? "";
  const html = useMemo(
    () => katex.renderToString(latex, { throwOnError: false, displayMode }),
    [latex, displayMode],
  );

  return h(
    NodeViewWrapper,
    {
      as: displayMode ? "div" : "span",
      "data-latex": latex,
      style: {
        display: displayMode ? "block" : "inline-block",
        textAlign: displayMode ? "center" : undefined,
        outline: selected ? "2px solid #2563eb" : "none",
        cursor: editor.isEditable ? "pointer" : "default",
      },
      onClick: () => {
        if (!editor.isEditable || typeof getPos !== "function") return;
        editor.view.dom.dispatchEvent(
          new CustomEvent<EditMathDetail>("ddoocs:edit-math", {
            bubbles: true,
            detail: { latex, displayMode, pos: getPos() },
          }),
        );
      },
    },
    latex
      ? h("span", { dangerouslySetInnerHTML: { __html: html } })
      : h("span", { style: { color: "#94a3b8" } }, "수식 입력"),
  );
}

export const MathInline = Node.create({
  name: "mathInline",
  group: "inline",
  inline: true,
  atom: true,

  addAttributes() {
    return { latex: dataAttr("data-latex", "latex", "") };
  },
  parseHTML() {
    return [{ tag: "span[data-math-inline]", priority: 100 }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return ["span", mergeAttributes(HTMLAttributes, { "data-math-inline": "" }), node.attrs.latex];
  },
  renderText({ node }) {
    return node.attrs.latex;
  },
  addNodeView() {
    return ReactNodeViewRenderer(MathView, { as: "span" });
  },
});

export const MathBlock = Node.create({
  name: "mathBlock",
  group: "block",
  atom: true,

  addAttributes() {
    return { latex: dataAttr("data-latex", "latex", "") };
  },
  parseHTML() {
    return [{ tag: "div[data-math-block]", priority: 100 }];
  },
  renderHTML({ node, HTMLAttributes }) {
    return ["div", mergeAttributes(HTMLAttributes, { "data-math-block": "" }), node.attrs.latex];
  },
  renderText({ node }) {
    return node.attrs.latex;
  },
  addNodeView() {
    return ReactNodeViewRenderer(MathView);
  },
});

/* --------------------------------- Callout -------------------------------- */

export const CalloutBox = Node.create({
  name: "calloutBox",
  group: "block",
  content: "block+",
  defining: true,

  addAttributes() {
    return {
      calloutIcon: dataAttr("data-callout-icon", "calloutIcon", "💡"),
      backgroundColor: dataAttr("data-background-color", "backgroundColor", "#fefce8"),
      borderLeftColor: dataAttr("data-border-left-color", "borderLeftColor", "#f59e0b"),
    };
  },
  parseHTML() {
    return [{ tag: "div[data-callout]", contentElement: "div[data-callout-body]", priority: 100 }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const { calloutIcon, backgroundColor, borderLeftColor } = node.attrs;
    return [
      "div",
      mergeAttributes(HTMLAttributes, {
        "data-callout": "",
        style:
          `display: flex; gap: 8px; padding: 10px 12px; margin: 6pt 0; border-radius: 6px; ` +
          `background-color: ${backgroundColor}; border-left: 4px solid ${borderLeftColor}`,
      }),
      ["span", { contenteditable: "false", style: "user-select: none" }, calloutIcon ?? ""],
      ["div", { "data-callout-body": "", style: "flex: 1; min-width: 0" }, 0],
    ];
  },
});

/* ------------------------------- Smart chip ------------------------------- */

export const SmartChip = Node.create({
  name: "smartChip",
  group: "inline",
  inline: true,
  atom: true,

  addAttributes() {
    return {
      chipType: dataAttr("data-chip-type", "chipType", "date"),
      text: dataAttr("data-chip-text", "text", ""),
    };
  },
  parseHTML() {
    return [{ tag: "span[data-chip-type]", priority: 100 }];
  },
  renderHTML({ node, HTMLAttributes }) {
    const colors =
      node.attrs.chipType === "status"
        ? "background-color: #dcfce7; color: #166534"
        : "background-color: #e0f2fe; color: #075985";
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        style: `display: inline-block; padding: 0 8px; border-radius: 999px; ${colors}`,
      }),
      node.attrs.text,
    ];
  },
  renderText({ node }) {
    return node.attrs.text;
  },
});

/* ---------------------------------- Marks --------------------------------- */

export const CommentMark = Mark.create({
  name: "comment",
  inclusive: false,

  addAttributes() {
    return { commentId: dataAttr("data-comment-id", "commentId") };
  },
  parseHTML() {
    return [{ tag: "span[data-comment-id]", priority: 100 }];
  },
  renderHTML({ HTMLAttributes }) {
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        style: "background-color: rgba(251, 191, 36, 0.35); border-bottom: 2px solid #f59e0b",
      }),
      0,
    ];
  },
});

export const TrackChangeMark = Mark.create({
  name: "trackChange",
  inclusive: false,

  addAttributes() {
    return {
      changeType: { default: "insert", rendered: false },
      changeId: dataAttr("data-change-id", "changeId"),
      changeAuthor: dataAttr("data-change-author", "changeAuthor"),
    };
  },
  // Priority outranks Strike, which also parses <del>.
  parseHTML() {
    return [
      { tag: "ins[data-change-id]", priority: 100, attrs: { changeType: "insert" } },
      { tag: "del[data-change-id]", priority: 100, attrs: { changeType: "delete" } },
    ];
  },
  renderHTML({ mark, HTMLAttributes }) {
    const isDelete = mark.attrs.changeType === "delete";
    return [
      isDelete ? "del" : "ins",
      mergeAttributes(HTMLAttributes, {
        style: isDelete
          ? "color: #dc2626; text-decoration: line-through"
          : "color: #15803d; text-decoration: underline",
      }),
      0,
    ];
  },
});
