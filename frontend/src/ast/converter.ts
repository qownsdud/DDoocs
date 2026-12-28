/**
 * Bidirectional converter between the SSOT AST (`DDoocsDocument`) and Tiptap JSON.
 *
 * Fields the editor schema cannot hold (cell `widthMm`, table `caption`, block style of
 * non-text blocks, ...) are restored from the `base` document, matched by block id.
 */
import type { JSONContent } from "@tiptap/core";
import {
  DEFAULT_PARAGRAPH_STYLE,
  DEFAULT_TEXT_STYLE,
  type BlockNode,
  type DDoocsDocument,
  type InlineNode,
  type ParagraphStyle,
  type TableCellNode,
  type TableRowNode,
  type TextStyle,
} from "../types/document";

type Mark = NonNullable<JSONContent["marks"]>[number];
type ListType = NonNullable<BlockNode["listType"]>;

/**
 * `blockId` of a paragraph that exists only to satisfy the editor schema (empty cell,
 * empty document, skipped list level). It is dropped on the way back while still empty.
 */
const FILLER_ID = "__ddoocs_filler__";

const PX_PER_MM = 96 / 25.4;
const FALLBACK_COLUMN_MM = 25;
const CALLOUT_DEFAULTS = {
  calloutIcon: "💡",
  backgroundColor: "#fefce8",
  borderLeftColor: "#f59e0b",
};

const LIST_NODES: Record<ListType, { list: string; item: string }> = {
  bullet: { list: "bulletList", item: "listItem" },
  ordered: { list: "orderedList", item: "listItem" },
  task: { list: "taskList", item: "taskItem" },
};

const LEAF_TYPES = new Set([
  "hardBreak",
  "horizontalRule",
  "image",
  "resizableImage",
  "pageBreak",
  "mathInline",
  "mathBlock",
  "smartChip",
]);

/* ------------------------------ AST -> Tiptap ----------------------------- */

function styleToMarks(style: TextStyle): Mark[] {
  const marks: Mark[] = [
    {
      type: "textStyle",
      attrs: {
        fontFamily: style.fontFamily,
        fontSizePt: style.fontSizePt,
        color: style.color ?? null,
        letterSpacingPct: style.letterSpacingPct,
        charScalePct: style.charScalePct,
      },
    },
  ];
  if (style.bold) marks.push({ type: "bold" });
  if (style.italic) marks.push({ type: "italic" });
  if (style.underline) marks.push({ type: "underline" });
  if (style.strikethrough) marks.push({ type: "strike" });
  if (style.superscript) marks.push({ type: "superscript" });
  if (style.subscript) marks.push({ type: "subscript" });
  if (style.highlight) marks.push({ type: "highlight", attrs: { color: style.highlight } });
  if (style.link) marks.push({ type: "link", attrs: { href: style.link } });
  if (style.commentId) marks.push({ type: "comment", attrs: { commentId: style.commentId } });
  if (style.changeType) {
    marks.push({
      type: "trackChange",
      attrs: {
        changeType: style.changeType,
        changeId: style.changeId ?? null,
        changeAuthor: style.changeAuthor ?? null,
      },
    });
  }
  return marks;
}

function inlinesToContent(inlines: InlineNode[]): JSONContent[] {
  const out: JSONContent[] = [];
  for (const inline of inlines) {
    const marks = styleToMarks(inline.style);
    if (inline.type === "math_inline") {
      out.push({ type: "mathInline", attrs: { latex: inline.latex ?? inline.text }, marks });
    } else if (inline.type === "smart_chip") {
      out.push({
        type: "smartChip",
        attrs: { chipType: inline.chipType ?? "date", text: inline.text },
        marks,
      });
    } else {
      inline.text.split("\n").forEach((text, i) => {
        if (i > 0) out.push({ type: "hardBreak", marks });
        if (text) out.push({ type: "text", text, marks });
      });
    }
  }
  return out;
}

function paragraphAttrs(blockId: string, style: ParagraphStyle): Record<string, unknown> {
  return {
    blockId,
    align: style.align,
    lineHeight: style.lineHeight,
    spaceBeforePt: style.spaceBeforePt,
    spaceAfterPt: style.spaceAfterPt,
    indentLeftPt: style.indentLeftPt,
    indentFirstLinePt: style.indentFirstLinePt,
    backgroundColor: style.backgroundColor ?? null,
    borderLeftColor: style.borderLeftColor ?? null,
    borderBottomColor: style.borderBottomColor ?? null,
    borderBottomWidthPt: style.borderBottomWidthPt ?? null,
  };
}

function textblock(
  type: "paragraph" | "heading",
  block: BlockNode,
  extra: Record<string, unknown> = {},
  style: ParagraphStyle = block.style,
): JSONContent {
  return {
    type,
    attrs: { ...paragraphAttrs(block.id, style), ...extra },
    content: inlinesToContent(block.inlines),
  };
}

const fillerParagraph = (): JSONContent => ({
  type: "paragraph",
  attrs: paragraphAttrs(FILLER_ID, { ...DEFAULT_PARAGRAPH_STYLE }),
  content: [],
});

/** Builds nested list nodes from a run of consecutive `list_item` blocks. */
function buildLists(items: BlockNode[]): JSONContent[] {
  let index = 0;
  const levelOf = (block: BlockNode) => Math.max(0, block.listLevel ?? 0);
  const typeOf = (block: BlockNode): ListType => block.listType ?? "bullet";

  const makeItem = (type: ListType, block: BlockNode | null): JSONContent => ({
    type: LIST_NODES[type].item,
    ...(type === "task" ? { attrs: { checked: block?.checked ?? false } } : {}),
    content: [block ? textblock("paragraph", block) : fillerParagraph()],
  });

  const build = (depth: number): JSONContent[] => {
    const lists: JSONContent[] = [];
    let current: { type: ListType; node: JSONContent } | null = null;

    const open = (type: ListType) => {
      const node: JSONContent = { type: LIST_NODES[type].list, content: [] };
      lists.push(node);
      return { type, node };
    };

    while (index < items.length && levelOf(items[index]) >= depth) {
      const block = items[index];
      if (levelOf(block) === depth) {
        const type = typeOf(block);
        if (current?.type !== type) current = open(type);
        current.node.content!.push(makeItem(type, block));
        index += 1;
      } else {
        if (!current) {
          current = open(typeOf(block));
          current.node.content!.push(makeItem(current.type, null));
        }
        const parent: JSONContent = current.node.content![current.node.content!.length - 1];
        parent.content!.push(...build(depth + 1));
      }
    }
    return lists;
  };

  return build(0);
}

const mmToPx = (mm: number) => Math.round(mm * PX_PER_MM);

function tableToNode(block: BlockNode): JSONContent {
  const widths = block.colWidthsMm ?? [];
  const occupied: boolean[][] = [];

  const rows = (block.rows ?? []).map((row, r): JSONContent => {
    let col = 0;
    const cells = row.cells.map((cell): JSONContent => {
      while (occupied[r]?.[col]) col += 1;
      for (let dr = 0; dr < cell.rowSpan; dr += 1) {
        const line = (occupied[r + dr] ??= []);
        for (let dc = 0; dc < cell.colSpan; dc += 1) line[col + dc] = true;
      }
      const slice = widths.slice(col, col + cell.colSpan);
      col += cell.colSpan;
      const content = blocksToContent(cell.blocks);
      return {
        type: row.isHeader ? "tableHeader" : "tableCell",
        attrs: {
          colspan: cell.colSpan,
          rowspan: cell.rowSpan,
          colwidth: slice.length === cell.colSpan ? slice.map(mmToPx) : null,
          backgroundColor: cell.backgroundColor ?? null,
          verticalAlign: cell.verticalAlign,
          borderTop: cell.borderTop ?? null,
          borderBottom: cell.borderBottom ?? null,
          borderLeft: cell.borderLeft ?? null,
          borderRight: cell.borderRight ?? null,
          paddingPt: cell.paddingPt,
        },
        content: content.length ? content : [fillerParagraph()],
      };
    });
    return {
      type: "tableRow",
      attrs: { heightMm: row.heightMm ?? null, isHeader: row.isHeader },
      content: cells,
    };
  });

  return { type: "table", attrs: { blockId: block.id }, content: rows };
}

function blockToNode(block: BlockNode): JSONContent {
  switch (block.type) {
    case "heading":
      return textblock("heading", block, { level: Math.min(6, Math.max(1, block.level ?? 1)) });
    case "callout": {
      const { backgroundColor, borderLeftColor } = block.style;
      return {
        type: "calloutBox",
        // Colours belong to the box; the inner paragraph must not paint them again.
        attrs: {
          calloutIcon: block.calloutIcon ?? CALLOUT_DEFAULTS.calloutIcon,
          backgroundColor: backgroundColor ?? CALLOUT_DEFAULTS.backgroundColor,
          borderLeftColor: borderLeftColor ?? CALLOUT_DEFAULTS.borderLeftColor,
        },
        content: [
          textblock("paragraph", block, {}, {
            ...block.style,
            backgroundColor: null,
            borderLeftColor: null,
          }),
        ],
      };
    }
    case "code_block": {
      const text = block.inlines.map((inline) => inline.text).join("");
      return {
        type: "codeBlock",
        attrs: { blockId: block.id, language: block.language ?? null },
        content: text ? [{ type: "text", text }] : [],
      };
    }
    case "table":
      return tableToNode(block);
    case "image":
      return {
        type: "resizableImage",
        attrs: {
          blockId: block.id,
          src: block.src ?? "",
          widthMm: block.widthMm ?? null,
          heightMm: block.heightMm ?? null,
          align: block.align ?? "center",
          caption: block.caption ?? null,
          alt: block.alt ?? null,
        },
      };
    case "horizontal_rule":
      return { type: "horizontalRule", attrs: { blockId: block.id } };
    case "page_break":
      return { type: "pageBreak", attrs: { blockId: block.id } };
    case "math_block":
      return { type: "mathBlock", attrs: { blockId: block.id, latex: block.latex ?? "" } };
    default:
      return textblock("paragraph", block);
  }
}

function blocksToContent(blocks: BlockNode[]): JSONContent[] {
  const out: JSONContent[] = [];
  let i = 0;
  const takeRun = (type: BlockNode["type"]) => {
    const start = i;
    while (i < blocks.length && blocks[i].type === type) i += 1;
    return blocks.slice(start, i);
  };

  while (i < blocks.length) {
    const { type } = blocks[i];
    if (type === "list_item") {
      out.push(...buildLists(takeRun(type)));
    } else if (type === "blockquote") {
      out.push({
        type: "blockquote",
        content: takeRun(type).map((block) => textblock("paragraph", block)),
      });
    } else {
      out.push(blockToNode(blocks[i]));
      i += 1;
    }
  }
  return out;
}

export function documentToTiptap(doc: DDoocsDocument): JSONContent {
  const content = blocksToContent(doc.blocks);
  return { type: "doc", content: content.length ? content : [fillerParagraph()] };
}

/* ------------------------------ Tiptap -> AST ----------------------------- */

interface Context {
  /** Blocks of the base document by id, including those inside table cells. */
  previous: Map<string, BlockNode>;
  usedIds: Set<string>;
}

function indexBlocks(blocks: BlockNode[], into: Map<string, BlockNode>): Map<string, BlockNode> {
  for (const block of blocks) {
    into.set(block.id, block);
    for (const row of block.rows ?? []) {
      for (const cell of row.cells) indexBlocks(cell.blocks, into);
    }
  }
  return into;
}

/** Keeps the node's id; pasted duplicates and new nodes receive a fresh one. */
function claimId(node: JSONContent, ctx: Context): string {
  const raw: unknown = node.attrs?.blockId;
  const id =
    typeof raw === "string" && raw && raw !== FILLER_ID && !ctx.usedIds.has(raw)
      ? raw
      : crypto.randomUUID();
  ctx.usedIds.add(id);
  return id;
}

function marksToStyle(marks: Mark[] = []): TextStyle {
  const style: TextStyle = { ...DEFAULT_TEXT_STYLE, color: null };
  for (const mark of marks) {
    const attrs: Record<string, any> = mark.attrs ?? {};
    switch (mark.type) {
      case "textStyle":
        style.fontFamily = attrs.fontFamily ?? style.fontFamily;
        style.fontSizePt = attrs.fontSizePt ?? style.fontSizePt;
        style.color = attrs.color ?? null;
        style.letterSpacingPct = attrs.letterSpacingPct ?? style.letterSpacingPct;
        style.charScalePct = attrs.charScalePct ?? style.charScalePct;
        break;
      case "bold":
        style.bold = true;
        break;
      case "italic":
        style.italic = true;
        break;
      case "underline":
        style.underline = true;
        break;
      case "strike":
        style.strikethrough = true;
        break;
      case "superscript":
        style.superscript = true;
        break;
      case "subscript":
        style.subscript = true;
        break;
      case "highlight":
        // A highlight without a colour is the editor's default yellow.
        style.highlight = attrs.color ?? "#fef08a";
        break;
      case "link":
        style.link = attrs.href ?? null;
        break;
      case "comment":
        style.commentId = attrs.commentId ?? null;
        break;
      case "trackChange":
        style.changeType = attrs.changeType ?? "insert";
        style.changeId = attrs.changeId ?? null;
        style.changeAuthor = attrs.changeAuthor ?? null;
        break;
    }
  }
  if (style.color == null) delete style.color;
  return style;
}

/** Appends an inline, merging neighbouring text runs of identical style. */
function pushInline(into: InlineNode[], inline: InlineNode): void {
  const last = into[into.length - 1];
  if (
    last?.type === "text" &&
    inline.type === "text" &&
    JSON.stringify(last.style) === JSON.stringify(inline.style)
  ) {
    into[into.length - 1] = { ...last, text: last.text + inline.text };
  } else {
    into.push(inline);
  }
}

function contentToInlines(content: JSONContent[] = [], previous?: BlockNode): InlineNode[] {
  const out: InlineNode[] = [];
  for (const node of content) {
    const style = marksToStyle(node.marks);
    const attrs: Record<string, any> = node.attrs ?? {};
    if (node.type === "text") {
      pushInline(out, { type: "text", text: node.text ?? "", style });
    } else if (node.type === "hardBreak") {
      pushInline(out, { type: "text", text: "\n", style });
    } else if (node.type === "mathInline") {
      const latex: string = attrs.latex ?? "";
      const old = previous?.inlines.find((n) => n.type === "math_inline" && n.latex === latex);
      out.push({ type: "math_inline", text: old?.text ?? latex, latex, style });
    } else if (node.type === "smartChip") {
      out.push({
        type: "smart_chip",
        text: attrs.text ?? "",
        chipType: attrs.chipType ?? "date",
        style,
      });
    }
  }
  // Text nodes cannot be empty, so the style of an empty line survives only via `base`.
  if (!out.length && previous?.inlines.every((n) => n.type === "text" && !n.text)) {
    return previous.inlines;
  }
  return out;
}

function nodeToStyle(attrs: Record<string, any>): ParagraphStyle {
  const d = DEFAULT_PARAGRAPH_STYLE;
  const style: ParagraphStyle = {
    align: attrs.align ?? d.align,
    lineHeight: attrs.lineHeight ?? d.lineHeight,
    spaceBeforePt: attrs.spaceBeforePt ?? d.spaceBeforePt,
    spaceAfterPt: attrs.spaceAfterPt ?? d.spaceAfterPt,
    indentLeftPt: attrs.indentLeftPt ?? d.indentLeftPt,
    indentFirstLinePt: attrs.indentFirstLinePt ?? d.indentFirstLinePt,
  };
  if (attrs.backgroundColor) style.backgroundColor = attrs.backgroundColor;
  if (attrs.borderLeftColor) style.borderLeftColor = attrs.borderLeftColor;
  if (attrs.borderBottomColor) style.borderBottomColor = attrs.borderBottomColor;
  if (attrs.borderBottomWidthPt) style.borderBottomWidthPt = attrs.borderBottomWidthPt;
  return style;
}

function textToBlock(
  node: JSONContent,
  type: BlockNode["type"],
  ctx: Context,
  extra: Partial<BlockNode> = {},
): BlockNode {
  const id = claimId(node, ctx);
  return {
    id,
    type,
    ...extra,
    style: nodeToStyle(node.attrs ?? {}),
    inlines: contentToInlines(node.content, ctx.previous.get(id)),
  };
}

const isEmptyFiller = (node: JSONContent) =>
  node.type === "paragraph" && node.attrs?.blockId === FILLER_ID && !node.content?.length;

/** A block without paragraph attributes keeps its base style and unmapped fields. */
function objectBlock(node: JSONContent, type: BlockNode["type"], ctx: Context): BlockNode {
  const id = claimId(node, ctx);
  const old = ctx.previous.get(id);
  return old?.type === type
    ? { ...old }
    : { id, type, style: { ...DEFAULT_PARAGRAPH_STYLE }, inlines: [] };
}

function listToBlocks(
  list: JSONContent,
  listType: ListType,
  level: number,
  ctx: Context,
): BlockNode[] {
  const out: BlockNode[] = [];
  for (const item of list.content ?? []) {
    (item.content ?? []).forEach((child, i) => {
      const nested = listTypeOf(child);
      if (nested) {
        out.push(...listToBlocks(child, nested, level + 1, ctx));
      } else if (i === 0 && child.type === "paragraph") {
        if (isEmptyFiller(child)) return;
        out.push(
          textToBlock(child, "list_item", ctx, {
            listType,
            listLevel: level,
            ...(listType === "task" ? { checked: Boolean(item.attrs?.checked) } : {}),
          }),
        );
      } else {
        out.push(...nodeToBlocks(child, ctx));
      }
    });
  }
  return out;
}

function listTypeOf(node: JSONContent): ListType | null {
  if (node.type === "bulletList") return "bullet";
  if (node.type === "orderedList") return "ordered";
  if (node.type === "taskList") return "task";
  return null;
}

/** Paragraphs of one box become a single callout block, separated by line breaks. */
function calloutToBlocks(node: JSONContent, ctx: Context): BlockNode[] {
  const out: BlockNode[] = [];
  const attrs: Record<string, any> = node.attrs ?? {};
  let open: BlockNode | null = null;

  for (const child of node.content ?? []) {
    if (child.type !== "paragraph") {
      out.push(...nodeToBlocks(child, ctx));
      open = null;
      continue;
    }
    if (open) {
      pushInline(open.inlines, {
        type: "text",
        text: "\n",
        style: open.inlines[open.inlines.length - 1]?.style ?? marksToStyle(),
      });
      for (const inline of contentToInlines(child.content)) pushInline(open.inlines, inline);
      continue;
    }

    const block = textToBlock(child, "callout", ctx);
    const old = ctx.previous.get(block.id);
    // Editor defaults are not written back unless the base block already stored them.
    const keep = (value: unknown, fallback: string, stored: unknown): value is string =>
      typeof value === "string" && (value !== fallback || stored != null);

    block.inlines = [...block.inlines];
    if (keep(attrs.calloutIcon, CALLOUT_DEFAULTS.calloutIcon, old?.calloutIcon)) {
      block.calloutIcon = attrs.calloutIcon;
    }
    delete block.style.backgroundColor;
    delete block.style.borderLeftColor;
    for (const key of ["backgroundColor", "borderLeftColor"] as const) {
      const value: unknown = attrs[key];
      if (keep(value, CALLOUT_DEFAULTS[key], old?.style[key])) block.style[key] = value;
    }
    open = block;
    out.push(block);
  }
  return out;
}

function tableToBlock(node: JSONContent, ctx: Context): BlockNode {
  const block = objectBlock(node, "table", ctx);
  const oldRows = block.rows ?? [];
  const oldWidths = block.colWidthsMm ?? [];
  const occupied: boolean[][] = [];
  const pxByColumn: Array<number | undefined> = [];
  let columns = 0;

  const rows = (node.content ?? []).map((row, r): TableRowNode => {
    const nodes = row.content ?? [];
    const oldRow = oldRows[r];
    let col = 0;

    const cells = nodes.map((cellNode, c): TableCellNode => {
      const attrs: Record<string, any> = cellNode.attrs ?? {};
      const colSpan: number = attrs.colspan ?? 1;
      const rowSpan: number = attrs.rowspan ?? 1;

      while (occupied[r]?.[col]) col += 1;
      for (let dr = 0; dr < rowSpan; dr += 1) {
        const line = (occupied[r + dr] ??= []);
        for (let dc = 0; dc < colSpan; dc += 1) line[col + dc] = true;
      }
      const colwidth: number[] | null = attrs.colwidth ?? null;
      for (let dc = 0; dc < colSpan; dc += 1) {
        if (colwidth?.[dc]) pxByColumn[col + dc] = colwidth[dc];
      }
      col += colSpan;
      columns = Math.max(columns, col);

      const cell: TableCellNode = {
        colSpan,
        rowSpan,
        verticalAlign: attrs.verticalAlign ?? "middle",
        paddingPt: attrs.paddingPt ?? 4,
        blocks: contentToBlocks(cellNode.content, ctx),
      };
      const oldCell = oldRow?.cells.length === nodes.length ? oldRow.cells[c] : undefined;
      if (oldCell?.widthMm != null && oldCell.colSpan === colSpan) cell.widthMm = oldCell.widthMm;
      if (attrs.backgroundColor) cell.backgroundColor = attrs.backgroundColor;
      if (attrs.borderTop) cell.borderTop = attrs.borderTop;
      if (attrs.borderBottom) cell.borderBottom = attrs.borderBottom;
      if (attrs.borderLeft) cell.borderLeft = attrs.borderLeft;
      if (attrs.borderRight) cell.borderRight = attrs.borderRight;
      return cell;
    });

    const result: TableRowNode = {
      // The header toggle changes cell types only, so they outrank the row attribute.
      isHeader: nodes.length
        ? nodes.every((cell) => cell.type === "tableHeader")
        : Boolean(row.attrs?.isHeader),
      cells,
    };
    if (row.attrs?.heightMm != null) result.heightMm = row.attrs.heightMm;
    return result;
  });

  block.rows = rows;

  const sameShape = oldWidths.length === columns;
  const widths = Array.from({ length: columns }, (_, i): number | undefined => {
    const px = pxByColumn[i];
    const old = sameShape ? oldWidths[i] : undefined;
    if (px === undefined) return old;
    // Keep the exact base value while the column has not been resized.
    return old !== undefined && mmToPx(old) === px ? old : Number((px / PX_PER_MM).toFixed(2));
  });
  const known = widths.filter((w): w is number => w !== undefined);
  if (known.length) {
    const average = Number((known.reduce((a, b) => a + b, 0) / known.length).toFixed(2));
    block.colWidthsMm = widths.map((w) => w ?? (average || FALLBACK_COLUMN_MM));
  } else {
    delete block.colWidthsMm;
  }
  return block;
}

function nodeToBlocks(node: JSONContent, ctx: Context): BlockNode[] {
  const attrs: Record<string, any> = node.attrs ?? {};
  const listType = listTypeOf(node);
  if (listType) return listToBlocks(node, listType, 0, ctx);

  switch (node.type) {
    case "paragraph":
      return isEmptyFiller(node) ? [] : [textToBlock(node, "paragraph", ctx)];
    case "heading":
      return [textToBlock(node, "heading", ctx, { level: attrs.level ?? 1 })];
    case "blockquote":
      return (node.content ?? []).flatMap((child) =>
        child.type === "paragraph"
          ? [textToBlock(child, "blockquote", ctx)]
          : nodeToBlocks(child, ctx),
      );
    case "calloutBox":
      return calloutToBlocks(node, ctx);
    case "codeBlock": {
      const block = objectBlock(node, "code_block", ctx);
      const text = (node.content ?? []).map((child) => child.text ?? "").join("");
      const style = block.inlines[0]?.style ?? marksToStyle();
      block.inlines = text ? [{ type: "text", text, style }] : [];
      if (attrs.language) block.language = attrs.language;
      else delete block.language;
      return [block];
    }
    case "table":
      return [tableToBlock(node, ctx)];
    case "resizableImage": {
      const block = objectBlock(node, "image", ctx);
      block.src = attrs.src ?? "";
      for (const key of ["widthMm", "heightMm", "caption", "alt"] as const) delete block[key];
      if (attrs.widthMm != null) block.widthMm = attrs.widthMm;
      if (attrs.heightMm != null) block.heightMm = attrs.heightMm;
      if (attrs.caption != null) block.caption = attrs.caption;
      if (attrs.alt != null) block.alt = attrs.alt;
      // "center" is the node default; only an existing image without alignment stays without it.
      // New or pasted images have no base block and keep their alignment as it is.
      const unaligned = ctx.previous.get(block.id)?.type === "image" && block.align == null;
      if (attrs.align && !(attrs.align === "center" && unaligned)) {
        block.align = attrs.align;
      } else {
        delete block.align;
      }
      return [block];
    }
    case "horizontalRule":
      return [objectBlock(node, "horizontal_rule", ctx)];
    case "pageBreak":
      return [objectBlock(node, "page_break", ctx)];
    case "mathBlock":
      return [{ ...objectBlock(node, "math_block", ctx), latex: attrs.latex ?? "" }];
    default:
      return contentToBlocks(node.content, ctx);
  }
}

function contentToBlocks(content: JSONContent[] = [], ctx: Context): BlockNode[] {
  return content.flatMap((node) => nodeToBlocks(node, ctx));
}

export function tiptapToDocument(json: JSONContent, base: DDoocsDocument): DDoocsDocument {
  const ctx: Context = { previous: indexBlocks(base.blocks, new Map()), usedIds: new Set() };
  return { ...base, blocks: contentToBlocks(json.content, ctx) };
}

/* --------------------------------- Outline -------------------------------- */

/** ProseMirror `nodeSize` computed from JSON. */
function nodeSize(node: JSONContent): number {
  if (node.type === "text") return node.text?.length ?? 0;
  if (LEAF_TYPES.has(node.type ?? "")) return 1;
  return (node.content ?? []).reduce((sum, child) => sum + nodeSize(child), 2);
}

function plainText(node: JSONContent): string {
  if (node.type === "text") return node.text ?? "";
  if (node.type === "hardBreak") return " ";
  if (node.type === "smartChip") return node.attrs?.text ?? "";
  if (node.type === "mathInline") return node.attrs?.latex ?? "";
  return (node.content ?? []).map(plainText).join("");
}

export function extractOutline(
  json: JSONContent,
): Array<{ id: string; level: number; text: string; pos: number }> {
  const outline: Array<{ id: string; level: number; text: string; pos: number }> = [];

  const walk = (content: JSONContent[] = [], start: number) => {
    let pos = start;
    for (const node of content) {
      if (node.type === "heading") {
        outline.push({
          id: node.attrs?.blockId ?? `heading-${pos}`,
          level: node.attrs?.level ?? 1,
          text: plainText(node),
          pos,
        });
      } else {
        walk(node.content, pos + 1);
      }
      pos += nodeSize(node);
    }
  };

  walk(json.content, 0);
  return outline;
}
