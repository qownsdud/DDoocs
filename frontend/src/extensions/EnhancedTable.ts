import type { Editor } from "@tiptap/core";
import Table from "@tiptap/extension-table";
import TableCell from "@tiptap/extension-table-cell";
import TableHeader from "@tiptap/extension-table-header";
import TableRow from "@tiptap/extension-table-row";
import type { Node as PMNode } from "@tiptap/pm/model";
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

export const EnhancedTable = Table.extend({});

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

/** Applies a border preset to the whole table containing the selection. */
export function applyTableBorderPreset(editor: Editor, preset: TableBorderPreset): boolean {
  const { state } = editor;
  if (!isInTable(state)) return false;
  const { map, table, tableStart } = selectedRect(state);
  const tr = state.tr;

  for (const pos of new Set(map.map)) {
    const cell = table.nodeAt(pos);
    if (!cell) continue;
    const rect = map.findCell(pos);
    const onEdge: Record<Side, boolean> = {
      Top: rect.top === 0,
      Bottom: rect.bottom === map.height,
      Left: rect.left === 0,
      Right: rect.right === map.width,
    };
    const attrs: Record<string, unknown> = { ...cell.attrs };
    for (const side of SIDES) {
      attrs[`border${side}`] = { ...presetBorder(preset, side, onEdge[side]) };
    }
    // Attribute-only changes keep node sizes, so positions stay valid.
    tr.setNodeMarkup(tableStart + pos, undefined, attrs);
  }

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
