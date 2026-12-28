import { Extension, type CommandProps } from "@tiptap/core";
import type { ParagraphStyle as ParagraphStyleData } from "../types/document";

type Align = ParagraphStyleData["align"];

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    ddoocsParagraphStyle: {
      setParagraphAlign: (align: Align) => ReturnType;
      setLineHeightPct: (pct: number) => ReturnType;
      adjustLineHeightPct: (delta: number) => ReturnType;
      setParagraphSpacing: (before: number, after: number) => ReturnType;
      setParagraphIndent: (left: number, firstLine: number) => ReturnType;
    };
  }
}

const STYLED_TYPES = ["paragraph", "heading"];

/** Block nodes that keep their SSOT `BlockNode.id` across editing. */
const ID_TYPES = [
  ...STYLED_TYPES,
  "codeBlock",
  "horizontalRule",
  "table",
  "resizableImage",
  "pageBreak",
  "mathBlock",
];

const ALIGNS: readonly string[] = ["left", "center", "right", "justify", "distribute"];

const clampLineHeight = (pct: number) => Math.min(500, Math.max(50, pct));

/** Numeric paragraph attribute rendered as a single CSS declaration. */
function numeric(name: string, cssProp: string, unit: "pt" | "%", fallback: number) {
  const dataName = `data-${name.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
  return {
    default: fallback,
    parseHTML: (el: HTMLElement) => {
      const data = el.getAttribute(dataName);
      const css = el.style.getPropertyValue(cssProp);
      const raw = data ?? (css.endsWith(unit) ? css : "");
      const n = Number.parseFloat(raw);
      return Number.isFinite(n) ? n : null;
    },
    renderHTML: (attrs: Record<string, any>) => {
      const value = attrs[name];
      return value == null ? {} : { [dataName]: value, style: `${cssProp}: ${value}${unit}` };
    },
  };
}

/** Applies `patch` to every paragraph/heading touched by the selection. */
function patchBlocks(
  { state, tr, dispatch }: CommandProps,
  patch: (attrs: Record<string, any>) => Record<string, unknown>,
): boolean {
  let found = false;
  for (const range of state.selection.ranges) {
    tr.doc.nodesBetween(range.$from.pos, range.$to.pos, (node, pos) => {
      if (!STYLED_TYPES.includes(node.type.name)) return true;
      found = true;
      if (dispatch) tr.setNodeMarkup(pos, undefined, { ...node.attrs, ...patch(node.attrs) });
      return false;
    });
  }
  return found;
}

export const ParagraphStyle = Extension.create({
  name: "ddoocsParagraphStyle",

  addGlobalAttributes() {
    return [
      {
        types: ID_TYPES,
        attributes: {
          blockId: {
            default: null,
            keepOnSplit: false,
            parseHTML: (el: HTMLElement) => el.getAttribute("data-block-id"),
            renderHTML: (attrs: Record<string, any>) =>
              attrs.blockId ? { "data-block-id": attrs.blockId } : {},
          },
        },
      },
      {
        types: STYLED_TYPES,
        attributes: {
          align: {
            default: "left",
            parseHTML: (el: HTMLElement) => {
              const value = el.getAttribute("data-align") || el.style.textAlign;
              return ALIGNS.includes(value) ? value : null;
            },
            renderHTML: (attrs: Record<string, any>) => {
              if (!attrs.align) return {};
              const style =
                attrs.align === "distribute"
                  ? "text-align: justify; text-align-last: justify"
                  : `text-align: ${attrs.align}`;
              return { "data-align": attrs.align, style };
            },
          },
          lineHeight: numeric("lineHeight", "line-height", "%", 160),
          spaceBeforePt: numeric("spaceBeforePt", "margin-top", "pt", 0),
          spaceAfterPt: numeric("spaceAfterPt", "margin-bottom", "pt", 4),
          indentLeftPt: numeric("indentLeftPt", "margin-left", "pt", 0),
          indentFirstLinePt: numeric("indentFirstLinePt", "text-indent", "pt", 0),
          backgroundColor: {
            default: null,
            parseHTML: (el: HTMLElement) => el.style.backgroundColor || null,
            renderHTML: (attrs: Record<string, any>) =>
              attrs.backgroundColor ? { style: `background-color: ${attrs.backgroundColor}` } : {},
          },
          borderLeftColor: {
            default: null,
            parseHTML: (el: HTMLElement) => el.style.borderLeftColor || null,
            renderHTML: (attrs: Record<string, any>) =>
              attrs.borderLeftColor
                ? { style: `border-left: 3px solid ${attrs.borderLeftColor}; padding-left: 8px` }
                : {},
          },
          borderBottomColor: {
            default: null,
            parseHTML: (el: HTMLElement) => el.style.borderBottomColor || null,
            renderHTML: (attrs: Record<string, any>) => {
              if (!attrs.borderBottomColor) return {};
              const w = Number(attrs.borderBottomWidthPt);
              const widthPt = Number.isFinite(w) && w > 0 ? w : 1;
              return {
                style: `border-bottom: ${widthPt}pt solid ${attrs.borderBottomColor}; padding-bottom: 2pt`,
              };
            },
          },
          borderBottomWidthPt: {
            default: null,
            parseHTML: (el: HTMLElement) => {
              const raw = el.getAttribute("data-border-bottom-width-pt") || el.style.borderBottomWidth;
              const n = Number.parseFloat(raw);
              return Number.isFinite(n) && n > 0 ? n : null;
            },
            renderHTML: (attrs: Record<string, any>) =>
              attrs.borderBottomWidthPt ? { "data-border-bottom-width-pt": attrs.borderBottomWidthPt } : {},
          },
        },
      },
    ];
  },

  addCommands() {
    return {
      setParagraphAlign: (align) => (props) => patchBlocks(props, () => ({ align })),
      setLineHeightPct: (pct) => (props) =>
        patchBlocks(props, () => ({ lineHeight: clampLineHeight(pct) })),
      adjustLineHeightPct: (delta) => (props) =>
        patchBlocks(props, (attrs) => ({
          lineHeight: clampLineHeight((attrs.lineHeight ?? 160) + delta),
        })),
      setParagraphSpacing: (before, after) => (props) =>
        patchBlocks(props, () => ({
          spaceBeforePt: Math.max(0, before),
          spaceAfterPt: Math.max(0, after),
        })),
      setParagraphIndent: (left, firstLine) => (props) =>
        patchBlocks(props, () => ({
          indentLeftPt: Math.max(0, left),
          indentFirstLinePt: firstLine,
        })),
    };
  },
});

export default ParagraphStyle;
