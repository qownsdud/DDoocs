package com.ddoocs.bridge.hwp;

import com.ddoocs.bridge.model.DocAst;
import com.ddoocs.bridge.model.DocAst.BlockNode;
import com.ddoocs.bridge.model.DocAst.BorderSpec;
import com.ddoocs.bridge.model.DocAst.InlineNode;
import com.ddoocs.bridge.model.DocAst.PageSetup;
import com.ddoocs.bridge.model.DocAst.ParagraphStyle;
import com.ddoocs.bridge.model.DocAst.TableCellNode;
import com.ddoocs.bridge.model.DocAst.TableRowNode;
import com.ddoocs.bridge.model.DocAst.TextStyle;

import kr.dogfoot.hwplib.object.HWPFile;
import kr.dogfoot.hwplib.object.bindata.EmbeddedBinaryData;
import kr.dogfoot.hwplib.object.bodytext.ParagraphListInterface;
import kr.dogfoot.hwplib.object.bodytext.Section;
import kr.dogfoot.hwplib.object.bodytext.control.Control;
import kr.dogfoot.hwplib.object.bodytext.control.ControlSectionDefine;
import kr.dogfoot.hwplib.object.bodytext.control.ControlTable;
import kr.dogfoot.hwplib.object.bodytext.control.ControlType;
import kr.dogfoot.hwplib.object.bodytext.control.ctrlheader.CtrlHeaderGso;
import kr.dogfoot.hwplib.object.bodytext.control.ctrlheader.gso.HeightCriterion;
import kr.dogfoot.hwplib.object.bodytext.control.ctrlheader.gso.ObjectNumberSort;
import kr.dogfoot.hwplib.object.bodytext.control.ctrlheader.gso.WidthCriterion;
import kr.dogfoot.hwplib.object.bodytext.control.gso.ControlPicture;
import kr.dogfoot.hwplib.object.bodytext.control.gso.GsoControlType;
import kr.dogfoot.hwplib.object.bodytext.control.gso.shapecomponent.ShapeComponent;
import kr.dogfoot.hwplib.object.bodytext.control.gso.shapecomponenteach.ShapeComponentPicture;
import kr.dogfoot.hwplib.object.bodytext.control.sectiondefine.PageDef;
import kr.dogfoot.hwplib.object.bodytext.control.table.Cell;
import kr.dogfoot.hwplib.object.bodytext.control.table.ListHeaderForCell;
import kr.dogfoot.hwplib.object.bodytext.control.table.Row;
import kr.dogfoot.hwplib.object.bodytext.control.table.Table;
import kr.dogfoot.hwplib.object.bodytext.paragraph.Paragraph;
import kr.dogfoot.hwplib.object.bodytext.paragraph.header.ParaHeader;
import kr.dogfoot.hwplib.object.bodytext.paragraph.lineseg.LineSegItem;
import kr.dogfoot.hwplib.object.docinfo.BinData;
import kr.dogfoot.hwplib.object.docinfo.BorderFill;
import kr.dogfoot.hwplib.object.docinfo.CharShape;
import kr.dogfoot.hwplib.object.docinfo.DocInfo;
import kr.dogfoot.hwplib.object.docinfo.FaceName;
import kr.dogfoot.hwplib.object.docinfo.ParaShape;
import kr.dogfoot.hwplib.object.docinfo.bindata.BinDataCompress;
import kr.dogfoot.hwplib.object.docinfo.bindata.BinDataState;
import kr.dogfoot.hwplib.object.docinfo.bindata.BinDataType;
import kr.dogfoot.hwplib.object.docinfo.borderfill.BorderThickness;
import kr.dogfoot.hwplib.object.docinfo.borderfill.BorderType;
import kr.dogfoot.hwplib.object.docinfo.borderfill.EachBorder;
import kr.dogfoot.hwplib.object.docinfo.borderfill.fillinfo.PatternFill;
import kr.dogfoot.hwplib.object.docinfo.borderfill.fillinfo.PatternType;
import kr.dogfoot.hwplib.object.docinfo.charshape.UnderLineSort;
import kr.dogfoot.hwplib.object.docinfo.parashape.Alignment;
import kr.dogfoot.hwplib.object.docinfo.parashape.LineSpaceSort;
import kr.dogfoot.hwplib.object.etc.Color4Byte;
import kr.dogfoot.hwplib.tool.blankfilemaker.BlankFileMaker;
import kr.dogfoot.hwplib.writer.HWPWriter;

import javax.imageio.ImageIO;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.function.Supplier;

/** Exports the document AST to an HWP 5.x binary file. */
public final class HwpExporter {

    private static final double HWPUNIT_PER_MM = 7200.0 / 25.4;
    private static final long NO_COLOR = 0xFFFFFFFFL;

    private final HWPFile hwpFile;
    private final DocInfo docInfo;
    private final Map<String, Integer> fontIds = new HashMap<>();
    private final Map<String, Integer> charShapeIds = new HashMap<>();
    private final Map<String, Integer> paraShapeIds = new HashMap<>();
    private final Map<String, Integer> borderFillIds = new HashMap<>();
    private long instanceId = 0x10000000L;
    /** Set by a page_break block and consumed by the next body paragraph. */
    private boolean pendingPageBreak = false;

    private HwpExporter(HWPFile hwpFile) {
        this.hwpFile = hwpFile;
        this.docInfo = hwpFile.getDocInfo();
    }

    public static void exportFile(String inputPath, String outputPath) throws Exception {
        DocAst.Document doc = DocAst.readDocument(inputPath);
        HWPFile hwpFile = BlankFileMaker.make();
        if (hwpFile == null) {
            throw new IllegalStateException("Cannot create blank HWP file");
        }
        HwpExporter exporter = new HwpExporter(hwpFile);
        PageSetup page = doc.pageSetup == null ? new PageSetup() : doc.pageSetup;

        // The first paragraph holds the section and column definitions, so it is kept untouched
        // and all body paragraphs are appended after it.
        Section section = hwpFile.getBodyText().getSectionList().get(0);
        Paragraph first = section.getParagraph(0);
        applyPageSetup(first, page);

        double contentWidthMm = Math.max(10.0, page.widthMm - page.marginLeftMm - page.marginRightMm);
        int before = section.getParagraphCount();
        exporter.writeBlocks(section, doc.blocks, contentWidthMm);
        if (exporter.pendingPageBreak) {
            exporter.writeTextParagraph(section, new BlockNode("paragraph"), contentWidthMm);
        }
        if (section.getParagraphCount() > before) {
            for (int i = 0; i < section.getParagraphCount() - 1; i++) {
                section.getParagraph(i).getHeader().setLastInList(false);
            }
            section.getParagraph(section.getParagraphCount() - 1).getHeader().setLastInList(true);
        }

        HWPWriter.toFile(hwpFile, outputPath);
    }

    // ---- page setup ----

    private static void applyPageSetup(Paragraph first, PageSetup page) {
        if (first.getControlList() == null) {
            return;
        }
        for (Control control : first.getControlList()) {
            if (!(control instanceof ControlSectionDefine)) {
                continue;
            }
            PageDef def = ((ControlSectionDefine) control).getPageDef();
            boolean landscape = "landscape".equalsIgnoreCase(page.orientation);
            // HWP keeps portrait dimensions and marks landscape with bit 0.
            double width = landscape ? Math.min(page.widthMm, page.heightMm) : page.widthMm;
            double height = landscape ? Math.max(page.widthMm, page.heightMm) : page.heightMm;
            def.setPaperWidth(units(width));
            def.setPaperHeight(units(height));
            if (landscape) {
                def.getProperty().setValue(def.getProperty().getValue() | 1);
            } else {
                def.getProperty().setValue(def.getProperty().getValue() & ~1);
            }
            def.setLeftMargin(units(page.marginLeftMm));
            def.setRightMargin(units(page.marginRightMm));
            def.setTopMargin(units(page.marginTopMm));
            def.setBottomMargin(units(page.marginBottomMm));
            def.setHeaderMargin(units(page.headerMm));
            def.setFooterMargin(units(page.footerMm));
        }
    }

    // ---- blocks ----

    private void writeBlocks(ParagraphListInterface list, List<BlockNode> blocks, double widthMm) throws Exception {
        if (blocks == null) {
            return;
        }
        int number = 0;
        for (BlockNode block : blocks) {
            if (block == null) {
                continue;
            }
            boolean ordered = "list_item".equals(block.type) && isOrdered(block.listType);
            number = ordered ? number + 1 : 0;

            if ("page_break".equals(block.type)) {
                pendingPageBreak |= list instanceof Section;
            } else if ("table".equals(block.type) && block.rows != null && !block.rows.isEmpty()) {
                writeTable(list, block, widthMm);
            } else if ("image".equals(block.type)) {
                writeImage(list, block, widthMm);
            } else if ("horizontal_rule".equals(block.type)) {
                BlockNode rule = new BlockNode("paragraph");
                rule.inlines.add(new InlineNode("────────────────────"));
                writeTextParagraph(list, rule, widthMm);
            } else {
                writeTextParagraph(list, block, widthMm, markerOf(block, number));
            }
        }
    }

    private static boolean isOrdered(String listType) {
        String type = listType == null ? "" : listType.toLowerCase(Locale.ROOT);
        return type.startsWith("order") || type.startsWith("number") || type.equals("ol");
    }

    /** The list or callout prefix of a block, or null when it has none. */
    private static String markerOf(BlockNode block, int number) {
        if ("list_item".equals(block.type)) {
            String type = block.listType == null ? "" : block.listType.toLowerCase(Locale.ROOT);
            return block.checked != null || type.startsWith("check") || type.startsWith("task")
                    ? (Boolean.TRUE.equals(block.checked) ? "☑ " : "☐ ")
                    : number > 0 ? number + ". " : "• ";
        }
        if ("callout".equals(block.type) && block.calloutIcon != null && !block.calloutIcon.isEmpty()) {
            return block.calloutIcon + " ";
        }
        return null;
    }

    /** True once for the first body paragraph that follows a page_break block. */
    private boolean takePageBreak(ParagraphListInterface list) {
        if (!(list instanceof Section)) {
            return false;
        }
        boolean pageBreak = pendingPageBreak;
        pendingPageBreak = false;
        return pageBreak;
    }

    private void writeTextParagraph(ParagraphListInterface list, BlockNode block, double widthMm) throws Exception {
        writeTextParagraph(list, block, widthMm, null);
    }

    private void writeTextParagraph(ParagraphListInterface list, BlockNode block, double widthMm, String marker)
            throws Exception {
        List<String> texts = new ArrayList<>();
        List<TextStyle> styles = new ArrayList<>();
        if (block.inlines != null) {
            for (InlineNode inline : block.inlines) {
                if (inline == null || (inline.style != null && "delete".equals(inline.style.changeType))) {
                    continue;
                }
                String text = inline.text == null || inline.text.isEmpty() ? inline.latex : inline.text;
                texts.add(sanitize(text));
                styles.add(inline.style == null ? new TextStyle() : inline.style);
            }
        }
        if (block.latex != null && String.join("", texts).isEmpty()) {
            texts.add(sanitize(block.latex));
            styles.add(new TextStyle());
        }
        if (marker != null) {
            TextStyle markerStyle = styles.isEmpty() ? new TextStyle() : styles.get(0);
            texts.add(0, sanitize(marker));
            styles.add(0, markerStyle);
        }

        Paragraph p = list.addNewParagraph();
        p.createCharShape();
        StringBuilder all = new StringBuilder();
        double maxSizePt = 0;
        int shapeCount = 0;
        int lastShape = -1;
        for (int i = 0; i < texts.size(); i++) {
            if (texts.get(i).isEmpty()) {
                continue;
            }
            int shape = charShapeId(styles.get(i));
            if (shape != lastShape) {
                p.getCharShape().addParaCharShape(all.length(), shape);
                lastShape = shape;
                shapeCount++;
            }
            all.append(texts.get(i));
            maxSizePt = Math.max(maxSizePt, styles.get(i).fontSizePt);
        }
        if (shapeCount == 0) {
            TextStyle style = styles.isEmpty() ? new TextStyle() : styles.get(0);
            p.getCharShape().addParaCharShape(0, charShapeId(style));
            shapeCount = 1;
            maxSizePt = style.fontSizePt;
        }
        if (all.length() > 0) {
            p.createText();
            p.getText().addString(all.toString());
        }

        ParagraphStyle style = block.style == null ? new ParagraphStyle() : block.style;
        int level = "list_item".equals(block.type) && block.listLevel != null ? Math.max(0, block.listLevel) : 0;
        // The paragraph terminator counts as one character. Each list level indents by 20pt.
        setHeader(p, paraShapeId(style, style.align, level * 2000, takePageBreak(list)), all.length() + 1,
                shapeCount);
        addLineSeg(p, (int) Math.round((maxSizePt > 0 ? maxSizePt : 10.5) * 100), widthMm);
    }

    private static String sanitize(String text) {
        if (text == null) {
            return "";
        }
        StringBuilder sb = new StringBuilder(text.length());
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (c == '\t') {
                sb.append("    "); // a raw tab is an 8-unit inline control in HWP
            } else if (c == '\n' || c >= 32) {
                sb.append(c);
            }
        }
        return sb.toString();
    }

    private void setHeader(Paragraph p, int paraShapeId, long characterCount, int charShapeCount) {
        ParaHeader header = p.getHeader();
        header.setLastInList(false);
        header.setCharacterCount(characterCount);
        header.setParaShapeId(paraShapeId);
        header.setStyleId((short) 0);
        header.setCharShapeCount(charShapeCount);
        header.setRangeTagCount(0);
        header.setLineAlignCount(1);
    }

    private static void addLineSeg(Paragraph p, int height, double widthMm) {
        p.createLineSeg();
        LineSegItem item = p.getLineSeg().addNewLineSegItem();
        item.setTextStartPosition(0);
        item.setLineVerticalPosition(0);
        item.setLineHeight(height);
        item.setTextPartHeight(height);
        item.setDistanceBaseLineToLineVerticalPosition((int) Math.round(height * 0.85));
        item.setLineSpace((int) Math.round(height * 0.6));
        item.setStartPositionFromColumn(0);
        item.setSegmentWidth(units(widthMm));
        item.getTag().setFirstSegmentAtLine(true);
        item.getTag().setLastSegmentAtLine(true);
    }

    /** A paragraph whose only content is one extended control character (table or picture). */
    private Paragraph newObjectParagraph(ParagraphListInterface list, String align, int height, double widthMm) {
        Paragraph p = list.addNewParagraph();
        p.createText();
        p.createCharShape();
        p.getCharShape().addParaCharShape(0, charShapeId(new TextStyle()));
        ParagraphStyle style = new ParagraphStyle();
        setHeader(p, paraShapeId(style, align, 0, takePageBreak(list)), 9, 1);
        p.getHeader().getControlMask().setHasGsoTable(true);
        addLineSeg(p, height, widthMm);
        return p;
    }

    private void setObjectHeader(CtrlHeaderGso header, int width, int height, ObjectNumberSort sort) {
        header.getProperty().setLikeWord(true);
        header.getProperty().setWidthCriterion(WidthCriterion.Absolute);
        header.getProperty().setHeightCriterion(HeightCriterion.Absolute);
        header.getProperty().setObjectNumberSort(sort);
        header.setxOffset(0);
        header.setyOffset(0);
        header.setWidth(width);
        header.setHeight(height);
        header.setzOrder(0);
        header.setInstanceId(instanceId++);
    }

    // ---- tables ----

    private static final class Placed {
        TableCellNode node;
        int row;
        int col;
        int colSpan;
        int rowSpan;
    }

    private void writeTable(ParagraphListInterface list, BlockNode block, double widthMm) throws Exception {
        int rowCount = block.rows.size();
        List<List<Placed>> rows = new ArrayList<>();
        Map<Long, Boolean> covered = new HashMap<>();
        int columnCount = block.colWidthsMm == null ? 0 : block.colWidthsMm.size();

        for (int r = 0; r < rowCount; r++) {
            List<Placed> placed = new ArrayList<>();
            rows.add(placed);
            TableRowNode rowNode = block.rows.get(r);
            if (rowNode == null || rowNode.cells == null) {
                continue;
            }
            int col = 0;
            for (TableCellNode node : rowNode.cells) {
                while (covered.containsKey(key(r, col))) {
                    col++;
                }
                Placed cell = new Placed();
                cell.node = node;
                cell.row = r;
                cell.col = col;
                cell.rowSpan = Math.min(Math.max(1, node.rowSpan), rowCount - r);
                cell.colSpan = 1;
                while (cell.colSpan < node.colSpan && !covered.containsKey(key(r, col + cell.colSpan))) {
                    cell.colSpan++;
                }
                for (int y = r; y < r + cell.rowSpan; y++) {
                    for (int x = col; x < col + cell.colSpan; x++) {
                        covered.put(key(y, x), true);
                    }
                }
                placed.add(cell);
                col += cell.colSpan;
                columnCount = Math.max(columnCount, col);
            }
        }
        columnCount = Math.max(1, columnCount);

        // Fill holes left by ragged rows so that the grid is complete.
        for (int r = 0; r < rowCount; r++) {
            for (int c = 0; c < columnCount; c++) {
                if (!covered.containsKey(key(r, c))) {
                    Placed cell = new Placed();
                    cell.node = new TableCellNode();
                    cell.row = r;
                    cell.col = c;
                    cell.colSpan = 1;
                    cell.rowSpan = 1;
                    int at = 0;
                    while (at < rows.get(r).size() && rows.get(r).get(at).col < c) {
                        at++;
                    }
                    rows.get(r).add(at, cell);
                }
            }
        }

        double[] colWidths = columnWidths(block, rows, columnCount, widthMm);
        double[] rowHeights = new double[rowCount];
        double tableWidth = 0;
        double tableHeight = 0;
        for (double w : colWidths) {
            tableWidth += w;
        }
        for (int r = 0; r < rowCount; r++) {
            TableRowNode rowNode = block.rows.get(r);
            rowHeights[r] = rowNode != null && rowNode.heightMm != null && rowNode.heightMm > 0
                    ? rowNode.heightMm : 8.0;
            tableHeight += rowHeights[r];
        }

        Paragraph p = newObjectParagraph(list, block.align == null ? "left" : block.align,
                units(tableHeight), widthMm);
        p.getText().addExtendCharForTable();
        ControlTable control = (ControlTable) p.addNewControl(ControlType.Table);
        setObjectHeader((CtrlHeaderGso) control.getHeader(), units(tableWidth), units(tableHeight),
                ObjectNumberSort.Table);

        Table table = control.getTable();
        table.setRowCount(rowCount);
        table.setColumnCount(columnCount);
        table.setCellSpacing(0);
        table.setBorderFillId(1);

        for (List<Placed> placedRow : rows) {
            Row row = control.addNewRow();
            for (Placed placed : placedRow) {
                writeCell(row.addNewCell(), placed, colWidths, rowHeights);
            }
            table.addCellCountOfRow(row.getCellList().size());
        }
    }

    private static long key(int row, int col) {
        return ((long) row << 32) | col;
    }

    private static double[] columnWidths(BlockNode block, List<List<Placed>> rows, int count, double available) {
        double[] widths = new double[count];
        if (block.colWidthsMm != null) {
            for (int i = 0; i < block.colWidthsMm.size() && i < count; i++) {
                Double w = block.colWidthsMm.get(i);
                widths[i] = w == null ? 0 : Math.max(0, w);
            }
        }
        for (List<Placed> row : rows) {
            for (Placed cell : row) {
                if (cell.colSpan == 1 && widths[cell.col] <= 0 && cell.node.widthMm != null) {
                    widths[cell.col] = Math.max(0, cell.node.widthMm);
                }
            }
        }
        double used = 0;
        int unknown = 0;
        for (double w : widths) {
            used += w;
            unknown += w <= 0 ? 1 : 0;
        }
        if (unknown > 0) {
            double share = Math.max(5.0, (available - used) / unknown);
            for (int i = 0; i < count; i++) {
                if (widths[i] <= 0) {
                    widths[i] = share;
                }
            }
        }
        return widths;
    }

    private void writeCell(Cell cell, Placed placed, double[] colWidths, double[] rowHeights) throws Exception {
        TableCellNode node = placed.node;
        double width = 0;
        for (int c = placed.col; c < placed.col + placed.colSpan; c++) {
            width += colWidths[c];
        }
        double height = 0;
        for (int r = placed.row; r < placed.row + placed.rowSpan; r++) {
            height += rowHeights[r];
        }
        int padding = (int) Math.round(Math.max(0, node.paddingPt) * 100);
        double innerWidthMm = Math.max(2.0, width - 2 * padding / HWPUNIT_PER_MM);

        writeBlocks(cell.getParagraphList(), node.blocks, innerWidthMm);
        if (cell.getParagraphList().getParagraphCount() == 0) {
            writeTextParagraph(cell.getParagraphList(), new BlockNode("paragraph"), innerWidthMm);
        }
        int paragraphs = cell.getParagraphList().getParagraphCount();
        cell.getParagraphList().getParagraph(paragraphs - 1).getHeader().setLastInList(true);

        ListHeaderForCell header = cell.getListHeader();
        header.setParaCount(paragraphs);
        // Bits 5-6 of the list property: 0 = top, 1 = middle, 2 = bottom.
        int vertical = "top".equals(node.verticalAlign) ? 0 : "bottom".equals(node.verticalAlign) ? 2 : 1;
        header.getProperty().setValue(vertical << 5);
        header.setColIndex(placed.col);
        header.setRowIndex(placed.row);
        header.setColSpan(placed.colSpan);
        header.setRowSpan(placed.rowSpan);
        header.setWidth(units(width));
        header.setHeight(units(height));
        header.setLeftMargin(padding);
        header.setRightMargin(padding);
        header.setTopMargin(padding);
        header.setBottomMargin(padding);
        header.setTextWidth(units(innerWidthMm));
        header.setBorderFillId(borderFillId(node));
    }

    // ---- images ----

    private void writeImage(ParagraphListInterface list, BlockNode block, double widthMm) throws Exception {
        String ext = null;
        byte[] data = null;
        if (block.src != null && block.src.startsWith("data:")) {
            int comma = block.src.indexOf(',');
            if (comma > 0) {
                String meta = block.src.substring(5, comma).toLowerCase(Locale.ROOT);
                if (meta.endsWith(";base64")) {
                    if (meta.startsWith("image/png")) {
                        ext = "png";
                    } else if (meta.startsWith("image/jpeg") || meta.startsWith("image/jpg")) {
                        ext = "jpg";
                    } else if (meta.startsWith("image/gif")) {
                        ext = "gif";
                    }
                    if (ext != null) {
                        data = Base64.getMimeDecoder().decode(block.src.substring(comma + 1));
                    }
                }
            }
        }
        if (data == null || data.length == 0) {
            // Unsupported or external source: keep a text placeholder instead of dropping the block.
            BlockNode fallback = new BlockNode("paragraph");
            String label = block.alt != null && !block.alt.isEmpty() ? block.alt : block.caption;
            fallback.inlines.add(new InlineNode(label == null || label.isEmpty() ? "[image]" : "[" + label + "]"));
            writeTextParagraph(list, fallback, widthMm);
            return;
        }

        BufferedImage image = ImageIO.read(new ByteArrayInputStream(data));
        int pixelWidth = image == null ? 400 : image.getWidth();
        int pixelHeight = image == null ? 300 : image.getHeight();
        double ratio = (double) pixelHeight / pixelWidth;
        double w = block.widthMm != null && block.widthMm > 0 ? block.widthMm
                : block.heightMm != null && block.heightMm > 0 ? block.heightMm / ratio
                : pixelWidth * 25.4 / 96.0;
        double h = block.heightMm != null && block.heightMm > 0 ? block.heightMm : w * ratio;
        if (w > widthMm) {
            h *= widthMm / w;
            w = widthMm;
        }

        int binDataId = hwpFile.getBinData().getEmbeddedBinaryDataList().size() + 1;
        BinData binData = docInfo.addNewBinData();
        binData.getProperty().setType(BinDataType.Embedding);
        binData.getProperty().setCompress(BinDataCompress.NoCompress);
        binData.getProperty().setState(BinDataState.NotAccess);
        binData.setBinDataID(binDataId);
        binData.setExtensionForEmbedding(ext);
        int binItemId = docInfo.getBinDataList().size();

        EmbeddedBinaryData embedded = hwpFile.getBinData().addNewEmbeddedBinaryData();
        embedded.setName(String.format("BIN%04X.%s", binDataId, ext));
        embedded.setData(data);
        embedded.setCompressMethod(BinDataCompress.NoCompress);

        int width = units(w);
        int height = units(h);
        Paragraph p = newObjectParagraph(list, block.align == null ? "left" : block.align, height, widthMm);
        p.getText().addExtendCharForGSO();
        ControlPicture picture = (ControlPicture) p.addNewGsoControl(GsoControlType.Picture);
        setObjectHeader((CtrlHeaderGso) picture.getHeader(), width, height, ObjectNumberSort.Figure);

        ShapeComponent component = picture.getShapeComponent();
        component.setOffsetX(0);
        component.setOffsetY(0);
        component.setGroupingCount(0);
        component.setLocalFileVersion(1);
        component.setWidthAtCreate(width);
        component.setHeightAtCreate(height);
        component.setWidthAtCurrent(width);
        component.setHeightAtCurrent(height);
        component.setRotateAngle(0);
        component.setRotateXCenter(width / 2);
        component.setRotateYCenter(height / 2);
        component.setMatrixsNormal();

        ShapeComponentPicture shape = picture.getShapeComponentPicture();
        shape.getLeftTop().setX(0); shape.getLeftTop().setY(0);
        shape.getRightTop().setX(width); shape.getRightTop().setY(0);
        shape.getLeftBottom().setX(0); shape.getLeftBottom().setY(height);
        shape.getRightBottom().setX(width); shape.getRightBottom().setY(height);
        // Crop rectangle and source size are in image units (75 per pixel).
        shape.setLeftAfterCutting(0);
        shape.setTopAfterCutting(0);
        shape.setRightAfterCutting(pixelWidth * 75);
        shape.setBottomAfterCutting(pixelHeight * 75);
        shape.setImageWidth(pixelWidth * 75);
        shape.setImageHeight(pixelHeight * 75);
        shape.getPictureInfo().setBinItemID(binItemId);

        if (block.caption != null && !block.caption.isEmpty()) {
            BlockNode caption = new BlockNode("paragraph");
            caption.style.align = block.align == null ? "left" : block.align;
            caption.inlines.add(new InlineNode(block.caption));
            writeTextParagraph(list, caption, widthMm);
        }
    }

    // ---- shapes ----

    private int fontId(String family) {
        String name = family == null || family.trim().isEmpty() ? "Noto Sans KR" : family.trim();
        Integer cached = fontIds.get(name);
        if (cached != null) {
            return cached;
        }
        List<FaceName> hangul = docInfo.getHangulFaceNameList();
        for (int i = 0; i < hangul.size(); i++) {
            if (name.equals(hangul.get(i).getName())) {
                fontIds.put(name, i);
                return i;
            }
        }
        int id = hangul.size();
        addFace(docInfo.getHangulFaceNameList(), docInfo::addNewHangulFaceName, id, name);
        addFace(docInfo.getEnglishFaceNameList(), docInfo::addNewEnglishFaceName, id, name);
        addFace(docInfo.getHanjaFaceNameList(), docInfo::addNewHanjaFaceName, id, name);
        addFace(docInfo.getJapaneseFaceNameList(), docInfo::addNewJapaneseFaceName, id, name);
        addFace(docInfo.getEtcFaceNameList(), docInfo::addNewEtcFaceName, id, name);
        addFace(docInfo.getSymbolFaceNameList(), docInfo::addNewSymbolFaceName, id, name);
        addFace(docInfo.getUserFaceNameList(), docInfo::addNewUserFaceName, id, name);
        fontIds.put(name, id);
        return id;
    }

    /** Pads a shorter list so that the new face lands on the same index in every language list. */
    private static void addFace(List<FaceName> faces, Supplier<FaceName> adder, int id, String name) {
        while (faces.size() <= id) {
            adder.get().setName(name);
        }
    }

    private int charShapeId(TextStyle style) {
        String signature = style.fontFamily + '|' + style.fontSizePt + '|' + style.bold + '|' + style.italic + '|'
                + style.underline + '|' + style.strikethrough + '|' + style.superscript + '|' + style.subscript
                + '|' + style.color + '|' + style.highlight + '|' + style.letterSpacingPct + '|'
                + style.charScalePct;
        Integer cached = charShapeIds.get(signature);
        if (cached != null) {
            return cached;
        }
        int font = fontId(style.fontFamily);
        CharShape shape = docInfo.addNewCharShape();
        shape.getFaceNameIds().setForAll(font);
        shape.getRatios().setForAll((short) clamp(Math.round(style.charScalePct), 50, 200));
        shape.getCharSpaces().setForAll((byte) clamp(Math.round(style.letterSpacingPct), -50, 50));
        shape.getRelativeSizes().setForAll((short) 100);
        shape.getCharOffsets().setForAll((byte) 0);
        shape.setBaseSize((int) Math.round((style.fontSizePt > 0 ? style.fontSizePt : 10.5) * 100.0));
        shape.getProperty().setBold(style.bold);
        shape.getProperty().setItalic(style.italic);
        shape.getProperty().setUnderLineSort(style.underline ? UnderLineSort.Bottom : UnderLineSort.None);
        shape.getProperty().setStrikeLine(style.strikethrough);
        shape.getProperty().setSuperScript(style.superscript);
        shape.getProperty().setSubScript(style.subscript);
        setColor(shape.getCharColor(), style.color);
        if (hasColor(style.highlight)) {
            setColor(shape.getShadeColor(), style.highlight);
        } else {
            shape.getShadeColor().setValue(NO_COLOR);
        }
        shape.setBorderFillId(1);
        int id = docInfo.getCharShapeList().size() - 1;
        charShapeIds.put(signature, id);
        return id;
    }

    private int paraShapeId(ParagraphStyle style, String align, int extraLeft, boolean pageBreak) {
        int lineSpace = (int) Math.round(style.lineHeight > 0 ? style.lineHeight : 160.0);
        int before = (int) Math.round(style.spaceBeforePt * 100);
        int after = (int) Math.round(style.spaceAfterPt * 100);
        int left = (int) Math.round(style.indentLeftPt * 100) + extraLeft;
        int indent = (int) Math.round(style.indentFirstLinePt * 100);
        String signature = align + '|' + lineSpace + '|' + before + '|' + after + '|' + left + '|' + indent + '|'
                + pageBreak;
        Integer cached = paraShapeIds.get(signature);
        if (cached != null) {
            return cached;
        }
        ParaShape shape = docInfo.addNewParaShape();
        shape.getProperty1().setAlignment(alignmentOf(align));
        shape.getProperty1().setLineSpaceSort(LineSpaceSort.RatioForLetter);
        shape.getProperty1().setSplitPageBeforePara(pageBreak);
        shape.setLineSpace(lineSpace);
        shape.setLineSpace2(lineSpace);
        shape.setTopParaSpace(before);
        shape.setBottomParaSpace(after);
        shape.setLeftMargin(left);
        shape.setIndent(indent);
        shape.setBorderFillId(1);
        int id = docInfo.getParaShapeList().size() - 1;
        paraShapeIds.put(signature, id);
        return id;
    }

    private static Alignment alignmentOf(String align) {
        switch (align == null ? "left" : align) {
            case "center":
                return Alignment.Center;
            case "right":
                return Alignment.Right;
            case "justify":
                return Alignment.Justify;
            case "distribute":
                return Alignment.Distribute;
            default:
                return Alignment.Left;
        }
    }

    /** Returns a 1-based border fill id. A missing border spec gets the default thin solid line. */
    private int borderFillId(TableCellNode node) {
        BorderSpec left = node.borderLeft == null ? new BorderSpec() : node.borderLeft;
        BorderSpec right = node.borderRight == null ? new BorderSpec() : node.borderRight;
        BorderSpec top = node.borderTop == null ? new BorderSpec() : node.borderTop;
        BorderSpec bottom = node.borderBottom == null ? new BorderSpec() : node.borderBottom;
        StringBuilder signature = new StringBuilder(String.valueOf(node.backgroundColor));
        for (BorderSpec b : new BorderSpec[] {left, right, top, bottom}) {
            signature.append('|').append(b.style).append(',').append(b.widthPt).append(',').append(b.color);
        }
        Integer cached = borderFillIds.get(signature.toString());
        if (cached != null) {
            return cached;
        }
        BorderFill fill = docInfo.addNewBorderFill();
        setBorder(fill.getLeftBorder(), left);
        setBorder(fill.getRightBorder(), right);
        setBorder(fill.getTopBorder(), top);
        setBorder(fill.getBottomBorder(), bottom);
        fill.getDiagonalBorder().setType(BorderType.None);
        fill.getDiagonalBorder().setThickness(BorderThickness.MM0_12);
        if (hasColor(node.backgroundColor)) {
            fill.getFillInfo().getType().setPatternFill(true);
            fill.getFillInfo().createPatternFill();
            PatternFill pattern = fill.getFillInfo().getPatternFill();
            pattern.setPatternType(PatternType.None);
            setColor(pattern.getBackColor(), node.backgroundColor);
            pattern.getPatternColor().setValue(NO_COLOR);
        }
        int id = docInfo.getBorderFillList().size();
        borderFillIds.put(signature.toString(), id);
        return id;
    }

    private static void setBorder(EachBorder border, BorderSpec spec) {
        String style = spec.style == null ? "solid" : spec.style;
        if (style.equals("none") || spec.widthPt <= 0) {
            border.setType(BorderType.None);
        } else if (style.equals("dashed") || style.equals("dotted")) {
            border.setType(BorderType.Dash);
        } else if (style.equals("double")) {
            border.setType(BorderType.Double);
        } else {
            border.setType(BorderType.Solid);
        }
        border.setThickness(thicknessOf(spec.widthPt * 25.4 / 72.0));
        setColor(border.getColor(), spec.color);
    }

    private static BorderThickness thicknessOf(double mm) {
        BorderThickness[] values = {BorderThickness.MM0_12, BorderThickness.MM0_2, BorderThickness.MM0_4,
                BorderThickness.MM0_5, BorderThickness.MM0_7, BorderThickness.MM1_0, BorderThickness.MM1_5};
        double[] sizes = {0.12, 0.2, 0.4, 0.5, 0.7, 1.0, 1.5};
        int best = 0;
        for (int i = 1; i < sizes.length; i++) {
            if (Math.abs(sizes[i] - mm) < Math.abs(sizes[best] - mm)) {
                best = i;
            }
        }
        return values[best];
    }

    // ---- helpers ----

    private static boolean hasColor(String hex) {
        return hex != null && hex.trim().startsWith("#");
    }

    private static void setColor(Color4Byte color, String hex) {
        int[] rgb = DocAst.hexToRgb(hex);
        color.setR((short) rgb[0]);
        color.setG((short) rgb[1]);
        color.setB((short) rgb[2]);
    }

    private static long clamp(long value, long min, long max) {
        return Math.max(min, Math.min(max, value));
    }

    private static int units(double mm) {
        return (int) Math.round(mm * HWPUNIT_PER_MM);
    }
}
