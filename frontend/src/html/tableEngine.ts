/**
 * Pure DOM table engine over a 2D slot matrix. Works on tables living in any
 * document (including iframes), so elements are identified by tag name rather
 * than `instanceof`.
 */
import type { TableBorderPreset } from "../extensions/EnhancedTable";
import type { BorderSpec } from "../types/document";
import type { HtmlCellStats } from "../types/htmlEditor";

export const CELL_SELECTED_ATTR = "data-ddoocs-cell-selected";

export interface TableMatrixSlot {
  cell: HTMLTableCellElement;
  row: number;
  col: number;
  isOrigin: boolean;
  rowSpan: number;
  colSpan: number;
}

interface CellCoords {
  row: number;
  col: number;
  rowSpan: number;
  colSpan: number;
}

/** Inclusive slot bounds. */
interface Rect {
  top: number;
  left: number;
  bottom: number;
  right: number;
}

type Side = "Top" | "Bottom" | "Left" | "Right";
const SIDES: readonly Side[] = ["Top", "Bottom", "Left", "Right"];

const NO_BORDER: BorderSpec = { style: "none", widthPt: 0, color: "#000000" };
const THIN: BorderSpec = { style: "solid", widthPt: 0.5, color: "#475569" };
const OUTER: BorderSpec = { style: "solid", widthPt: 1, color: "#334155" };
const GOV_THICK: BorderSpec = { style: "solid", widthPt: 1.5, color: "#1e3a8a" };
const GOV_INNER: BorderSpec = { style: "solid", widthPt: 0.5, color: "#cbd5e1" };

/**
 * Builds the slot grid. Row spans stop at the end of their row group, as in
 * browser layout. Ragged rows leave holes, so always index defensively.
 */
export function buildTableMatrix(table: HTMLTableElement): TableMatrixSlot[][] {
  const rows = Array.from(table.rows);
  const matrix: TableMatrixSlot[][] = rows.map(() => []);

  const groupEnd: number[] = new Array<number>(rows.length);
  for (let r = rows.length - 1; r >= 0; r -= 1) {
    const sameGroup = r + 1 < rows.length && rows[r + 1].parentNode === rows[r].parentNode;
    groupEnd[r] = sameGroup ? groupEnd[r + 1] : r + 1;
  }

  rows.forEach((tr, r) => {
    let col = 0;
    for (const cell of Array.from(tr.cells)) {
      while (matrix[r][col]) col += 1;
      const colSpan = Math.max(1, cell.colSpan || 1);
      const available = groupEnd[r] - r;
      // rowspan="0" means "to the end of the row group".
      const rowSpan = cell.rowSpan === 0 ? available : Math.min(Math.max(1, cell.rowSpan || 1), available);
      for (let dr = 0; dr < rowSpan; dr += 1) {
        for (let dc = 0; dc < colSpan; dc += 1) {
          if (matrix[r + dr][col + dc]) continue;
          matrix[r + dr][col + dc] = {
            cell,
            row: r + dr,
            col: col + dc,
            isOrigin: dr === 0 && dc === 0,
            rowSpan,
            colSpan,
          };
        }
      }
      col += colSpan;
    }
  });
  return matrix;
}

function coordsMap(matrix: TableMatrixSlot[][]): Map<HTMLTableCellElement, CellCoords> {
  const map = new Map<HTMLTableCellElement, CellCoords>();
  matrix.forEach((slots) =>
    slots.forEach(({ cell, row, col, isOrigin, rowSpan, colSpan }) => {
      if (isOrigin) map.set(cell, { row, col, rowSpan, colSpan });
    }),
  );
  return map;
}

const matrixWidth = (matrix: TableMatrixSlot[][]) =>
  matrix.reduce((width, slots) => Math.max(width, slots.length), 0);

export function findCellCoords(
  matrix: TableMatrixSlot[][],
  cell: HTMLTableCellElement,
): CellCoords | null {
  return coordsMap(matrix).get(cell) ?? null;
}

/** Unique cells touching the rectangle, in row-major order. */
function cellsInRect(matrix: TableMatrixSlot[][], rect: Rect): HTMLTableCellElement[] {
  const cells = new Set<HTMLTableCellElement>();
  for (let r = rect.top; r <= rect.bottom; r += 1) {
    for (let c = rect.left; c <= rect.right; c += 1) {
      const slot = matrix[r]?.[c];
      if (slot) cells.add(slot.cell);
    }
  }
  return [...cells];
}

/** Bounding rectangle of the cells, grown until no cell is only partly inside. */
function closedRect(matrix: TableMatrixSlot[][], cells: HTMLTableCellElement[]): Rect | null {
  const map = coordsMap(matrix);
  const rect: Rect = { top: Infinity, left: Infinity, bottom: -1, right: -1 };
  let changed = false;
  const include = (cell: HTMLTableCellElement) => {
    const at = map.get(cell);
    if (!at) return;
    const bottom = at.row + at.rowSpan - 1;
    const right = at.col + at.colSpan - 1;
    if (at.row < rect.top || at.col < rect.left || bottom > rect.bottom || right > rect.right) {
      rect.top = Math.min(rect.top, at.row);
      rect.left = Math.min(rect.left, at.col);
      rect.bottom = Math.max(rect.bottom, bottom);
      rect.right = Math.max(rect.right, right);
      changed = true;
    }
  };

  cells.forEach(include);
  if (rect.bottom < 0) return null;
  while (changed) {
    changed = false;
    cellsInRect(matrix, rect).forEach(include);
  }
  return rect;
}

export function clearCellSelection(doc: Document): void {
  doc.querySelectorAll(`[${CELL_SELECTED_ATTR}]`).forEach((el) => el.removeAttribute(CELL_SELECTED_ATTR));
}

function markCells(doc: Document, cells: HTMLTableCellElement[]): void {
  clearCellSelection(doc);
  cells.forEach((cell) => cell.setAttribute(CELL_SELECTED_ATTR, "true"));
}

export function getSelectedCells(
  doc: Document,
  activeCell: HTMLTableCellElement | null,
): HTMLTableCellElement[] {
  const marked = Array.from(
    doc.querySelectorAll<HTMLTableCellElement>(`[${CELL_SELECTED_ATTR}="true"]`),
  );
  if (marked.length > 0) return marked;
  return activeCell ? [activeCell] : [];
}

export function selectCellRect(
  table: HTMLTableElement,
  startCell: HTMLTableCellElement,
  endCell: HTMLTableCellElement,
): HTMLTableCellElement[] {
  const matrix = buildTableMatrix(table);
  if (!findCellCoords(matrix, startCell) || !findCellCoords(matrix, endCell)) return [];
  const rect = closedRect(matrix, [startCell, endCell]);
  if (!rect) return [];
  const cells = cellsInRect(matrix, rect);
  markCells(table.ownerDocument, cells);
  return cells;
}

export function selectF5Cells(
  table: HTMLTableElement,
  cell: HTMLTableCellElement,
  level: 1 | 2 | 3,
): HTMLTableCellElement[] {
  const matrix = buildTableMatrix(table);
  const at = findCellCoords(matrix, cell);
  if (!at) return [];
  let cells = [cell];
  if (level !== 1) {
    cells = cellsInRect(matrix, {
      top: level === 2 ? at.row : 0,
      bottom: level === 2 ? at.row + at.rowSpan - 1 : matrix.length - 1,
      left: 0,
      right: matrixWidth(matrix) - 1,
    });
  }
  markCells(table.ownerDocument, cells);
  return cells;
}

/** Writes effective spans back so that structural edits cannot revive overflowing ones. */
function normalizeSpans(matrix: TableMatrixSlot[][]): void {
  coordsMap(matrix).forEach(({ rowSpan, colSpan }, cell) => {
    if (cell.rowSpan !== rowSpan) cell.rowSpan = rowSpan;
    if (cell.colSpan !== colSpan) cell.colSpan = colSpan;
  });
}

/** Empty cell carrying over only the border and padding styling of the template. */
function createCell(template: HTMLTableCellElement, tag: "td" | "th"): HTMLTableCellElement {
  const doc = template.ownerDocument;
  const cell = doc.createElement(tag);
  for (const property of Array.from(template.style)) {
    if (/^(border|padding)/.test(property)) {
      cell.style.setProperty(
        property,
        template.style.getPropertyValue(property),
        template.style.getPropertyPriority(property),
      );
    }
  }
  for (const attr of Array.from(template.attributes)) {
    if (attr.name.startsWith("data-border-") || attr.name === "data-padding-pt") {
      cell.setAttribute(attr.name, attr.value);
    }
  }
  cell.appendChild(doc.createElement("br"));
  return cell;
}

const tagOf = (cell: HTMLTableCellElement): "td" | "th" => (cell.tagName === "TH" ? "th" : "td");

/** First cell of the row that originates in it at or after `col`. */
function firstCellFrom(
  tr: HTMLTableRowElement,
  map: Map<HTMLTableCellElement, CellCoords>,
  col: number,
): HTMLTableCellElement | null {
  return Array.from(tr.cells).find((cell) => (map.get(cell)?.col ?? -1) >= col) ?? null;
}

/** Removes a row and its row group when that leaves the group empty. */
function removeRow(tr: HTMLTableRowElement): void {
  const group = tr.parentElement;
  tr.remove();
  if (group && /^(THEAD|TBODY|TFOOT)$/.test(group.tagName) && !group.querySelector(":scope > tr")) {
    group.remove();
  }
}

/** Drops rows without own cells, shortening the spans that covered them. */
function removeCellLessRows(table: HTMLTableElement): void {
  for (let r = table.rows.length - 1; r >= 0; r -= 1) {
    const tr = table.rows[r];
    if (tr.cells.length > 0) continue;
    const covering = new Map<HTMLTableCellElement, number>();
    buildTableMatrix(table)[r]?.forEach(({ cell, rowSpan }) => covering.set(cell, rowSpan));
    covering.forEach((rowSpan, cell) => {
      cell.rowSpan = Math.max(1, rowSpan - 1);
    });
    removeRow(tr);
  }
}

export function addRow(
  cell: HTMLTableCellElement,
  where: "before" | "after",
): HTMLTableRowElement | null {
  const table = cell.closest("table");
  if (!table) return null;
  const matrix = buildTableMatrix(table);
  const at = findCellCoords(matrix, cell);
  if (!at) return null;
  normalizeSpans(matrix);

  const boundary = where === "before" ? at.row : at.row + at.rowSpan;
  const refIndex = where === "before" ? at.row : boundary - 1;
  const refRow = table.rows[refIndex];
  const group = refRow?.parentNode;
  if (!group) return null;

  const tr = table.ownerDocument.createElement("tr");
  const widened = new Set<HTMLTableCellElement>();
  const width = matrixWidth(matrix);
  for (let col = 0; col < width; col += 1) {
    const above = matrix[boundary - 1]?.[col];
    const below = matrix[boundary]?.[col];
    if (above && below && above.cell === below.cell) {
      if (!widened.has(above.cell)) {
        widened.add(above.cell);
        above.cell.rowSpan = above.rowSpan + 1;
      }
      continue;
    }
    const template = matrix[refIndex]?.[col]?.cell ?? cell;
    tr.appendChild(createCell(template, tagOf(template)));
  }
  group.insertBefore(tr, where === "before" ? refRow : refRow.nextSibling);
  return tr;
}

export function addColumn(cell: HTMLTableCellElement, where: "before" | "after"): void {
  const table = cell.closest("table");
  if (!table) return;
  const matrix = buildTableMatrix(table);
  const map = coordsMap(matrix);
  const at = map.get(cell);
  if (!at) return;
  normalizeSpans(matrix);

  const boundary = where === "before" ? at.col : at.col + at.colSpan;
  const templateCol = where === "before" ? at.col : boundary - 1;
  const widened = new Set<HTMLTableCellElement>();
  Array.from(table.rows).forEach((tr, r) => {
    const left = matrix[r]?.[boundary - 1];
    const right = matrix[r]?.[boundary];
    if (left && right && left.cell === right.cell) {
      if (!widened.has(left.cell)) {
        widened.add(left.cell);
        left.cell.colSpan = left.colSpan + 1;
      }
      return;
    }
    const isHeader =
      tr.parentElement?.tagName === "THEAD" ||
      (tr.cells.length > 0 && Array.from(tr.cells).every((c) => c.tagName === "TH"));
    const template = matrix[r]?.[templateCol]?.cell ?? right?.cell ?? cell;
    tr.insertBefore(createCell(template, isHeader ? "th" : "td"), firstCellFrom(tr, map, boundary));
  });
}

export function deleteRow(cell: HTMLTableCellElement): void {
  const table = cell.closest("table");
  if (!table) return;
  const matrix = buildTableMatrix(table);
  const map = coordsMap(matrix);
  const at = map.get(cell);
  if (!at) return;
  normalizeSpans(matrix);

  const index = at.row;
  const tr = table.rows[index];
  const nextRow = table.rows[index + 1];
  // Resolved before moving anything, so moved cells never serve as anchors.
  const nextCells = nextRow ? Array.from(nextRow.cells) : [];

  new Set(cellsInRect(matrix, { top: index, bottom: index, left: 0, right: matrixWidth(matrix) - 1 })).forEach(
    (current) => {
      const pos = map.get(current);
      if (!pos) return;
      if (pos.row < index) {
        current.rowSpan = Math.max(1, pos.rowSpan - 1);
      } else if (pos.rowSpan > 1 && nextRow) {
        current.rowSpan = pos.rowSpan - 1;
        const anchor = nextCells.find((c) => (map.get(c)?.col ?? -1) > pos.col) ?? null;
        nextRow.insertBefore(current, anchor);
      }
    },
  );

  removeRow(tr);
  if (table.rows.length === 0) table.remove();
}

export function deleteColumn(cell: HTMLTableCellElement): void {
  const table = cell.closest("table");
  if (!table) return;
  const matrix = buildTableMatrix(table);
  const at = findCellCoords(matrix, cell);
  if (!at) return;
  normalizeSpans(matrix);

  const column = cellsInRect(matrix, {
    top: 0,
    bottom: matrix.length - 1,
    left: at.col,
    right: at.col,
  });
  column.forEach((current) => {
    if (current.colSpan > 1) current.colSpan -= 1;
    else current.remove();
  });

  if (Array.from(table.rows).every((tr) => tr.cells.length === 0)) table.remove();
  else removeCellLessRows(table);
}

export function deleteTable(cell: HTMLTableCellElement): void {
  cell.closest("table")?.remove();
}

export function insertParagraphAroundTable(
  doc: Document,
  table: HTMLTableElement,
  where: "before" | "after",
): HTMLParagraphElement {
  const paragraph = doc.createElement("p");
  paragraph.appendChild(doc.createElement("br"));
  table.parentNode?.insertBefore(paragraph, where === "before" ? table : table.nextSibling);
  return paragraph;
}

export function canMergeCells(table: HTMLTableElement, cells: HTMLTableCellElement[]): boolean {
  return cells.length >= 2 && cells.every((cell) => cell.closest("table") === table);
}

const hasContent = (cell: HTMLTableCellElement) =>
  (cell.textContent ?? "").trim() !== "" ||
  cell.querySelector("img, table, svg, math, video, audio, iframe, canvas, input, hr, [data-latex]") !== null;

const LINE_END_TAGS = /^(BR|P|DIV|UL|OL|TABLE|H[1-6]|BLOCKQUOTE|PRE|HR|FIGURE)$/;

export function mergeCells(
  table: HTMLTableElement,
  cells: HTMLTableCellElement[],
): HTMLTableCellElement | null {
  if (!canMergeCells(table, cells)) return null;
  const matrix = buildTableMatrix(table);
  const rect = closedRect(matrix, cells);
  if (!rect) return null;
  const targets = cellsInRect(matrix, rect);
  const master = matrix[rect.top]?.[rect.left]?.cell ?? targets[0];
  if (!master || targets.length < 2) return null;
  normalizeSpans(matrix);

  const doc = table.ownerDocument;
  let masterFilled = hasContent(master);
  for (const source of targets) {
    if (source === master || !hasContent(source)) continue;
    if (!masterFilled) {
      master.textContent = "";
      masterFilled = true;
    } else {
      const last = master.lastChild;
      const endsLine = last !== null && last.nodeType === 1 && LINE_END_TAGS.test((last as Element).tagName);
      if (!endsLine) master.appendChild(doc.createElement("br"));
    }
    while (source.firstChild) master.appendChild(source.firstChild);
  }

  // A row span cannot cross row groups: pull the covered rows into the master's group.
  const rows = Array.from(table.rows);
  const group = rows[rect.top]?.parentNode;
  if (group) {
    const covered = rows.slice(rect.top, rect.bottom + 1);
    const outside = covered.filter((tr) => tr.parentNode !== group);
    const emptied = new Set(outside.map((tr) => tr.parentElement));
    outside.forEach((tr) => group.appendChild(tr));
    emptied.forEach((old) => {
      if (old && old !== table && old.children.length === 0) old.remove();
    });
  }

  targets.forEach((target) => {
    if (target !== master) target.remove();
  });
  master.colSpan = rect.right - rect.left + 1;
  master.rowSpan = rect.bottom - rect.top + 1;
  removeCellLessRows(table);
  markCells(doc, [master]);
  return master;
}

export function canSplitCell(cell: HTMLTableCellElement | null): boolean {
  return cell !== null;
}

export function splitCell(
  table: HTMLTableElement,
  cell: HTMLTableCellElement,
): HTMLTableCellElement[] {
  const matrix = buildTableMatrix(table);
  const map = coordsMap(matrix);
  const at = map.get(cell);
  if (!at) return [];
  normalizeSpans(matrix);
  const result = [cell];
  const tag = tagOf(cell);

  if (at.colSpan > 1 || at.rowSpan > 1) {
    cell.colSpan = 1;
    cell.rowSpan = 1;
    for (let r = at.row; r < at.row + at.rowSpan; r += 1) {
      const tr = table.rows[r];
      if (!tr) continue;
      const anchor = firstCellFrom(tr, map, at.col + at.colSpan);
      for (let c = at.col; c < at.col + at.colSpan; c += 1) {
        if (r === at.row && c === at.col) continue;
        const created = createCell(cell, tag);
        tr.insertBefore(created, anchor);
        result.push(created);
      }
    }
    return result;
  }

  const widened = new Set<HTMLTableCellElement>();
  matrix.forEach((slots, r) => {
    const slot = slots[at.col];
    if (r === at.row || !slot || widened.has(slot.cell)) return;
    widened.add(slot.cell);
    slot.cell.colSpan = slot.colSpan + 1;
  });
  const created = createCell(cell, tag);
  cell.parentNode?.insertBefore(created, cell.nextSibling);
  result.push(created);
  return result;
}

export function toggleHeaderRow(cell: HTMLTableCellElement): void {
  const tr = cell.parentElement;
  if (!tr || tr.tagName !== "TR") return;
  const cells = Array.from((tr as HTMLTableRowElement).cells);
  const tag = cells.every((c) => c.tagName === "TH") ? "td" : "th";
  for (const current of cells) {
    if (tagOf(current) === tag) continue;
    const replacement = current.ownerDocument.createElement(tag);
    for (const attr of Array.from(current.attributes)) replacement.setAttribute(attr.name, attr.value);
    while (current.firstChild) replacement.appendChild(current.firstChild);
    tr.replaceChild(replacement, current);
  }
}

export function setCellBackground(cells: HTMLTableCellElement[], color: string | null): void {
  cells.forEach((cell) => {
    cell.style.backgroundColor = color ?? "";
    // Keep an existing model attribute from overriding the new style on re-parse.
    if (!cell.hasAttribute("data-background-color")) return;
    if (color) cell.setAttribute("data-background-color", color);
    else cell.removeAttribute("data-background-color");
  });
}

export function setCellVerticalAlign(
  cells: HTMLTableCellElement[],
  align: "top" | "middle" | "bottom",
): void {
  cells.forEach((cell) => {
    cell.style.verticalAlign = align;
  });
}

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

function setBorder(cell: HTMLTableCellElement, side: Side, border: BorderSpec): void {
  const name = side.toLowerCase();
  cell.style.setProperty(
    `border-${name}`,
    border.style === "none" ? "none" : `${border.widthPt}pt ${border.style} ${border.color}`,
  );
  if (cell.hasAttribute(`data-border-${name}`)) {
    cell.setAttribute(`data-border-${name}`, JSON.stringify(border));
  }
}

export function applyTableBorderPreset(
  table: HTMLTableElement,
  cells: HTMLTableCellElement[],
  preset: TableBorderPreset,
): void {
  const matrix = buildTableMatrix(table);
  const width = matrixWidth(matrix);
  const whole: Rect = { top: 0, left: 0, bottom: matrix.length - 1, right: width - 1 };
  const area = cells.length === 0 ? whole : closedRect(matrix, cells);
  if (!area) return;
  const map = coordsMap(matrix);

  for (const cell of cellsInRect(matrix, area)) {
    const at = map.get(cell);
    if (!at) continue;
    const onEdge: Record<Side, boolean> = {
      Top: at.row <= area.top,
      Bottom: at.row + at.rowSpan - 1 >= area.bottom,
      Left: at.col <= area.left,
      Right: at.col + at.colSpan - 1 >= area.right,
    };
    for (const side of SIDES) setBorder(cell, side, presetBorder(preset, side, onEdge[side]));
  }

  // Collapsed borders are shared, so the cells touching the block are updated too.
  const touch = (rect: Rect, side: Side, opposite: Side) => {
    const border = presetBorder(preset, opposite, true);
    for (const cell of cellsInRect(matrix, rect)) setBorder(cell, side, border);
  };
  if (area.top > 0) touch({ ...area, top: area.top - 1, bottom: area.top - 1 }, "Bottom", "Top");
  if (area.bottom < whole.bottom) {
    touch({ ...area, top: area.bottom + 1, bottom: area.bottom + 1 }, "Top", "Bottom");
  }
  if (area.left > 0) touch({ ...area, left: area.left - 1, right: area.left - 1 }, "Right", "Left");
  if (area.right < whole.right) {
    touch({ ...area, left: area.right + 1, right: area.right + 1 }, "Left", "Right");
  }
}

function parseCellNumber(cell: HTMLTableCellElement): number | null {
  const text = (cell.textContent ?? "").replace(/[,\s₩$€£¥원%]/g, "");
  return /^[-+]?(\d+(\.\d*)?|\.\d+)$/.test(text) ? Number(text) : null;
}

const round = (n: number) => Number(n.toFixed(10));

export function computeHtmlCellsStats(cells: HTMLTableCellElement[]): HtmlCellStats | null {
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
