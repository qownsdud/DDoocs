import { getMarkAttributes } from "@tiptap/core";
import TextStyle from "@tiptap/extension-text-style";

declare module "@tiptap/core" {
  interface Commands<ReturnType> {
    fontStyle: {
      setFontFamily: (font: string | null) => ReturnType;
      setFontSizePt: (pt: number | null) => ReturnType;
      setLetterSpacingPct: (pct: number) => ReturnType;
      adjustLetterSpacingPct: (delta: number) => ReturnType;
      setCharScalePct: (pct: number) => ReturnType;
      adjustCharScalePct: (delta: number) => ReturnType;
    };
  }
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

const toNumber = (raw: string | null | undefined): number | null => {
  if (!raw) return null;
  const n = Number.parseFloat(raw);
  return Number.isFinite(n) ? n : null;
};

/**
 * Most Korean fonts have no width axis, so `font-stretch` alone is often a no-op.
 * Half of the scale delta is folded into letter-spacing as a visual approximation;
 * the exact values stay in the data-* attributes.
 */
const letterSpacingCss = (spacing: number, scale: number) =>
  `letter-spacing: ${Number((spacing / 100 + (scale - 100) / 200).toFixed(4))}em`;

export const FontStyle = TextStyle.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      fontFamily: {
        default: null,
        parseHTML: (el: HTMLElement) =>
          el.getAttribute("data-font-family") ||
          el.style.fontFamily.split(",")[0]?.replace(/["']/g, "").trim() ||
          null,
        renderHTML: (attrs: Record<string, any>) => {
          if (!attrs.fontFamily) return {};
          const family = String(attrs.fontFamily).replace(/["';]/g, "");
          return { "data-font-family": attrs.fontFamily, style: `font-family: "${family}"` };
        },
      },
      fontSizePt: {
        default: null,
        parseHTML: (el: HTMLElement) => {
          const data = toNumber(el.getAttribute("data-font-size-pt"));
          if (data !== null) return data;
          const css = el.style.fontSize;
          const n = toNumber(css);
          if (n === null) return null;
          if (css.endsWith("pt")) return n;
          return css.endsWith("px") ? n * 0.75 : null;
        },
        renderHTML: (attrs: Record<string, any>) =>
          attrs.fontSizePt == null
            ? {}
            : { "data-font-size-pt": attrs.fontSizePt, style: `font-size: ${attrs.fontSizePt}pt` },
      },
      letterSpacingPct: {
        default: null,
        parseHTML: (el: HTMLElement) => {
          const data = toNumber(el.getAttribute("data-letter-spacing-pct"));
          if (data !== null) return data;
          // With a char scale, the CSS letter-spacing includes the scale correction.
          if (el.hasAttribute("data-char-scale-pct")) return null;
          const css = el.style.letterSpacing;
          const n = css.endsWith("em") ? toNumber(css) : null;
          return n === null ? null : n * 100;
        },
        renderHTML: (attrs: Record<string, any>) => {
          if (attrs.letterSpacingPct == null) return {};
          const data = { "data-letter-spacing-pct": attrs.letterSpacingPct };
          const scale: number = attrs.charScalePct ?? 100;
          return scale === 100
            ? { ...data, style: letterSpacingCss(attrs.letterSpacingPct, 100) }
            : data;
        },
      },
      charScalePct: {
        default: null,
        parseHTML: (el: HTMLElement) =>
          toNumber(el.getAttribute("data-char-scale-pct")) ??
          (el.style.fontStretch.endsWith("%") ? toNumber(el.style.fontStretch) : null),
        renderHTML: (attrs: Record<string, any>) => {
          const scale: number | null = attrs.charScalePct;
          if (scale == null) return {};
          const css = [`font-stretch: ${scale}%`, `--ddoocs-scale: ${scale / 100}`];
          if (scale !== 100) css.push(letterSpacingCss(attrs.letterSpacingPct ?? 0, scale));
          return { "data-char-scale-pct": `${scale}`, style: css.join("; ") };
        },
      },
    };
  },

  addCommands() {
    return {
      ...this.parent?.(),
      setFontFamily:
        (font) =>
        ({ chain }) =>
          chain().setMark(this.name, { fontFamily: font }).removeEmptyTextStyle().run(),
      setFontSizePt:
        (pt) =>
        ({ chain }) =>
          chain()
            .setMark(this.name, { fontSizePt: pt === null ? null : clamp(pt, 1, 500) })
            .removeEmptyTextStyle()
            .run(),
      setLetterSpacingPct:
        (pct) =>
        ({ commands }) =>
          commands.setMark(this.name, { letterSpacingPct: clamp(pct, -50, 50) }),
      adjustLetterSpacingPct:
        (delta) =>
        ({ state, commands }) => {
          const current: number = getMarkAttributes(state, this.name).letterSpacingPct ?? 0;
          return commands.setLetterSpacingPct(current + delta);
        },
      setCharScalePct:
        (pct) =>
        ({ commands }) =>
          commands.setMark(this.name, { charScalePct: clamp(pct, 50, 200) }),
      adjustCharScalePct:
        (delta) =>
        ({ state, commands }) => {
          const current: number = getMarkAttributes(state, this.name).charScalePct ?? 100;
          return commands.setCharScalePct(current + delta);
        },
    };
  },
});

export default FontStyle;
