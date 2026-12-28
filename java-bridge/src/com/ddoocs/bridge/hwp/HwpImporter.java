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
import kr.dogfoot.hwplib.object.bodytext.control.ControlFooter;
import kr.dogfoot.hwplib.object.bodytext.control.ControlHeader;
import kr.dogfoot.hwplib.object.bodytext.control.ControlSectionDefine;
import kr.dogfoot.hwplib.object.bodytext.control.ControlTable;
import kr.dogfoot.hwplib.object.bodytext.control.ctrlheader.CtrlHeaderGso;
import kr.dogfoot.hwplib.object.bodytext.control.gso.ControlPicture;
import kr.dogfoot.hwplib.object.bodytext.control.sectiondefine.PageDef;
import kr.dogfoot.hwplib.object.bodytext.control.table.Cell;
import kr.dogfoot.hwplib.object.bodytext.control.table.ListHeaderForCell;
import kr.dogfoot.hwplib.object.bodytext.control.table.Row;
import kr.dogfoot.hwplib.object.bodytext.paragraph.Paragraph;
import kr.dogfoot.hwplib.object.bodytext.paragraph.charshape.CharPositionShapeIdPair;
import kr.dogfoot.hwplib.object.bodytext.paragraph.text.HWPChar;
import kr.dogfoot.hwplib.object.bodytext.paragraph.text.HWPCharNormal;
import kr.dogfoot.hwplib.object.docinfo.BinData;
import kr.dogfoot.hwplib.object.docinfo.BorderFill;
import kr.dogfoot.hwplib.object.docinfo.CharShape;
import kr.dogfoot.hwplib.object.docinfo.DocInfo;
import kr.dogfoot.hwplib.object.docinfo.FaceName;
import kr.dogfoot.hwplib.object.docinfo.ParaShape;
import kr.dogfoot.hwplib.object.docinfo.borderfill.EachBorder;
import kr.dogfoot.hwplib.object.docinfo.borderfill.fillinfo.PatternFill;
import kr.dogfoot.hwplib.object.docinfo.charshape.UnderLineSort;
import kr.dogfoot.hwplib.object.etc.Color4Byte;
import kr.dogfoot.hwplib.reader.HWPReader;

import java.io.ByteArrayOutputStream;
import java.util.ArrayList;
import java.util.Base64;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.zip.DataFormatException;
import java.util.zip.Inflater;

/** Imports HWP 5.x binary files into the document AST. */
public final class HwpImporter {

    private static final double HWPUNIT_PER_MM = 7200.0 / 25.4;

    private final DocInfo docInfo;
    /** 1-based binItemId to data URI. */
    private final Map<Integer, String> images = new HashMap<>();

    private HwpImporter(HWPFile hwpFile) {
        this.docInfo = hwpFile.getDocInfo();
        readImages(hwpFile);
    }

    public static void importFile(String inputPath, String outputPath) throws Exception {
        HWPFile hwpFile = HWPReader.fromFile(inputPath);
        if (hwpFile == null) {
            throw new IllegalArgumentException("Cannot read HWP file: " + inputPath);
        }
        DocAst.Document doc = new DocAst.Document();
        doc.metadata.sourceFormat = "hwp";

        HwpImporter importer = new HwpImporter(hwpFile);
        boolean first = true;
        for (Section section : hwpFile.getBodyText().getSectionList()) {
            if (first) {
                readPageSetup(section, doc.pageSetup);
                first = false;
            }
            importer.parseParagraphList(section, doc.blocks);
        }
        DocAst.writeDocument(doc, outputPath);
    }

    // ---- embedded images ----

    private void readImages(HWPFile hwpFile) {
        Map<String, byte[]> streams = new HashMap<>();
        for (EmbeddedBinaryData data : hwpFile.getBinData().getEmbeddedBinaryDataList()) {
            streams.put(baseName(data.getName()), data.getData());
        }
        int binItemId = 0;
        for (BinData item : docInfo.getBinDataList()) {
            binItemId++;
            byte[] raw = streams.get(String.format("BIN%04X", item.getBinDataID()));
            String ext = item.getExtensionForEmbedding();
            if (raw == null || raw.length == 0 || ext == null) {
                continue; // linked file or missing stream
            }
            images.put(binItemId, "data:image/" + mimeSubtype(ext) + ";base64,"
                    + Base64.getEncoder().encodeToString(decompress(raw)));
        }
    }

    private static String baseName(String name) {
        int dot = name.lastIndexOf('.');
        return (dot < 0 ? name : name.substring(0, dot)).toUpperCase(Locale.ROOT);
    }

    private static String mimeSubtype(String ext) {
        String e = ext.trim().toLowerCase(Locale.ROOT);
        switch (e) {
            case "jpg":
                return "jpeg";
            case "tif":
                return "tiff";
            case "svg":
                return "svg+xml";
            default:
                return e;
        }
    }

    private static byte[] decompress(byte[] raw) {
        if (isImage(raw)) {
            return raw;
        }
        byte[] result = inflate(raw, true);
        if (result == null) {
            result = inflate(raw, false);
        }
        return result == null ? raw : result;
    }

    /** Recognizes data that is already a plain image, so it is never inflated by accident. */
    private static boolean isImage(byte[] d) {
        if (d.length < 4) {
            return false;
        }
        int magic = (d[0] & 0xFF) << 24 | (d[1] & 0xFF) << 16 | (d[2] & 0xFF) << 8 | (d[3] & 0xFF);
        return magic == 0x89504E47 // PNG
                || (magic >>> 8) == 0xFFD8FF // JPEG
                || magic == 0x47494638 // GIF
                || (magic >>> 16) == 0x424D // BMP
                || magic == 0x49492A00 || magic == 0x4D4D002A // TIFF
                || magic == 0xD7CDC69A // WMF
                || magic == 0x01000000; // EMF
    }

    /** Returns null unless {@code raw} is a complete deflate stream. */
    private static byte[] inflate(byte[] raw, boolean nowrap) {
        Inflater inflater = new Inflater(nowrap);
        try {
            inflater.setInput(raw);
            ByteArrayOutputStream out = new ByteArrayOutputStream(raw.length * 2);
            byte[] buffer = new byte[8192];
            while (!inflater.finished()) {
                int n = inflater.inflate(buffer);
                if (n == 0 && !inflater.finished()) {
                    return null;
                }
                out.write(buffer, 0, n);
            }
            return out.size() == 0 ? null : out.toByteArray();
        } catch (DataFormatException e) {
            return null;
        } finally {
            inflater.end();
        }
    }

    // ---- page setup ----

    private static void readPageSetup(Section section, PageSetup page) {
        boolean pageRead = false;
        for (int i = 0; i < section.getParagraphCount(); i++) {
            for (Control control : controlsOf(section.getParagraph(i))) {
                if (control instanceof ControlSectionDefine && !pageRead) {
                    readPageDef(((ControlSectionDefine) control).getPageDef(), page);
                    pageRead = true;
                } else if (control instanceof ControlHeader && page.headerText.isEmpty()) {
                    page.headerText = plainText(((ControlHeader) control).getParagraphList());
                } else if (control instanceof ControlFooter && page.footerText.isEmpty()) {
                    page.footerText = plainText(((ControlFooter) control).getParagraphList());
                }
            }
        }
    }

    private static void readPageDef(PageDef def, PageSetup page) {
        if (def == null) {
            return;
        }
        double width = toMm(def.getPaperWidth());
        double height = toMm(def.getPaperHeight());
        // Bit 0 is the landscape flag; HWP keeps the portrait dimensions when it is set.
        boolean landscapeFlag = (def.getProperty().getValue() & 1) != 0;
        if (width > 0 && height > 0) {
            boolean swap = landscapeFlag && width < height;
            page.widthMm = swap ? height : width;
            page.heightMm = swap ? width : height;
        }
        page.orientation = landscapeFlag || page.widthMm > page.heightMm ? "landscape" : "portrait";
        page.paperSize = paperName(Math.min(page.widthMm, page.heightMm), Math.max(page.widthMm, page.heightMm));
        page.marginTopMm = toMm(def.getTopMargin());
        page.marginBottomMm = toMm(def.getBottomMargin());
        page.marginLeftMm = toMm(def.getLeftMargin());
        page.marginRightMm = toMm(def.getRightMargin());
        page.headerMm = toMm(def.getHeaderMargin());
        page.footerMm = toMm(def.getFooterMargin());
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

    /** Non-empty paragraph texts joined by newlines, including text inside tables. */
    private static String plainText(ParagraphListInterface list) {
        List<String> lines = new ArrayList<>();
        collectText(list, lines);
        return String.join("\n", lines);
    }

    private static void collectText(ParagraphListInterface list, List<String> lines) {
        if (list == null) {
            return;
        }
        for (int i = 0; i < list.getParagraphCount(); i++) {
            Paragraph p = list.getParagraph(i);
            StringBuilder sb = new StringBuilder();
            for (HWPChar ch : charsOf(p)) {
                if (ch instanceof HWPCharNormal) {
                    sb.append((char) ch.getCode());
                }
            }
            String text = sb.toString().trim();
            if (!text.isEmpty()) {
                lines.add(text);
            }
            for (Control control : controlsOf(p)) {
                if (control instanceof ControlTable) {
                    for (Row row : ((ControlTable) control).getRowList()) {
                        for (Cell cell : row.getCellList()) {
                            collectText(cell.getParagraphList(), lines);
                        }
                    }
                }
            }
        }
    }

    // ---- paragraphs ----

    private void parseParagraphList(ParagraphListInterface list, List<BlockNode> out) {
        if (list == null) {
            return;
        }
        for (int i = 0; i < list.getParagraphCount(); i++) {
            parseParagraph(list.getParagraph(i), out);
        }
    }

    private void parseParagraph(Paragraph p, List<BlockNode> out) {
        BlockNode block = new BlockNode("paragraph");
        readParagraphStyle(at(docInfo.getParaShapeList(), p.getHeader().getParaShapeId()), block.style);
        boolean blank = readRuns(p, block.inlines);

        List<BlockNode> objects = new ArrayList<>();
        for (Control control : controlsOf(p)) {
            if (control instanceof ControlTable) {
                objects.add(readTable((ControlTable) control));
            } else if (control instanceof ControlPicture) {
                BlockNode image = readPicture((ControlPicture) control);
                if (image != null) {
                    image.align = block.style.align;
                    objects.add(image);
                }
            }
        }
        if (!blank || objects.isEmpty()) {
            out.add(block);
        }
        out.addAll(objects);
    }

    /** Splits the text into style runs, always adding at least one; returns true if the text is blank. */
    private boolean readRuns(Paragraph p, List<InlineNode> out) {
        List<CharPositionShapeIdPair> shapes = p.getCharShape() == null
                ? Collections.<CharPositionShapeIdPair>emptyList()
                : p.getCharShape().getPositonShapeIdPairList();
        StringBuilder run = new StringBuilder();
        boolean blank = true;
        int shape = 0;
        long pos = 0;
        for (HWPChar ch : charsOf(p)) {
            int next = shape;
            while (next + 1 < shapes.size() && shapes.get(next + 1).getPosition() <= pos) {
                next++;
            }
            if (next != shape) {
                if (run.length() > 0) {
                    out.add(newRun(run.toString(), shapes, shape));
                    run.setLength(0);
                }
                shape = next;
            }
            if (ch instanceof HWPCharNormal) {
                char c = (char) ch.getCode();
                run.append(c);
                blank &= Character.isWhitespace(c);
            }
            pos += ch.getCharSize();
        }
        if (run.length() > 0 || out.isEmpty()) {
            out.add(newRun(run.toString(), shapes, shape));
        }
        return blank;
    }

    private InlineNode newRun(String text, List<CharPositionShapeIdPair> shapes, int index) {
        InlineNode inline = new InlineNode(text);
        if (index < shapes.size()) {
            readTextStyle(at(docInfo.getCharShapeList(), shapes.get(index).getShapeId()), inline.style);
        }
        return inline;
    }

    private static void readParagraphStyle(ParaShape shape, ParagraphStyle style) {
        if (shape == null) {
            return;
        }
        style.align = alignOf(shape);
        // Bits 0-1 of property1: 0 = percentage; other kinds store a length, not a ratio.
        if ((shape.getProperty1().getValue() & 3) == 0 && shape.getLineSpace() > 0) {
            style.lineHeight = shape.getLineSpace();
        }
        style.spaceBeforePt = shape.getTopParaSpace() / 100.0;
        style.spaceAfterPt = shape.getBottomParaSpace() / 100.0;
        style.indentLeftPt = shape.getLeftMargin() / 100.0;
        style.indentFirstLinePt = shape.getIndent() / 100.0;
    }

    private static String alignOf(ParaShape shape) {
        switch (String.valueOf(shape.getProperty1().getAlignment())) {
            case "Left":
                return "left";
            case "Right":
                return "right";
            case "Center":
                return "center";
            default: // Justify, Distribute, Divide
                return "justify";
        }
    }

    private void readTextStyle(CharShape shape, TextStyle style) {
        if (shape == null) {
            return;
        }
        FaceName face = at(docInfo.getHangulFaceNameList(), shape.getFaceNameIds().getHangul());
        if (face != null && face.getName() != null && !face.getName().isEmpty()) {
            style.fontFamily = face.getName();
        }
        if (shape.getBaseSize() > 0) {
            style.fontSizePt = shape.getBaseSize() / 100.0;
        }
        style.bold = shape.getProperty().isBold();
        style.italic = shape.getProperty().isItalic();
        style.underline = shape.getProperty().getUnderLineSort() != UnderLineSort.None;
        // hwplib 1.1.11 has no StrikeLineSort enum; bits 18-20 hold the strikethrough kind (0 = none).
        style.strikethrough = ((shape.getProperty().getValue() >> 18) & 7) != 0;
        style.superscript = shape.getProperty().isSuperScript();
        style.subscript = shape.getProperty().isSubScript();
        String color = toHex(shape.getCharColor());
        if (color != null) {
            style.color = color;
        }
        style.highlight = toHex(shape.getShadeColor());
        style.letterSpacingPct = shape.getCharSpaces().getHangul();
        style.charScalePct = shape.getRatios().getHangul();
    }

    // ---- tables and pictures ----

    private BlockNode readTable(ControlTable table) {
        BlockNode block = new BlockNode("table");
        block.rows = new ArrayList<>();
        List<ListHeaderForCell> headers = new ArrayList<>();
        for (Row row : table.getRowList()) {
            TableRowNode rowNode = new TableRowNode();
            for (Cell cell : row.getCellList()) {
                ListHeaderForCell header = cell.getListHeader();
                headers.add(header);
                TableCellNode node = new TableCellNode();
                node.colSpan = Math.max(1, header.getColSpan());
                node.rowSpan = Math.max(1, header.getRowSpan());
                node.widthMm = toMm(header.getWidth());
                if (node.rowSpan == 1) {
                    double height = toMm(header.getHeight());
                    rowNode.heightMm = rowNode.heightMm == null ? height : Math.max(rowNode.heightMm, height);
                }
                readBorderFill(at(docInfo.getBorderFillList(), header.getBorderFillId() - 1L), node);
                parseParagraphList(cell.getParagraphList(), node.blocks);
                if (node.blocks.isEmpty()) {
                    node.blocks.add(new BlockNode("paragraph"));
                }
                rowNode.cells.add(node);
            }
            block.rows.add(rowNode);
        }
        block.colWidthsMm = columnWidths(headers);
        return block;
    }

    /** Uses unmerged cells first, then spreads the rest of merged cells over still unknown columns. */
    private static List<Double> columnWidths(List<ListHeaderForCell> headers) {
        int columns = 0;
        for (ListHeaderForCell h : headers) {
            columns = Math.max(columns, h.getColIndex() + Math.max(1, h.getColSpan()));
        }
        double[] widths = new double[columns];
        for (ListHeaderForCell h : headers) {
            if (h.getColSpan() <= 1) {
                widths[h.getColIndex()] = Math.max(widths[h.getColIndex()], toMm(h.getWidth()));
            }
        }
        for (ListHeaderForCell h : headers) {
            double rest = toMm(h.getWidth());
            int unknown = 0;
            int end = h.getColIndex() + Math.max(1, h.getColSpan());
            for (int c = h.getColIndex(); c < end; c++) {
                rest -= widths[c];
                unknown += widths[c] == 0 ? 1 : 0;
            }
            for (int c = h.getColIndex(); c < end && unknown > 0 && rest > 0; c++) {
                if (widths[c] == 0) {
                    widths[c] = rest / unknown;
                }
            }
        }
        List<Double> result = new ArrayList<>();
        for (double width : widths) {
            result.add(round2(width));
        }
        return result;
    }

    private static void readBorderFill(BorderFill fill, TableCellNode node) {
        if (fill == null) {
            return;
        }
        if (fill.getFillInfo() != null) {
            PatternFill pattern = fill.getFillInfo().getPatternFill();
            if (pattern != null) {
                node.backgroundColor = toHex(pattern.getBackColor());
            }
        }
        node.borderTop = toBorder(fill.getTopBorder());
        node.borderBottom = toBorder(fill.getBottomBorder());
        node.borderLeft = toBorder(fill.getLeftBorder());
        node.borderRight = toBorder(fill.getRightBorder());
    }

    private static BorderSpec toBorder(EachBorder border) {
        if (border == null || border.getType() == null) {
            return null;
        }
        String type = border.getType().toString();
        String style;
        if (type.equals("None")) {
            return null;
        } else if (type.contains("Dash")) {
            style = "dashed";
        } else if (type.contains("Dot")) {
            style = "dotted";
        } else if (type.contains("Double") || type.contains("Thick")) {
            style = "double";
        } else {
            style = "solid";
        }
        String color = toHex(border.getColor());
        return new BorderSpec(style, thicknessPt(String.valueOf(border.getThickness())),
                color == null ? "#000000" : color);
    }

    /** Converts a BorderThickness constant such as "MM0_12" to points. */
    private static double thicknessPt(String name) {
        String mm = name.replaceAll("[^0-9_]", "").replace('_', '.');
        return mm.matches("\\d+(\\.\\d+)?") ? round2(Double.parseDouble(mm) * 72.0 / 25.4) : 0.5;
    }

    private BlockNode readPicture(ControlPicture picture) {
        if (picture.getShapeComponentPicture() == null
                || picture.getShapeComponentPicture().getPictureInfo() == null) {
            return null;
        }
        String src = images.get((int) picture.getShapeComponentPicture().getPictureInfo().getBinItemID());
        if (src == null) {
            return null;
        }
        BlockNode image = new BlockNode("image");
        image.src = src;
        Object header = picture.getHeader();
        if (header instanceof CtrlHeaderGso) {
            image.widthMm = toMm(((CtrlHeaderGso) header).getWidth());
            image.heightMm = toMm(((CtrlHeaderGso) header).getHeight());
        }
        return image;
    }

    // ---- helpers ----

    private static List<Control> controlsOf(Paragraph p) {
        return p.getControlList() == null ? Collections.<Control>emptyList() : p.getControlList();
    }

    private static List<HWPChar> charsOf(Paragraph p) {
        return p.getText() == null ? Collections.<HWPChar>emptyList() : p.getText().getCharList();
    }

    private static <T> T at(List<T> list, long index) {
        return index >= 0 && index < list.size() ? list.get((int) index) : null;
    }

    /** COLORREF (0x00BBGGRR) to "#rrggbb"; a set high byte means "no color" and yields null. */
    private static String toHex(Color4Byte color) {
        if (color == null) {
            return null;
        }
        long value = color.getValue() & 0xFFFFFFFFL;
        if ((value >> 24) != 0) {
            return null;
        }
        return DocAst.colorToHex((int) (value & 0xFF), (int) ((value >> 8) & 0xFF), (int) ((value >> 16) & 0xFF));
    }

    private static double toMm(double hwpUnits) {
        return round2(hwpUnits / HWPUNIT_PER_MM);
    }

    private static double round2(double value) {
        return Math.round(value * 100.0) / 100.0;
    }
}
