import type { Editor } from "@tiptap/core";
import Table from "@tiptap/extension-table";
import TableCell from "@tiptap/extension-table-cell";
import TableHeader from "@tiptap/extension-table-header";
import TableRow from "@tiptap/extension-table-row";
import type { Node as PMNode } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { CellSelection, isInTable, selectedRect } from "@tiptap/pm/tables";
import type { BorderSpec } from "../types/document";

type Side = "Top" | "Bottom" | "Left" | "Right";
const SIDES: readonly Side[] = ["Top", "Bottom", "Left", "Right"];

const borderCss = (side: Side, border: BorderSpec) =>
  border.style === "none"
    ? `border-${side.toLowerCase()}: none`
    : `border-${side.toLowerCase()}: ${border.widthPt}pt ${border.style} ${border.color}`;

function borderAttribute(side: Side) {
  const name = `border${side}`;
  const dataName = `data-border-${side.toLowerCase()}`;
  return {
    default: null,
    parseHTML: (el: HTMLElement): BorderSpec | null => {
      const raw = el.getAttribute(dataName);
      if (!raw) return null;
      try {
        return JSON.parse(raw) as BorderSpec;
      } catch {
        return null;
      }
    },
    renderHTML: (attrs: Record<string, any>) => {
      const border = attrs[name] as BorderSpec | null;
      return border ? { [dataName]: JSON.stringify(border), style: borderCss(side, border) } : {};
    },
  };
}

function cellAttributes() {
  return {
    backgroundColor: {
      default: null,
      parseHTML: (el: HTMLElement) =>
        el.getAttribute("data-background-color") || el.style.backgroundColor || null,
      renderHTML: (attrs: Record<string, any>) =>
        attrs.backgroundColor
          ? {
              "data-background-color": attrs.backgroundColor,
              style: `background-color: ${attrs.backgroundColor}`,
            }
          : {},
    },
    verticalAlign: {
      default: "middle",
      parseHTML: (el: HTMLElement) => {
        const value = el.style.verticalAlign;
        return value === "top" || value === "middle" || value === "bottom" ? value : null;
      },
      renderHTML: (attrs: Record<string, any>) => ({
        style: `vertical-align: ${attrs.verticalAlign}`,
      }),
    },
    borderTop: borderAttribute("Top"),
    borderBottom: borderAttribute("Bottom"),
    borderLeft: borderAttribute("Left"),
    borderRight: borderAttribute("Right"),
    paddingPt: {
      default: 4,
      parseHTML: (el: HTMLElement) => {
        const n = Number.parseFloat(el.getAttribute("data-padding-pt") ?? "");
        return Number.isFinite(n) ? n : null;
      },
      renderHTML: (attrs: Record<string, any>) => ({
        "data-padding-pt": attrs.paddingPt,
        style: `padding: ${attrs.paddingPt}pt`,
      }),
    },
  };
}

/** Inserts an empty paragraph directly before or after the table holding the selection. */
export function insertParagraphAroundTable(editor: Editor, where: "before" | "after"): boolean {
  const { state, view } = editor;
  if (!editor.isEditable || !isInTable(state)) return false;
  const { table, tableStart } = selectedRect(state);
  const tablePos = tableStart - 1;
  const pos = where === "before" ? tablePos : tablePos + table.nodeSize;
  const paragraph = state.schema.nodes.paragraph?.createAndFill();
  if (!paragraph) return false;
  const $pos = state.doc.resolve(pos);
  if (!$pos.parent.canReplaceWith($pos.index(), $pos.index(), paragraph.type)) return false;
  const tr = state.tr.insert(pos, paragraph);
  tr.setSelection(TextSelection.create(tr.doc, pos + 1));
  view.dispatch(tr.scrollIntoView());
  view.focus();
  return true;
}

/** Leaves a table that starts or ends the document by creating a paragraph next to it. */
function escapeTable(editor: Editor, where: "before" | "after"): boolean {
  const { state, view } = editor;
  const { selection } = state;
  if (view.composing || !selection.empty || !isInTable(state)) return false;
  const rect = selectedRect(state);
  const tablePos = rect.tableStart - 1;
  const { $from } = selection;

  let cellDepth = $from.depth;
  while (cellDepth > 0 && !/cell/.test($from.node(cellDepth).type.spec.tableRole ?? "")) cellDepth -= 1;
  if (cellDepth === 0) return false;

  for (let d = cellDepth; d < $from.depth; d += 1) {
    const edgeIndex = where === "before" ? 0 : $from.node(d).childCount - 1;
    if ($from.index(d) !== edgeIndex) return false;
  }

  if (where === "before") {
    if (tablePos !== 0 || rect.top !== 0 || !view.endOfTextblock("up")) return false;
  } else {
    if (tablePos + rect.table.nodeSize !== state.doc.content.size) return false;
    if (rect.bottom !== rect.map.height || rect.right !== rect.map.width) return false;
    if ($from.parentOffset !== $from.parent.content.size) return false;
  }
  return insertParagraphAroundTable(editor, where);
}

/** Empties the selected cells; a whole-table selection is left to the default table deletion. */
function clearSelectedCells(editor: Editor): boolean {
  const { state, view } = editor;
  const { selection } = state;
  if (!(selection instanceof CellSelection)) return false;
  const { map, top, left, bottom, right } = selectedRect(state);
  if (top === 0 && left === 0 && bottom === map.height && right === map.width) return false;

  const paragraph = state.schema.nodes.paragraph;
  const tr = state.tr;
  selection.forEachCell((cell, pos) => {
    const first = cell.firstChild;
    if (cell.childCount === 1 && first?.type === paragraph && first.content.size === 0) return;
    const empty = paragraph.createAndFill();
    if (empty) tr.replaceWith(tr.mapping.map(pos + 1), tr.mapping.map(pos + cell.nodeSize - 1), empty);
  });
  if (tr.docChanged) view.dispatch(tr);
  return true;
}

export const EnhancedTable = Table.extend({
  addKeyboardShortcuts() {
    const parent: Record<string, any> = this.parent?.() ?? {};
    const remove = (key: "Delete" | "Backspace") => (props: unknown) =>
      clearSelectedCells(this.editor) || Boolean(parent[key]?.(props));
    return {
      ...parent,
      ArrowUp: () => escapeTable(this.editor, "before"),
      ArrowDown: () => escapeTable(this.editor, "after"),
      Delete: remove("Delete"),
      Backspace: remove("Backspace"),
    };
  },
});

export const EnhancedTableRow = TableRow.extend({
  addAttributes() {
    return {
      ...this.parent?.(),
      heightMm: {
        default: null,
        parseHTML: (el: HTMLElement) => {
          const n = Number.parseFloat(el.getAttribute("data-height-mm") ?? "");
          return Number.isFinite(n) ? n : null;
        },
        renderHTML: (attrs: Record<string, any>) =>
          attrs.heightMm
            ? { "data-height-mm": attrs.heightMm, style: `height: ${attrs.heightMm}mm` }
            : {},
      },
      isHeader: {
        default: false,
        parseHTML: (el: HTMLElement) => el.getAttribute("data-is-header") === "true",
        renderHTML: (attrs: Record<string, any>) =>
          attrs.isHeader ? { "data-is-header": "true" } : {},
      },
    };
  },
});

export const EnhancedTableCell = TableCell.extend({
  addAttributes() {
    return { ...this.parent?.(), ...cellAttributes() };
  },
});

export const EnhancedTableHeader = TableHeader.extend({
  addAttributes() {
    return { ...this.parent?.(), ...cellAttributes() };
  },
});

export type TableBorderPreset = "all" | "gov" | "horizontal" | "outer" | "none";

const NO_BORDER: BorderSpec = { style: "none", widthPt: 0, color: "#000000" };
const THIN: BorderSpec = { style: "solid", widthPt: 0.5, color: "#475569" };
const OUTER: BorderSpec = { style: "solid", widthPt: 1, color: "#334155" };
const GOV_THICK: BorderSpec = { style: "solid", widthPt: 1.5, color: "#1e3a8a" };
const GOV_INNER: BorderSpec = { style: "solid", widthPt: 0.5, color: "#cbd5e1" };

function presetBorder(preset: TableBorderPreset, side: Side, onEdge: boolean): BorderSpec {
  const horizontal = side === "Top" || side === "Bottom";
  switch (preset) {
    case "all":
      return THIN;
    case "gov":
      return horizontal ? (onEdge ? GOV_THICK : GOV_INNER) : NO_BORDER;
    case "horizontal":
      return horizontal ? THIN : NO_BORDER;
    case "outer":
      return onEdge ? OUTER : NO_BORDER;
    case "none":
      return NO_BORDER;
  }
}

/**
 * Applies a border preset to the selected cell block, or to the whole table
 * when only a cursor (or every cell) is selected.
 */
export function applyTableBorderPreset(editor: Editor, preset: TableBorderPreset): boolean {
  const { state } = editor;
  if (!isInTable(state)) return false;
  const rect = selectedRect(state);
  const { map, table, tableStart } = rect;
  const isPartial =
    state.selection instanceof CellSelection &&
    !(rect.top === 0 && rect.left === 0 && rect.bottom === map.height && rect.right === map.width);
  const area = isPartial ? rect : { top: 0, left: 0, bottom: map.height, right: map.width };

  const updates = new Map<number, Record<string, unknown>>();
  const setSide = (pos: number, side: Side, border: BorderSpec) => {
    const cell = table.nodeAt(pos);
    if (!cell) return;
    let attrs = updates.get(pos);
    if (!attrs) updates.set(pos, (attrs = { ...cell.attrs }));
    attrs[`border${side}`] = { ...border };
  };

  for (let row = area.top; row < area.bottom; row += 1) {
    for (let col = area.left; col < area.right; col += 1) {
      const pos = map.map[row * map.width + col];
      const cellRect = map.findCell(pos);
      const onEdge: Record<Side, boolean> = {
        Top: cellRect.top <= area.top,
        Bottom: cellRect.bottom >= area.bottom,
        Left: cellRect.left <= area.left,
        Right: cellRect.right >= area.right,
      };
      for (const side of SIDES) setSide(pos, side, presetBorder(preset, side, onEdge[side]));
    }
  }

  // Collapsed borders are shared, so the cells touching the block are updated too.
  if (isPartial) {
    for (let col = area.left; col < area.right; col += 1) {
      if (area.top > 0) {
        setSide(map.map[(area.top - 1) * map.width + col], "Bottom", presetBorder(preset, "Top", true));
      }
      if (area.bottom < map.height) {
        setSide(map.map[area.bottom * map.width + col], "Top", presetBorder(preset, "Bottom", true));
      }
    }
    for (let row = area.top; row < area.bottom; row += 1) {
      if (area.left > 0) {
        setSide(map.map[row * map.width + area.left - 1], "Right", presetBorder(preset, "Left", true));
      }
      if (area.right < map.width) {
        setSide(map.map[row * map.width + area.right], "Left", presetBorder(preset, "Right", true));
      }
    }
  }

  const tr = state.tr;
  // Attribute-only changes keep node sizes, so positions stay valid.
  updates.forEach((attrs, pos) => tr.setNodeMarkup(tableStart + pos, undefined, attrs));
  editor.view.dispatch(tr);
  return true;
}

export interface CellStats {
  count: number;
  sum: number;
  avg: number;
  min: number;
  max: number;
}

function parseCellNumber(cell: PMNode): number | null {
  const text = cell.textContent.replace(/[,\s₩$원%]/g, "");
  return /^[-+]?(\d+(\.\d*)?|\.\d+)$/.test(text) ? Number(text) : null;
}

const round = (n: number) => Number(n.toFixed(10));

function toStats(cells: PMNode[]): CellStats | null {
  const values = cells.map(parseCellNumber).filter((n): n is number => n !== null);
  if (values.length === 0) return null;
  const sum = values.reduce((a, b) => a + b, 0);
  return {
    count: values.length,
    sum: round(sum),
    avg: round(sum / values.length),
    min: values.reduce((a, b) => Math.min(a, b)),
    max: values.reduce((a, b) => Math.max(a, b)),
  };
}

/**
 * Block calculation over the selected cells. With only a cursor, the current
 * column is used, falling back to the current row when the column has no numbers.
 */
export function computeSelectedCellsStats(editor: Editor): CellStats | null {
  const { state } = editor;
  const { selection } = state;

  if (selection instanceof CellSelection) {
    const cells: PMNode[] = [];
    selection.forEachCell((cell) => cells.push(cell));
    return toStats(cells);
  }
  if (!isInTable(state)) return null;

  const { map, table, left, top } = selectedRect(state);
  const collect = (indices: number[]) =>
    [...new Set(indices.map((i) => map.map[i]))]
      .map((pos) => table.nodeAt(pos))
      .filter((c): c is PMNode => c !== null && c.type.name !== "tableHeader");

  const column = Array.from({ length: map.height }, (_, row) => row * map.width + left);
  const row = Array.from({ length: map.width }, (_, col) => top * map.width + col);
  return toStats(collect(column)) ?? toStats(collect(row));
}
