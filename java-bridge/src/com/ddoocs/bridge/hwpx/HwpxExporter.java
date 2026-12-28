package com.ddoocs.bridge.hwpx;

import com.ddoocs.bridge.model.DocAst;
import com.ddoocs.bridge.model.DocAst.BlockNode;
import com.ddoocs.bridge.model.DocAst.BorderSpec;
import com.ddoocs.bridge.model.DocAst.InlineNode;
import com.ddoocs.bridge.model.DocAst.PageSetup;
import com.ddoocs.bridge.model.DocAst.ParagraphStyle;
import com.ddoocs.bridge.model.DocAst.TableCellNode;
import com.ddoocs.bridge.model.DocAst.TableRowNode;
import com.ddoocs.bridge.model.DocAst.TextStyle;

import kr.dogfoot.hwpxlib.object.HWPXFile;
import kr.dogfoot.hwpxlib.object.content.header_xml.enumtype.CenterLineSort;
import kr.dogfoot.hwpxlib.object.content.header_xml.enumtype.FontType;
import kr.dogfoot.hwpxlib.object.content.header_xml.enumtype.HorizontalAlign2;
import kr.dogfoot.hwpxlib.object.content.header_xml.enumtype.ImageEffect;
import kr.dogfoot.hwpxlib.object.content.header_xml.enumtype.LineSpacingType;
import kr.dogfoot.hwpxlib.object.content.header_xml.enumtype.LineType2;
import kr.dogfoot.hwpxlib.object.content.header_xml.enumtype.LineType3;
import kr.dogfoot.hwpxlib.object.content.header_xml.enumtype.LineWidth;
import kr.dogfoot.hwpxlib.object.content.header_xml.enumtype.SymMarkSort;
import kr.dogfoot.hwpxlib.object.content.header_xml.enumtype.UnderlineType;
import kr.dogfoot.hwpxlib.object.content.header_xml.enumtype.ValueUnit2;
import kr.dogfoot.hwpxlib.object.content.header_xml.enumtype.VerticalAlign1;
import kr.dogfoot.hwpxlib.object.content.header_xml.references.BorderFill;
import kr.dogfoot.hwpxlib.object.content.header_xml.references.CharPr;
import kr.dogfoot.hwpxlib.object.content.header_xml.references.Fontface;
import kr.dogfoot.hwpxlib.object.content.header_xml.references.ParaPr;
import kr.dogfoot.hwpxlib.object.content.header_xml.references.borderfill.Border;
import kr.dogfoot.hwpxlib.object.content.section_xml.SectionXMLFile;
import kr.dogfoot.hwpxlib.object.content.section_xml.enumtype.HeightRelTo;
import kr.dogfoot.hwpxlib.object.content.section_xml.enumtype.HorzAlign;
import kr.dogfoot.hwpxlib.object.content.section_xml.enumtype.HorzRelTo;
import kr.dogfoot.hwpxlib.object.content.section_xml.enumtype.LineWrapMethod;
import kr.dogfoot.hwpxlib.object.content.section_xml.enumtype.NumberingType;
import kr.dogfoot.hwpxlib.object.content.section_xml.enumtype.PageDirection;
import kr.dogfoot.hwpxlib.object.content.section_xml.enumtype.TablePageBreak;
import kr.dogfoot.hwpxlib.object.content.section_xml.enumtype.TextDirection;
import kr.dogfoot.hwpxlib.object.content.section_xml.enumtype.TextFlowSide;
import kr.dogfoot.hwpxlib.object.content.section_xml.enumtype.TextWrapMethod;
import kr.dogfoot.hwpxlib.object.content.section_xml.enumtype.VertAlign;
import kr.dogfoot.hwpxlib.object.content.section_xml.enumtype.VertRelTo;
import kr.dogfoot.hwpxlib.object.content.section_xml.enumtype.VerticalAlign2;
import kr.dogfoot.hwpxlib.object.content.section_xml.enumtype.WidthRelTo;
import kr.dogfoot.hwpxlib.object.content.section_xml.paragraph.Para;
import kr.dogfoot.hwpxlib.object.content.section_xml.paragraph.Run;
import kr.dogfoot.hwpxlib.object.content.section_xml.paragraph.T;
import kr.dogfoot.hwpxlib.object.content.section_xml.paragraph.object.Picture;
import kr.dogfoot.hwpxlib.object.content.section_xml.paragraph.object.Table;
import kr.dogfoot.hwpxlib.tool.blankfilemaker.BlankFileMaker;
import kr.dogfoot.hwpxlib.writer.HWPXWriter;

import javax.imageio.ImageIO;
import java.awt.image.BufferedImage;
import java.io.ByteArrayInputStream;
import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.function.Consumer;
import java.util.function.Supplier;

/** Exports the document AST to an HWPX (OWPML) file. */
public final class HwpxExporter {

    private static final double HWPUNIT_PER_MM = 7200.0 / 25.4;

    private final HWPXFile hwpx;
    private final Map<String, String> fontIds = new HashMap<>();
    private final Map<String, String> charPrIds = new HashMap<>();
    private final Map<String, String> paraPrIds = new HashMap<>();
    private final Map<String, String> borderFillIds = new HashMap<>();
    private int objectSeq = 0;
    private int imageSeq = 0;
    /** Set by a page_break block and consumed by the next body paragraph. */
    private boolean pendingPageBreak = false;

    private HwpxExporter(HWPXFile hwpx) {
        this.hwpx = hwpx;
    }

    public static void exportFile(String inputPath, String outputPath) throws Exception {
        DocAst.Document doc = DocAst.readDocument(inputPath);
        HWPXFile hwpx = BlankFileMaker.make();
        HwpxExporter exporter = new HwpxExporter(hwpx);
        PageSetup page = doc.pageSetup == null ? new PageSetup() : doc.pageSetup;

        // The first paragraph carries secPr/colPr, so it is kept and body paragraphs follow it.
        SectionXMLFile section = hwpx.sectionXMLFileList().get(0);
        applyPageSetup(section, page);

        double contentWidthMm = Math.max(10.0, page.widthMm - page.marginLeftMm - page.marginRightMm);
        exporter.writeBlocks(section::addNewPara, doc.blocks, contentWidthMm, true);
        if (exporter.pendingPageBreak) {
            exporter.writeText(section::addNewPara, new BlockNode("paragraph"), true);
        }
        HWPXWriter.toFilepath(hwpx, outputPath);
    }

    // ---- page setup ----

    private static void applyPageSetup(SectionXMLFile section, PageSetup page) {
        for (Para para : section.paras()) {
            for (Run run : para.runs()) {
                var secPr = run.secPr();
                if (secPr == null) {
                    continue;
                }
                if (secPr.pagePr() == null) {
                    secPr.createPagePr();
                }
                var pagePr = secPr.pagePr();
                boolean landscape = "landscape".equalsIgnoreCase(page.orientation);
                // OWPML keeps portrait dimensions; NARROWLY marks landscape.
                pagePr.landscape(landscape ? PageDirection.NARROWLY : PageDirection.WIDELY);
                num(pagePr, "width", units(landscape ? Math.min(page.widthMm, page.heightMm) : page.widthMm));
                num(pagePr, "height", units(landscape ? Math.max(page.widthMm, page.heightMm) : page.heightMm));
                if (pagePr.margin() == null) {
                    pagePr.createMargin();
                }
                var margin = pagePr.margin();
                num(margin, "left", units(page.marginLeftMm));
                num(margin, "right", units(page.marginRightMm));
                num(margin, "top", units(page.marginTopMm));
                num(margin, "bottom", units(page.marginBottomMm));
                num(margin, "header", units(page.headerMm));
                num(margin, "footer", units(page.footerMm));
                return;
            }
        }
    }

    // ---- blocks ----

    private void writeBlocks(Supplier<Para> paras, List<BlockNode> blocks, double widthMm, boolean body)
            throws Exception {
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
                pendingPageBreak |= body;
            } else if ("table".equals(block.type) && block.rows != null && !block.rows.isEmpty()) {
                writeTable(paras, block, widthMm, body);
            } else if ("image".equals(block.type)) {
                writeImage(paras, block, widthMm, body);
            } else if ("horizontal_rule".equals(block.type)) {
                writeRule(paras, body);
            } else {
                writeText(paras, withMarker(block, number), body);
            }
        }
    }

    private static boolean isOrdered(String listType) {
        String type = listType == null ? "" : listType.toLowerCase(Locale.ROOT);
        return type.startsWith("order") || type.startsWith("number") || type.equals("ol");
    }

    /** Returns the block itself, or a shallow copy with a list or callout marker prepended. */
    private static BlockNode withMarker(BlockNode block, int number) {
        String marker = null;
        if ("list_item".equals(block.type)) {
            int level = block.listLevel == null ? 0 : Math.max(0, block.listLevel);
            String type = block.listType == null ? "" : block.listType.toLowerCase(Locale.ROOT);
            String bullet = block.checked != null || type.startsWith("check") || type.startsWith("task")
                    ? (Boolean.TRUE.equals(block.checked) ? "☑ " : "☐ ")
                    : number > 0 ? number + ". " : "• ";
            marker = "    ".repeat(level) + bullet;
        } else if ("callout".equals(block.type) && block.calloutIcon != null && !block.calloutIcon.isEmpty()) {
            marker = block.calloutIcon + " ";
        }
        if (marker == null) {
            return block;
        }
        BlockNode copy = new BlockNode(block.type);
        copy.style = block.style;
        copy.latex = block.latex;
        InlineNode head = new InlineNode(marker);
        if (block.inlines != null) {
            // The marker takes the style of the first run that survives export.
            for (InlineNode inline : block.inlines) {
                if (inline != null && !isDeleted(inline)) {
                    if (inline.style != null) {
                        head.style = inline.style;
                    }
                    break;
                }
            }
        }
        copy.inlines.add(head);
        if (block.inlines != null) {
            copy.inlines.addAll(block.inlines);
        }
        return copy;
    }

    /** A tracked deletion, which is left out of the exported document. */
    private static boolean isDeleted(InlineNode inline) {
        return inline.style != null && "delete".equals(inline.style.changeType);
    }

    private Para newPara(Supplier<Para> paras, String paraPrId, boolean body) {
        Para para = paras.get();
        para.id(String.valueOf(++objectSeq));
        para.paraPrIDRef(paraPrId);
        para.styleIDRef("0");
        para.pageBreak(body && pendingPageBreak);
        para.columnBreak(false);
        para.merged(false);
        if (body) {
            pendingPageBreak = false;
        }
        return para;
    }

    private Run newRun(Para para, TextStyle style) {
        Run run = para.addNewRun();
        run.charPrIDRef(charPrId(style));
        return run;
    }

    private void writeText(Supplier<Para> paras, BlockNode block, boolean body) {
        ParagraphStyle style = block.style == null ? new ParagraphStyle() : block.style;
        Para para = newPara(paras, paraPrId(style, style.align, false), body);
        boolean wrote = false;
        TextStyle firstStyle = null;
        if (block.inlines != null) {
            for (InlineNode inline : block.inlines) {
                if (inline == null || isDeleted(inline)) {
                    continue;
                }
                TextStyle textStyle = inline.style == null ? new TextStyle() : inline.style;
                if (firstStyle == null) {
                    firstStyle = textStyle;
                }
                String text = inline.text == null || inline.text.isEmpty() ? inline.latex : inline.text;
                text = sanitize(text);
                if (!text.isEmpty()) {
                    addText(newRun(para, textStyle).addNewT(), text);
                    wrote = true;
                }
            }
        }
        if (!wrote) {
            TextStyle textStyle = firstStyle == null ? new TextStyle() : firstStyle;
            Run run = newRun(para, textStyle);
            String latex = sanitize(block.latex);
            if (!latex.isEmpty()) {
                addText(run.addNewT(), latex);
            }
        }
    }

    private static void addText(T t, String text) {
        if (text.indexOf('\n') < 0 && text.indexOf('\t') < 0) {
            t.addText(text);
            return;
        }
        int start = 0;
        for (int i = 0; i <= text.length(); i++) {
            char c = i == text.length() ? 0 : text.charAt(i);
            if (i == text.length() || c == '\n' || c == '\t') {
                if (i > start) {
                    t.addNewText().text(text.substring(start, i));
                }
                if (c == '\n') {
                    t.addNewLineBreak();
                } else if (c == '\t') {
                    t.addNewTab();
                }
                start = i + 1;
            }
        }
    }

    /** Drops characters that are not allowed in XML 1.0. */
    private static String sanitize(String text) {
        if (text == null) {
            return "";
        }
        StringBuilder sb = new StringBuilder(text.length());
        text.codePoints()
                .filter(c -> c == '\t' || c == '\n' || (c >= 32 && (c < 0xD800 || c > 0xDFFF)
                        && c != 0xFFFE && c != 0xFFFF))
                .forEach(sb::appendCodePoint);
        return sb.toString();
    }

    /** An empty paragraph with a bottom border. */
    private void writeRule(Supplier<Para> paras, boolean body) {
        ParagraphStyle style = new ParagraphStyle();
        Para para = newPara(paras, paraPrId(style, "left", true), body);
        newRun(para, new TextStyle());
    }

    // ---- tables ----

    private static final class Placed {
        TableCellNode node;
        int row;
        int col;
        int colSpan = 1;
        int rowSpan = 1;
    }

    private void writeTable(Supplier<Para> paras, BlockNode block, double widthMm, boolean body) throws Exception {
        int rowCount = block.rows.size();
        List<List<Placed>> rows = new ArrayList<>();
        Set<Long> covered = new HashSet<>();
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
                if (node == null) {
                    continue;
                }
                while (covered.contains(key(r, col))) {
                    col++;
                }
                Placed cell = new Placed();
                cell.node = node;
                cell.row = r;
                cell.col = col;
                cell.rowSpan = Math.min(Math.max(1, node.rowSpan), rowCount - r);
                while (cell.colSpan < node.colSpan && !covered.contains(key(r, col + cell.colSpan))) {
                    cell.colSpan++;
                }
                for (int y = r; y < r + cell.rowSpan; y++) {
                    for (int x = col; x < col + cell.colSpan; x++) {
                        covered.add(key(y, x));
                    }
                }
                placed.add(cell);
                col += cell.colSpan;
                columnCount = Math.max(columnCount, col);
            }
        }
        columnCount = Math.max(1, columnCount);

        // Fill holes left by ragged rows; coordinates covered by a merge get no cell.
        for (int r = 0; r < rowCount; r++) {
            for (int c = 0; c < columnCount; c++) {
                if (!covered.contains(key(r, c))) {
                    Placed cell = new Placed();
                    cell.node = new TableCellNode();
                    cell.row = r;
                    cell.col = c;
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

        ParagraphStyle style = new ParagraphStyle();
        Para para = newPara(paras, paraPrId(style, block.align == null ? "left" : block.align, false), body);
        Table table = newRun(para, new TextStyle()).addNewTable();
        int seq = ++objectSeq;
        table.id(String.valueOf(seq));
        num(table, "zOrder", seq);
        table.numberingType(NumberingType.TABLE);
        table.textWrap(TextWrapMethod.TOP_AND_BOTTOM);
        table.textFlow(TextFlowSide.BOTH_SIDES);
        table.lock(false);
        table.pageBreak(TablePageBreak.CELL);
        table.repeatHeader(block.rows.get(0) != null && block.rows.get(0).isHeader);
        num(table, "rowCnt", rowCount);
        num(table, "colCnt", columnCount);
        num(table, "cellSpacing", 0);
        table.borderFillIDRef(cellBorderFillId(new TableCellNode()));
        table.noAdjust(false);

        table.createSZ();
        setSize(table.sz(), units(tableWidth), units(tableHeight));
        table.sz().widthRelTo(WidthRelTo.ABSOLUTE);
        table.sz().heightRelTo(HeightRelTo.ABSOLUTE);
        table.createPos();
        setInline(table.pos());
        table.createOutMargin();
        setBox(table.outMargin(), 0, 0, 0, 0);
        table.createInMargin();
        setBox(table.inMargin(), 0, 0, 0, 0);

        for (List<Placed> placedRow : rows) {
            var tr = table.addNewTr();
            for (Placed placed : placedRow) {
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

                var tc = tr.addNewTc();
                tc.name("");
                tc.header(block.rows.get(placed.row) != null && block.rows.get(placed.row).isHeader);
                tc.hasMargin(true);
                tc.protect(false);
                tc.editable(false);
                tc.dirty(false);
                tc.borderFillIDRef(cellBorderFillId(node));

                tc.createSubList();
                var subList = tc.subList();
                subList.id("");
                subList.textDirection(TextDirection.HORIZONTAL);
                subList.lineWrap(LineWrapMethod.BREAK);
                subList.vertAlign("top".equals(node.verticalAlign) ? VerticalAlign2.TOP
                        : "bottom".equals(node.verticalAlign) ? VerticalAlign2.BOTTOM : VerticalAlign2.CENTER);
                int[] count = {0};
                Supplier<Para> cellParas = () -> {
                    count[0]++;
                    return subList.addNewPara();
                };
                writeBlocks(cellParas, node.blocks, innerWidthMm, false);
                if (count[0] == 0) {
                    writeText(cellParas, new BlockNode("paragraph"), false);
                }

                tc.createCellAddr();
                num(tc.cellAddr(), "colAddr", placed.col);
                num(tc.cellAddr(), "rowAddr", placed.row);
                tc.createCellSpan();
                num(tc.cellSpan(), "colSpan", placed.colSpan);
                num(tc.cellSpan(), "rowSpan", placed.rowSpan);
                tc.createCellSz();
                setSize(tc.cellSz(), units(width), units(height));
                tc.createCellMargin();
                setBox(tc.cellMargin(), padding, padding, padding, padding);
            }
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

    // ---- images ----

    private void writeImage(Supplier<Para> paras, BlockNode block, double widthMm, boolean body) {
        String ext = null;
        String mediaType = null;
        byte[] data = null;
        if (block.src != null && block.src.startsWith("data:")) {
            int comma = block.src.indexOf(',');
            if (comma > 0) {
                String meta = block.src.substring(5, comma).toLowerCase(Locale.ROOT);
                if (meta.endsWith(";base64")) {
                    mediaType = meta.substring(0, meta.indexOf(';'));
                    switch (mediaType) {
                        case "image/png":
                            ext = "png";
                            break;
                        case "image/jpeg":
                        case "image/jpg":
                            ext = "jpg";
                            break;
                        case "image/gif":
                            ext = "gif";
                            break;
                        case "image/bmp":
                            ext = "bmp";
                            break;
                        default:
                            break;
                    }
                    if (ext != null) {
                        try {
                            data = Base64.getMimeDecoder().decode(block.src.substring(comma + 1));
                        } catch (IllegalArgumentException e) {
                            data = null; // malformed base64 falls back to the placeholder
                        }
                    }
                }
            }
        }
        if (data == null || data.length == 0) {
            // Unsupported or external source: keep a text placeholder instead of dropping the block.
            BlockNode fallback = new BlockNode("paragraph");
            String label = block.alt != null && !block.alt.isEmpty() ? block.alt : block.caption;
            fallback.inlines.add(new InlineNode(label == null || label.isEmpty() ? "[image]" : "[" + label + "]"));
            writeText(paras, fallback, body);
            return;
        }

        BufferedImage image = null;
        try {
            image = ImageIO.read(new ByteArrayInputStream(data));
        } catch (Exception e) {
            // The default size below is used when the pixels cannot be decoded.
        }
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
        int width = units(w);
        int height = units(h);

        // HWPXWriter stores the attached file under href and lists it in Contents/content.hpf.
        String itemId = "image" + (++imageSeq);
        var item = hwpx.contentHPFFile().manifest().addNew();
        item.id(itemId);
        item.href("BinData/" + itemId + "." + ext);
        item.mediaType(mediaType);
        item.embedded(true);
        item.createAttachedFile();
        item.attachedFile().data(data);

        ParagraphStyle style = new ParagraphStyle();
        String align = block.align == null ? "left" : block.align;
        Para para = newPara(paras, paraPrId(style, align, false), body);
        Picture picture = newRun(para, new TextStyle()).addNewPicture();
        int seq = ++objectSeq;
        picture.id(String.valueOf(seq));
        num(picture, "zOrder", seq);
        picture.numberingType(NumberingType.PICTURE);
        picture.textWrap(TextWrapMethod.TOP_AND_BOTTOM);
        picture.textFlow(TextFlowSide.BOTH_SIDES);
        picture.lock(false);
        picture.href("");
        num(picture, "groupLevel", 0);
        picture.instid(String.valueOf(seq));
        picture.reverse(false);

        picture.createOffset();
        num(picture.offset(), "x", 0);
        num(picture.offset(), "y", 0);
        picture.createOrgSz();
        num(picture.orgSz(), "width", width);
        num(picture.orgSz(), "height", height);
        picture.createCurSz();
        num(picture.curSz(), "width", width);
        num(picture.curSz(), "height", height);
        picture.createFlip();
        picture.flip().horizontal(false);
        picture.flip().vertical(false);
        picture.createRotationInfo();
        num(picture.rotationInfo(), "angle", 0);
        num(picture.rotationInfo(), "centerX", width / 2);
        num(picture.rotationInfo(), "centerY", height / 2);
        picture.createRenderingInfo();
        identity(picture.renderingInfo().addNewTransMatrix());
        identity(picture.renderingInfo().addNewScaMatrix());
        identity(picture.renderingInfo().addNewRotMatrix());

        picture.createImgRect();
        var rect = picture.imgRect();
        rect.createPt0();
        point(rect.pt0(), 0, 0);
        rect.createPt1();
        point(rect.pt1(), width, 0);
        rect.createPt2();
        point(rect.pt2(), width, height);
        rect.createPt3();
        point(rect.pt3(), 0, height);
        picture.createImgClip();
        // The clip rectangle is in image units (75 per pixel).
        setBox(picture.imgClip(), 0, pixelWidth * 75, 0, pixelHeight * 75);
        picture.createInMargin();
        setBox(picture.inMargin(), 0, 0, 0, 0);

        picture.createImg();
        picture.img().binaryItemIDRef(itemId);
        num(picture.img(), "bright", 0);
        num(picture.img(), "contrast", 0);
        picture.img().effect(ImageEffect.REAL_PIC);
        num(picture.img(), "alpha", 0);

        picture.createSZ();
        setSize(picture.sz(), width, height);
        picture.sz().widthRelTo(WidthRelTo.ABSOLUTE);
        picture.sz().heightRelTo(HeightRelTo.ABSOLUTE);
        picture.createPos();
        setInline(picture.pos());
        picture.createOutMargin();
        setBox(picture.outMargin(), 0, 0, 0, 0);

        if (block.caption != null && !block.caption.isEmpty()) {
            BlockNode caption = new BlockNode("paragraph");
            caption.style.align = align;
            caption.inlines.add(new InlineNode(block.caption));
            writeText(paras, caption, body);
        }
    }

    private static void identity(Object matrix) {
        num(matrix, "e1", 1);
        num(matrix, "e2", 0);
        num(matrix, "e3", 0);
        num(matrix, "e4", 0);
        num(matrix, "e5", 1);
        num(matrix, "e6", 0);
    }

    private static void point(Object point, int x, int y) {
        num(point, "x", x);
        num(point, "y", y);
    }

    private static void setSize(Object size, int width, int height) {
        num(size, "width", width);
        num(size, "height", height);
    }

    private static void setBox(Object box, int left, int right, int top, int bottom) {
        num(box, "left", left);
        num(box, "right", right);
        num(box, "top", top);
        num(box, "bottom", bottom);
    }

    /** Positions a table or picture like a character. */
    private static void setInline(kr.dogfoot.hwpxlib.object.content.section_xml.paragraph.object.shapeobject.ShapePosition pos) {
        pos.treatAsChar(true);
        pos.affectLSpacing(false);
        pos.flowWithText(true);
        pos.allowOverlap(false);
        pos.holdAnchorAndSO(false);
        pos.vertRelTo(VertRelTo.PARA);
        pos.horzRelTo(HorzRelTo.PARA);
        pos.vertAlign(VertAlign.TOP);
        pos.horzAlign(HorzAlign.LEFT);
        num(pos, "vertOffset", 0);
        num(pos, "horzOffset", 0);
    }

    // ---- header styles ----

    private String fontId(String family) {
        String name = family == null || family.trim().isEmpty() ? "Noto Sans KR" : family.trim();
        String cached = fontIds.get(name);
        if (cached != null) {
            return cached;
        }
        var faces = hwpx.headerXMLFile().refList().fontfaces();
        for (var font : faces.hangulFontface().fonts()) {
            if (name.equals(font.face())) {
                fontIds.put(name, font.id());
                return font.id();
            }
        }
        Fontface[] lists = {faces.hangulFontface(), faces.latinFontface(), faces.hanjaFontface(),
                faces.japaneseFontface(), faces.otherFontface(), faces.symbolFontface(), faces.userFontface()};
        int next = 0;
        for (Fontface list : lists) {
            if (list == null) {
                continue;
            }
            for (var font : list.fonts()) {
                next = Math.max(next, parseId(font.id()) + 1);
            }
        }
        String id = String.valueOf(next);
        for (Fontface list : lists) {
            if (list == null) {
                continue;
            }
            var font = list.addNewFont();
            font.id(id);
            font.face(name);
            font.type(FontType.TTF);
            font.isEmbedded(false);
        }
        fontIds.put(name, id);
        return id;
    }

    private String charPrId(TextStyle style) {
        String signature = style.fontFamily + '|' + style.fontSizePt + '|' + style.bold + '|' + style.italic + '|'
                + style.underline + '|' + style.strikethrough + '|' + style.superscript + '|' + style.subscript
                + '|' + style.color + '|' + style.highlight + '|' + style.letterSpacingPct + '|'
                + style.charScalePct;
        String cached = charPrIds.get(signature);
        if (cached != null) {
            return cached;
        }
        String font = fontId(style.fontFamily);
        var list = hwpx.headerXMLFile().refList().charProperties();
        int next = 0;
        for (var existing : list.items()) {
            next = Math.max(next, parseId(existing.id()) + 1);
        }
        String id = String.valueOf(next);
        CharPr charPr = list.addNew();
        charPr.id(id);
        num(charPr, "height", (int) Math.round((style.fontSizePt > 0 ? style.fontSizePt : 10.5) * 100));
        charPr.textColor(color(style.color));
        charPr.shadeColor(hasColor(style.highlight) ? color(style.highlight) : "none");
        charPr.useFontSpace(false);
        charPr.useKerning(false);
        charPr.symMark(SymMarkSort.NONE);
        charPr.borderFillIDRef("1");
        charPr.createFontRef();
        charPr.fontRef().setAll(font);
        charPr.createRatio();
        charPr.ratio().setAll((short) clamp(Math.round(style.charScalePct), 50, 200));
        charPr.createSpacing();
        charPr.spacing().setAll((short) clamp(Math.round(style.letterSpacingPct), -50, 50));
        charPr.createRelSz();
        charPr.relSz().setAll((short) 100);
        charPr.createOffset();
        charPr.offset().setAll((short) 0);
        if (style.bold) {
            charPr.createBold();
        }
        if (style.italic) {
            charPr.createItalic();
        }
        if (style.underline) {
            charPr.createUnderline();
            charPr.underline().type(UnderlineType.BOTTOM);
            charPr.underline().shape(LineType3.SOLID);
            charPr.underline().color(color(style.color));
        }
        if (style.strikethrough) {
            charPr.createStrikeout();
            charPr.strikeout().shape(LineType2.SOLID);
            charPr.strikeout().color(color(style.color));
        }
        if (style.superscript) {
            charPr.createSupscript();
        }
        if (style.subscript) {
            charPr.createSubscript();
        }
        charPrIds.put(signature, id);
        return id;
    }

    private String paraPrId(ParagraphStyle style, String align, boolean rule) {
        int lineSpace = (int) Math.round(style.lineHeight > 0 ? style.lineHeight : 160.0);
        int before = (int) Math.round(style.spaceBeforePt * 100);
        int after = (int) Math.round(style.spaceAfterPt * 100);
        int left = (int) Math.round(style.indentLeftPt * 100);
        int indent = (int) Math.round(style.indentFirstLinePt * 100);
        String signature = align + '|' + lineSpace + '|' + before + '|' + after + '|' + left + '|' + indent + '|'
                + style.backgroundColor + '|' + style.borderLeftColor + '|' + rule;
        String cached = paraPrIds.get(signature);
        if (cached != null) {
            return cached;
        }
        var list = hwpx.headerXMLFile().refList().paraProperties();
        int next = 0;
        for (var existing : list.items()) {
            next = Math.max(next, parseId(existing.id()) + 1);
        }
        String id = String.valueOf(next);
        ParaPr paraPr = list.addNew();
        paraPr.id(id);
        paraPr.tabPrIDRef("0");

        paraPr.createAlign();
        paraPr.align().horizontal(alignmentOf(align));
        paraPr.align().vertical(VerticalAlign1.BASELINE);

        paraPr.createMargin();
        var margin = paraPr.margin();
        margin.createIntent();
        margin.createLeft();
        margin.createRight();
        margin.createPrev();
        margin.createNext();
        int[] values = {indent, left, 0, before, after};
        var targets = java.util.Arrays.asList(margin.intent(), margin.left(), margin.right(), margin.prev(),
                margin.next());
        for (int i = 0; i < values.length; i++) {
            num(targets.get(i), "value", values[i]);
            targets.get(i).unit(ValueUnit2.HWPUNIT);
        }

        paraPr.createLineSpacing();
        paraPr.lineSpacing().type(LineSpacingType.PERCENT);
        num(paraPr.lineSpacing(), "value", lineSpace);
        paraPr.lineSpacing().unit(ValueUnit2.HWPUNIT);

        if (rule || hasColor(style.backgroundColor) || hasColor(style.borderLeftColor)) {
            BorderSpec none = new BorderSpec("none", 0, "#000000");
            BorderSpec leftLine = hasColor(style.borderLeftColor)
                    ? new BorderSpec("solid", 2.0, style.borderLeftColor) : none;
            BorderSpec bottomLine = rule ? new BorderSpec() : none;
            paraPr.createBorder();
            paraPr.border().borderFillIDRef(borderFillId(leftLine, none, none, bottomLine, style.backgroundColor));
        }
        paraPrIds.put(signature, id);
        return id;
    }

    private static HorizontalAlign2 alignmentOf(String align) {
        switch (align == null ? "left" : align) {
            case "center":
                return HorizontalAlign2.CENTER;
            case "right":
                return HorizontalAlign2.RIGHT;
            case "justify":
                return HorizontalAlign2.JUSTIFY;
            case "distribute":
                return HorizontalAlign2.DISTRIBUTE;
            default:
                return HorizontalAlign2.LEFT;
        }
    }

    /** A missing cell border gets the default thin solid line. */
    private String cellBorderFillId(TableCellNode node) {
        return borderFillId(
                node.borderLeft == null ? new BorderSpec() : node.borderLeft,
                node.borderRight == null ? new BorderSpec() : node.borderRight,
                node.borderTop == null ? new BorderSpec() : node.borderTop,
                node.borderBottom == null ? new BorderSpec() : node.borderBottom,
                node.backgroundColor);
    }

    private String borderFillId(BorderSpec left, BorderSpec right, BorderSpec top, BorderSpec bottom,
            String background) {
        StringBuilder signature = new StringBuilder(String.valueOf(background));
        for (BorderSpec b : new BorderSpec[] {left, right, top, bottom}) {
            signature.append('|').append(b.style).append(',').append(b.widthPt).append(',').append(b.color);
        }
        String cached = borderFillIds.get(signature.toString());
        if (cached != null) {
            return cached;
        }
        var list = hwpx.headerXMLFile().refList().borderFills();
        int next = 1;
        for (var existing : list.items()) {
            next = Math.max(next, parseId(existing.id()) + 1);
        }
        String id = String.valueOf(next);
        BorderFill fill = list.addNew();
        fill.id(id);
        fill.threeD(false);
        fill.shadow(false);
        fill.centerLine(CenterLineSort.NONE);
        fill.breakCellSeparateLine(false);
        fill.createLeftBorder();
        setBorder(fill.leftBorder(), left);
        fill.createRightBorder();
        setBorder(fill.rightBorder(), right);
        fill.createTopBorder();
        setBorder(fill.topBorder(), top);
        fill.createBottomBorder();
        setBorder(fill.bottomBorder(), bottom);
        if (hasColor(background)) {
            fill.createFillBrush();
            fill.fillBrush().createWinBrush();
            fill.fillBrush().winBrush().faceColor(color(background));
            fill.fillBrush().winBrush().hatchColor("#000000");
        }
        borderFillIds.put(signature.toString(), id);
        return id;
    }

    private static void setBorder(Border border, BorderSpec spec) {
        String style = spec.style == null ? "solid" : spec.style;
        if (style.equals("none") || spec.widthPt <= 0) {
            border.type(LineType2.NONE);
        } else if (style.equals("dashed")) {
            border.type(LineType2.DASH);
        } else if (style.equals("dotted")) {
            border.type(LineType2.DOT);
        } else if (style.equals("double")) {
            border.type(LineType2.DOUBLE_SLIM);
        } else {
            border.type(LineType2.SOLID);
        }
        border.width(widthOf(spec.widthPt * 25.4 / 72.0));
        border.color(color(spec.color));
    }

    /** Picks the LineWidth constant nearest to the given size, reading sizes from the constant names. */
    private static LineWidth widthOf(double mm) {
        LineWidth best = LineWidth.values()[0];
        double bestDiff = Double.MAX_VALUE;
        for (LineWidth value : LineWidth.values()) {
            String[] parts = value.name().split("_");
            double size = Double.parseDouble(parts[parts.length - 2] + "." + parts[parts.length - 1]);
            if (Math.abs(size - mm) < bestDiff) {
                bestDiff = Math.abs(size - mm);
                best = value;
            }
        }
        return best;
    }

    // ---- helpers ----

    /**
     * Calls a one-argument numeric setter, converting to whatever boxed type the library declares
     * (hwpxlib mixes Byte, Short, Integer, Long and Float across attributes).
     */
    private static void num(Object target, String setter, long value) {
        for (Method method : target.getClass().getMethods()) {
            if (!method.getName().equals(setter) || method.getParameterCount() != 1) {
                continue;
            }
            Class<?> type = method.getParameterTypes()[0];
            Consumer<Object> call = argument -> {
                try {
                    method.invoke(target, argument);
                } catch (ReflectiveOperationException e) {
                    throw new IllegalStateException("Cannot call " + setter, e);
                }
            };
            if (type == Integer.class || type == int.class) {
                call.accept((int) value);
            } else if (type == Long.class || type == long.class) {
                call.accept(value);
            } else if (type == Short.class || type == short.class) {
                call.accept((short) value);
            } else if (type == Byte.class || type == byte.class) {
                call.accept((byte) value);
            } else if (type == Float.class || type == float.class) {
                call.accept((float) value);
            } else if (type == Double.class || type == double.class) {
                call.accept((double) value);
            } else {
                continue;
            }
            return;
        }
        throw new IllegalStateException("No numeric setter " + setter + " on " + target.getClass().getName());
    }

    private static int parseId(String id) {
        try {
            return id == null ? -1 : Integer.parseInt(id);
        } catch (NumberFormatException e) {
            return -1;
        }
    }

    private static boolean hasColor(String hex) {
        return hex != null && hex.trim().startsWith("#");
    }

    private static String color(String hex) {
        int[] rgb = DocAst.hexToRgb(hex);
        return String.format("#%02X%02X%02X", rgb[0], rgb[1], rgb[2]);
    }

    private static long clamp(long value, long min, long max) {
        return Math.max(min, Math.min(max, value));
    }

    private static int units(double mm) {
        return (int) Math.round(mm * HWPUNIT_PER_MM);
    }
}
