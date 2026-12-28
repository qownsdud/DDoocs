package com.ddoocs.bridge.doc;

import com.ddoocs.bridge.model.DocAst;
import com.ddoocs.bridge.model.DocAst.BlockNode;
import com.ddoocs.bridge.model.DocAst.BorderSpec;
import com.ddoocs.bridge.model.DocAst.InlineNode;
import com.ddoocs.bridge.model.DocAst.PageSetup;
import com.ddoocs.bridge.model.DocAst.ParagraphStyle;
import com.ddoocs.bridge.model.DocAst.TableCellNode;
import com.ddoocs.bridge.model.DocAst.TableRowNode;
import com.ddoocs.bridge.model.DocAst.TextStyle;

import org.apache.poi.hpsf.SummaryInformation;
import org.apache.poi.hwpf.HWPFDocument;
import org.apache.poi.hwpf.model.PicturesTable;
import org.apache.poi.hwpf.usermodel.BorderCode;
import org.apache.poi.hwpf.usermodel.CharacterRun;
import org.apache.poi.hwpf.usermodel.Paragraph;
import org.apache.poi.hwpf.usermodel.Picture;
import org.apache.poi.hwpf.usermodel.Range;
import org.apache.poi.hwpf.usermodel.Section;
import org.apache.poi.hwpf.usermodel.Table;
import org.apache.poi.hwpf.usermodel.TableCell;
import org.apache.poi.hwpf.usermodel.TableRow;

import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Date;
import java.util.Deque;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;

/** Imports legacy OLE2 Word (.doc) files into the document AST. */
public final class DocBinaryImporter {

    /** Cell edges closer than this (twips) are treated as the same column boundary. */
    private static final int EDGE_TOLERANCE_TWIPS = 15;

    /** Word 97 indexed colors (ico); index 0 is "auto". */
    private static final String[] ICO_COLORS = {
        null, "#000000", "#0000ff", "#00ffff", "#00ff00", "#ff00ff", "#ff0000", "#ffff00", "#ffffff",
        "#000080", "#008080", "#008000", "#800080", "#800000", "#808000", "#808080", "#c0c0c0"
    };

    private final PicturesTable pictures;
    /** Data URIs already emitted at their position in the text. */
    private final Set<String> placedPictures = new HashSet<>();

    private DocBinaryImporter(PicturesTable pictures) {
        this.pictures = pictures;
    }

    public static void importFile(String inputPath, String outputPath) throws Exception {
        DocAst.Document doc = new DocAst.Document();
        try (InputStream in = Files.newInputStream(Paths.get(inputPath));
             HWPFDocument source = new HWPFDocument(in)) {
            readMetadata(source, doc.metadata);
            Range range = source.getRange();
            if (range.numSections() > 0) {
                readPageSetup(range.getSection(0), doc.pageSetup);
            }
            DocBinaryImporter importer = new DocBinaryImporter(source.getPicturesTable());
            importer.readBlocks(range, 0, doc.blocks);
            importer.appendUnplacedPictures(doc.blocks);
        }
        DocAst.writeDocument(doc, outputPath);
    }

    private static void readMetadata(HWPFDocument source, DocAst.Metadata meta) {
        meta.sourceFormat = "doc";
        SummaryInformation info = source.getSummaryInformation();
        if (info == null) {
            return;
        }
        meta.title = info.getTitle() == null ? "" : info.getTitle();
        meta.author = info.getAuthor() == null ? "" : info.getAuthor();
        meta.createdAt = isoDate(info.getCreateDateTime());
        meta.modifiedAt = isoDate(info.getLastSaveDateTime());
    }

    private static String isoDate(Date date) {
        return date == null ? "" : date.toInstant().toString();
    }

    private static void readPageSetup(Section section, PageSetup page) {
        if (section.getPageWidth() > 0 && section.getPageHeight() > 0) {
            page.widthMm = twipsToMm(section.getPageWidth());
            page.heightMm = twipsToMm(section.getPageHeight());
        }
        page.orientation = page.widthMm > page.heightMm ? "landscape" : "portrait";
        page.paperSize = paperName(Math.min(page.widthMm, page.heightMm), Math.max(page.widthMm, page.heightMm));
        // Negative vertical margins mean "exact" in Word; only the magnitude matters here.
        page.marginTopMm = twipsToMm(Math.abs(section.getMarginTop()));
        page.marginBottomMm = twipsToMm(Math.abs(section.getMarginBottom()));
        page.marginLeftMm = twipsToMm(section.getMarginLeft());
        page.marginRightMm = twipsToMm(section.getMarginRight());
        page.columns = Math.max(1, section.getNumColumns());
        if (page.columns > 1) {
            page.columnGapMm = twipsToMm(section.getDistanceBetweenColumns());
        }
    }

    private static String paperName(double shortMm, double longMm) {
        String[] names = {"A4", "A3", "A5", "B5", "Letter", "Legal"};
        double[][] sizes = {{210, 297}, {297, 420}, {148, 210}, {182, 257}, {215.9, 279.4}, {215.9, 355.6}};
        for (int i = 0; i < names.length; i++) {
            if (Math.abs(shortMm - sizes[i][0]) < 1.5 && Math.abs(longMm - sizes[i][1]) < 1.5) {
                return names[i];
            }
        }
        return "custom";
    }

    /** Reads paragraphs of {@code range}; those nested deeper than {@code tableLevel} become table blocks. */
    private void readBlocks(Range range, int tableLevel, List<BlockNode> out) {
        int count = range.numParagraphs();
        int i = 0;
        while (i < count) {
            Paragraph p = range.getParagraph(i);
            if (p.isInTable() && levelOf(p) > tableLevel) {
                Table table = null;
                try {
                    table = range.getTable(p);
                } catch (IllegalArgumentException e) {
                    // Malformed table structure: keep the content as plain paragraphs.
                    System.err.println("Table skipped, importing as text: " + e.getMessage());
                }
                if (table != null && table.numRows() > 0) {
                    out.add(readTable(table, levelOf(p)));
                    int end = table.getEndOffset();
                    i++;
                    while (i < count && range.getParagraph(i).getStartOffset() < end) {
                        i++;
                    }
                    continue;
                }
            }
            readParagraph(p, out);
            i++;
        }
    }

    private static int levelOf(Paragraph p) {
        return Math.max(1, p.getTableLevel());
    }

    private void readParagraph(Paragraph p, List<BlockNode> out) {
        BlockNode block = new BlockNode("paragraph");
        List<BlockNode> images = new ArrayList<>();
        // One entry per open field; true while inside its instruction part (hidden text).
        Deque<Boolean> fields = new ArrayDeque<>();
        double maxFontPt = 0;

        for (int i = 0; i < p.numCharacterRuns(); i++) {
            CharacterRun run = p.getCharacterRun(i);
            if (run.isMarkedDeleted()) {
                continue;
            }
            if (pictures.hasPicture(run)) {
                BlockNode image = toImage(pictures.extractPicture(run, true));
                if (image != null) {
                    image.align = alignOf(p);
                    placedPictures.add(image.src);
                    images.add(image);
                }
                continue;
            }
            String text = cleanText(run.text(), fields);
            if (text.isEmpty()) {
                continue;
            }
            InlineNode inline = new InlineNode(text);
            readTextStyle(run, inline.style);
            maxFontPt = Math.max(maxFontPt, inline.style.fontSizePt);
            block.inlines.add(inline);
        }

        readParagraphStyle(p, block.style, maxFontPt > 0 ? maxFontPt : 10.0);
        if (!block.inlines.isEmpty() || images.isEmpty()) {
            out.add(block);
        }
        out.addAll(images);
    }

    /** Drops control characters and field instructions, keeping field results. */
    private static String cleanText(String raw, Deque<Boolean> fields) {
        StringBuilder sb = new StringBuilder(raw.length());
        for (int i = 0; i < raw.length(); i++) {
            char c = raw.charAt(i);
            if (c == '\u0013') {
                fields.push(true);
            } else if (c == '\u0014') {
                if (!fields.isEmpty()) {
                    fields.pop();
                    fields.push(false);
                }
            } else if (c == '\u0015') {
                if (!fields.isEmpty()) {
                    fields.pop();
                }
            } else if (fields.contains(true)) {
                continue;
            } else if (c == 0x0B) {
                sb.append('\n');
            } else if (c == 0x1E) {
                sb.append('-');
            } else if (c == '\t' || c >= 0x20) {
                sb.append(c);
            }
        }
        return sb.toString();
    }

    private static void readTextStyle(CharacterRun run, TextStyle style) {
        String font = run.getFontName();
        if (font != null && !font.isEmpty()) {
            style.fontFamily = font;
        }
        if (run.getFontSize() > 0) {
            style.fontSizePt = run.getFontSize() / 2.0;
        }
        style.bold = run.isBold();
        style.italic = run.isItalic();
        style.underline = run.getUnderlineCode() != 0;
        style.strikethrough = run.isStrikeThrough() || run.isDoubleStrikeThrough();
        style.superscript = run.getSubSuperScriptIndex() == 1;
        style.subscript = run.getSubSuperScriptIndex() == 2;

        int bgr = run.getIco24();
        if ((bgr & 0xFF000000) == 0) { // a set high byte means "auto"
            style.color = DocAst.colorToHex(bgr & 0xFF, (bgr >> 8) & 0xFF, (bgr >> 16) & 0xFF);
        }
        if (run.isHighlighted()) {
            style.highlight = icoToHex(run.getHighlightedColor());
        }
        style.letterSpacingPct = round2(run.getCharacterSpacing() / 20.0 / style.fontSizePt * 100.0);
    }

    private static void readParagraphStyle(Paragraph p, ParagraphStyle style, double fontPt) {
        style.align = alignOf(p);
        style.spaceBeforePt = p.getSpacingBefore() / 20.0;
        style.spaceAfterPt = p.getSpacingAfter() / 20.0;
        style.indentLeftPt = p.getIndentFromLeft() / 20.0;
        style.indentFirstLinePt = p.getFirstLineIndent() / 20.0;

        // LSPD: low word = dyaLine, high word = 1 when dyaLine is a multiple of 240ths of a line.
        int lspd = p.getLineSpacing().toInt();
        int dyaLine = (short) (lspd & 0xFFFF);
        boolean multiple = (lspd >> 16) != 0;
        if (dyaLine == 0) {
            style.lineHeight = 100.0;
        } else if (multiple) {
            style.lineHeight = round2(Math.abs(dyaLine) / 240.0 * 100.0);
        } else {
            double pct = round2(Math.abs(dyaLine) / 20.0 / fontPt * 100.0);
            style.lineHeight = dyaLine < 0 ? pct : Math.max(100.0, pct); // negative = exact, positive = at least
        }
    }

    private static String alignOf(Paragraph p) {
        switch (p.getJustification()) {
            case 0:
                return "left";
            case 1:
                return "center";
            case 2:
                return "right";
            default:
                return "justify";
        }
    }

    /** A cell after horizontal merging, positioned by its edges in twips. */
    private static final class CellBox {
        TableCell cell;
        int left;
        int right;
        int col;
        int endCol;

        boolean continuesVertically() {
            return cell.isVerticallyMerged() && !cell.isFirstVerticallyMerged();
        }
    }

    private BlockNode readTable(Table table, int level) {
        List<List<CellBox>> grid = new ArrayList<>();
        TreeSet<Integer> rawEdges = new TreeSet<>();
        for (int r = 0; r < table.numRows(); r++) {
            TableRow row = table.getRow(r);
            List<CellBox> boxes = new ArrayList<>();
            for (int c = 0; c < row.numCells(); c++) {
                TableCell cell = row.getCell(c);
                int right = cell.getLeftEdge() + cell.getWidth();
                if (cell.isMerged() && !cell.isFirstMerged() && !boxes.isEmpty()) {
                    CellBox previous = boxes.get(boxes.size() - 1);
                    previous.right = Math.max(previous.right, right);
                    continue;
                }
                CellBox box = new CellBox();
                box.cell = cell;
                box.left = cell.getLeftEdge();
                box.right = right;
                boxes.add(box);
            }
            for (CellBox box : boxes) {
                rawEdges.add(box.left);
                rawEdges.add(box.right);
            }
            grid.add(boxes);
        }

        List<Integer> edges = new ArrayList<>();
        for (int edge : rawEdges) {
            if (edges.isEmpty() || edge - edges.get(edges.size() - 1) > EDGE_TOLERANCE_TWIPS) {
                edges.add(edge);
            }
        }
        for (List<CellBox> boxes : grid) {
            for (CellBox box : boxes) {
                box.col = nearestEdge(edges, box.left);
                box.endCol = nearestEdge(edges, box.right);
            }
        }

        BlockNode block = new BlockNode("table");
        block.colWidthsMm = new ArrayList<>();
        for (int i = 1; i < edges.size(); i++) {
            block.colWidthsMm.add(twipsToMm(edges.get(i) - edges.get(i - 1)));
        }
        block.rows = new ArrayList<>();
        for (int r = 0; r < grid.size(); r++) {
            TableRow row = table.getRow(r);
            TableRowNode rowNode = new TableRowNode();
            rowNode.isHeader = row.isTableHeader();
            if (row.getRowHeight() != 0) {
                rowNode.heightMm = twipsToMm(Math.abs(row.getRowHeight())); // negative = exact height
            }
            List<CellBox> boxes = grid.get(r);
            for (int c = 0; c < boxes.size(); c++) {
                CellBox box = boxes.get(c);
                if (box.continuesVertically() && r > 0) {
                    continue; // covered by the rowSpan of a cell above
                }
                TableCellNode cellNode = new TableCellNode();
                cellNode.colSpan = Math.max(1, box.endCol - box.col);
                cellNode.rowSpan = rowSpan(grid, r, box);
                cellNode.widthMm = twipsToMm(box.right - box.left);
                cellNode.verticalAlign = verticalAlignOf(box.cell);
                readBorders(cellNode, box.cell, row, r == 0, r + cellNode.rowSpan >= grid.size(),
                        c == 0, c == boxes.size() - 1);
                readBlocks(box.cell, level, cellNode.blocks);
                if (cellNode.blocks.isEmpty()) {
                    cellNode.blocks.add(new BlockNode("paragraph"));
                }
                rowNode.cells.add(cellNode);
            }
            block.rows.add(rowNode);
        }
        return block;
    }

    private static int nearestEdge(List<Integer> edges, int value) {
        int best = 0;
        for (int i = 1; i < edges.size(); i++) {
            if (Math.abs(edges.get(i) - value) < Math.abs(edges.get(best) - value)) {
                best = i;
            }
        }
        return best;
    }

    private static int rowSpan(List<List<CellBox>> grid, int rowIndex, CellBox box) {
        int span = 1;
        if (!box.cell.isVerticallyMerged()) {
            return span;
        }
        for (int r = rowIndex + 1; r < grid.size(); r++) {
            boolean continued = false;
            for (CellBox below : grid.get(r)) {
                if (below.col == box.col && below.continuesVertically()) {
                    continued = true;
                    break;
                }
            }
            if (!continued) {
                break;
            }
            span++;
        }
        return span;
    }

    private static String verticalAlignOf(TableCell cell) {
        switch (cell.getVertAlign()) {
            case 1:
                return "middle";
            case 2:
                return "bottom";
            default:
                return "top";
        }
    }

    /** Cell borders win; otherwise fall back to the row's outer or inner table borders. */
    private static void readBorders(TableCellNode node, TableCell cell, TableRow row,
                                    boolean top, boolean bottom, boolean left, boolean right) {
        node.borderTop = toBorder(cell.getBrcTop(), top ? row.getTopBorder() : row.getHorizontalBorder());
        node.borderBottom = toBorder(cell.getBrcBottom(), bottom ? row.getBottomBorder() : row.getHorizontalBorder());
        node.borderLeft = toBorder(cell.getBrcLeft(), left ? row.getLeftBorder() : row.getVerticalBorder());
        node.borderRight = toBorder(cell.getBrcRight(), right ? row.getRightBorder() : row.getVerticalBorder());
    }

    private static BorderSpec toBorder(BorderCode own, BorderCode fallback) {
        BorderCode code = own != null && own.getBorderType() != 0 ? own : fallback;
        if (code == null || code.getBorderType() == 0) {
            return null;
        }
        String style;
        switch (code.getBorderType()) {
            case 3:
                style = "double";
                break;
            case 6:
                style = "dotted";
                break;
            case 7:
            case 22:
                style = "dashed";
                break;
            default:
                style = "solid";
        }
        String color = icoToHex(code.getColor());
        double widthPt = code.getLineWidth() > 0 ? code.getLineWidth() / 8.0 : 0.5;
        return new BorderSpec(style, widthPt, color == null ? "#000000" : color);
    }

    /** Adds pictures not anchored to a text run (e.g. floating drawings) at the end of the document. */
    private void appendUnplacedPictures(List<BlockNode> out) {
        for (Picture picture : pictures.getAllPictures()) {
            BlockNode image = toImage(picture);
            if (image != null && !placedPictures.contains(image.src)) {
                out.add(image);
            }
        }
    }

    private static BlockNode toImage(Picture picture) {
        if (picture == null) {
            return null;
        }
        byte[] content = picture.getContent();
        if (content == null || content.length == 0) {
            return null;
        }
        BlockNode image = new BlockNode("image");
        image.src = "data:" + picture.getMimeType() + ";base64," + Base64.getEncoder().encodeToString(content);
        image.align = "left";
        image.widthMm = pictureMm(picture.getDxaGoal(), picture.getHorizontalScalingFactor());
        image.heightMm = pictureMm(picture.getDyaGoal(), picture.getVerticalScalingFactor());
        return image;
    }

    /** {@code scale} is in tenths of a percent; returns null when the size is unknown. */
    private static Double pictureMm(int goalTwips, int scale) {
        if (goalTwips <= 0) {
            return null;
        }
        return twipsToMm(goalTwips * (scale > 0 ? scale / 1000.0 : 1.0));
    }

    private static String icoToHex(int ico) {
        return ico > 0 && ico < ICO_COLORS.length ? ICO_COLORS[ico] : null;
    }

    private static double twipsToMm(double twips) {
        return round2(twips * 25.4 / 1440.0);
    }

    private static double round2(double value) {
        return Math.round(value * 100.0) / 100.0;
    }
}
