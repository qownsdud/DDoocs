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
import kr.dogfoot.hwpxlib.object.content.header_xml.references.BorderFill;
import kr.dogfoot.hwpxlib.object.content.header_xml.references.CharPr;
import kr.dogfoot.hwpxlib.object.content.header_xml.references.ParaPr;
import kr.dogfoot.hwpxlib.object.content.header_xml.references.borderfill.Border;
import kr.dogfoot.hwpxlib.object.content.section_xml.paragraph.Para;
import kr.dogfoot.hwpxlib.object.content.section_xml.paragraph.T;
import kr.dogfoot.hwpxlib.object.content.section_xml.paragraph.object.Picture;
import kr.dogfoot.hwpxlib.object.content.section_xml.paragraph.object.Table;
import kr.dogfoot.hwpxlib.object.content.section_xml.paragraph.t.NormalText;
import kr.dogfoot.hwpxlib.reader.HWPXReader;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Base64;
import java.util.HashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;

/** Imports HWPX (OWPML) files into the document AST. */
public final class HwpxImporter {

    private static final double HWPUNIT_PER_MM = 7200.0 / 25.4;
    private static final Pattern MANIFEST_ITEM = Pattern.compile("<(?:\\w+:)?item\\b[^>]*>");
    private static final Pattern LINE_WIDTH = Pattern.compile("(\\d+)[_.](\\d+)");

    private final Map<String, String> fonts = new HashMap<>();
    private final Map<String, CharPr> charPrs = new HashMap<>();
    private final Map<String, ParaPr> paraPrs = new HashMap<>();
    private final Map<String, BorderFill> borderFills = new HashMap<>();
    /** binaryItemIDRef to data URI. */
    private final Map<String, String> images = new HashMap<>();

    private HwpxImporter(HWPXFile hwpx) {
        var refList = hwpx.headerXMLFile().refList();
        if (refList == null) {
            return;
        }
        if (refList.fontfaces() != null && refList.fontfaces().hangulFontface() != null) {
            for (var font : refList.fontfaces().hangulFontface().fonts()) {
                fonts.put(font.id(), font.face());
            }
        }
        if (refList.charProperties() != null) {
            for (var charPr : refList.charProperties().items()) {
                charPrs.put(charPr.id(), charPr);
            }
        }
        if (refList.paraProperties() != null) {
            for (var paraPr : refList.paraProperties().items()) {
                paraPrs.put(paraPr.id(), paraPr);
            }
        }
        if (refList.borderFills() != null) {
            for (var borderFill : refList.borderFills().items()) {
                borderFills.put(borderFill.id(), borderFill);
            }
        }
    }

    public static void importFile(String inputPath, String outputPath) throws Exception {
        HWPXFile hwpx = HWPXReader.fromFilepath(inputPath);
        if (hwpx == null) {
            throw new IllegalArgumentException("Cannot read HWPX file: " + inputPath);
        }
        DocAst.Document doc = new DocAst.Document();
        doc.metadata.sourceFormat = "hwpx";

        HwpxImporter importer = new HwpxImporter(hwpx);
        importer.readImages(inputPath);

        boolean pageRead = false;
        for (var section : hwpx.sectionXMLFileList().items()) {
            for (Para para : section.paras()) {
                if (!pageRead) {
                    pageRead = readPageSetup(para, doc.pageSetup);
                }
                importer.parseParagraph(para, doc.blocks);
            }
        }
        DocAst.writeDocument(doc, outputPath);
    }

    // ---- embedded images ----

    /** Reads BinData entries straight from the package, keyed by manifest id and by file base name. */
    private void readImages(String inputPath) throws IOException {
        try (ZipFile zip = new ZipFile(inputPath)) {
            var entries = zip.entries();
            while (entries.hasMoreElements()) {
                ZipEntry entry = entries.nextElement();
                String name = entry.getName();
                if (!entry.isDirectory() && name.startsWith("BinData/")) {
                    String file = name.substring(name.lastIndexOf('/') + 1);
                    int dot = file.lastIndexOf('.');
                    images.put(dot < 0 ? file : file.substring(0, dot), dataUri(zip, entry));
                }
            }
            // The manifest is authoritative when an item id differs from its file name.
            ZipEntry manifest = zip.getEntry("Contents/content.hpf");
            if (manifest == null) {
                return;
            }
            String xml;
            try (InputStream in = zip.getInputStream(manifest)) {
                xml = new String(in.readAllBytes(), StandardCharsets.UTF_8);
            }
            Matcher items = MANIFEST_ITEM.matcher(xml);
            while (items.find()) {
                String id = attribute(items.group(), "id");
                String href = attribute(items.group(), "href");
                if (id == null || href == null || !href.contains("BinData/")) {
                    continue;
                }
                ZipEntry entry = zip.getEntry(href.substring(href.indexOf("BinData/")));
                if (entry != null) {
                    images.put(id, dataUri(zip, entry));
                }
            }
        }
    }

    private static String attribute(String tag, String name) {
        Matcher m = Pattern.compile("\\s" + name + "\\s*=\\s*\"([^\"]*)\"").matcher(tag);
        return m.find() ? m.group(1) : null;
    }

    private static String dataUri(ZipFile zip, ZipEntry entry) throws IOException {
        String name = entry.getName();
        String ext = name.substring(name.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
        String subtype = ext.equals("jpg") ? "jpeg"
                : ext.equals("tif") ? "tiff"
                : ext.equals("svg") ? "svg+xml" : ext;
        try (InputStream in = zip.getInputStream(entry)) {
            return "data:image/" + subtype + ";base64," + Base64.getEncoder().encodeToString(in.readAllBytes());
        }
    }

    // ---- page setup ----

    /** Applies the first section definition found in this paragraph; returns false if there is none. */
    private static boolean readPageSetup(Para para, PageSetup page) {
        for (var run : para.runs()) {
            var secPr = run.secPr();
            if (secPr == null || secPr.pagePr() == null) {
                continue;
            }
            var pagePr = secPr.pagePr();
            double width = toMm(num(pagePr.width(), 0));
            double height = toMm(num(pagePr.height(), 0));
            // OWPML: NARROWLY means landscape (WIDELY is portrait); dimensions stay portrait.
            String direction = String.valueOf(pagePr.landscape());
            boolean landscape = direction.equalsIgnoreCase("NARROWLY") || direction.equalsIgnoreCase("true");
            if (width > 0 && height > 0) {
                boolean swap = landscape && width < height;
                page.widthMm = swap ? height : width;
                page.heightMm = swap ? width : height;
            }
            page.orientation = page.widthMm > page.heightMm ? "landscape" : "portrait";
            page.paperSize = paperName(Math.min(page.widthMm, page.heightMm),
                    Math.max(page.widthMm, page.heightMm));
            var margin = pagePr.margin();
            if (margin != null) {
                page.marginLeftMm = toMm(num(margin.left(), 0));
                page.marginRightMm = toMm(num(margin.right(), 0));
                page.marginTopMm = toMm(num(margin.top(), 0));
                page.marginBottomMm = toMm(num(margin.bottom(), 0));
                page.headerMm = toMm(num(margin.header(), 0));
                page.footerMm = toMm(num(margin.footer(), 0));
            }
            return true;
        }
        return false;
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

    // ---- paragraphs ----

    private void parseParagraph(Para para, List<BlockNode> out) {
        BlockNode block = new BlockNode("paragraph");
        readParagraphStyle(paraPrs.get(para.paraPrIDRef()), block.style);

        List<BlockNode> objects = new ArrayList<>();
        boolean blank = true;
        for (var run : para.runs()) {
            StringBuilder text = new StringBuilder();
            for (var item : run.runItems()) {
                if (item instanceof T) {
                    appendText((T) item, text);
                } else if (item instanceof Table) {
                    objects.add(readTable((Table) item));
                } else if (item instanceof Picture) {
                    BlockNode image = readPicture((Picture) item);
                    if (image != null) {
                        image.align = block.style.align;
                        objects.add(image);
                    }
                }
            }
            if (text.length() > 0) {
                InlineNode inline = new InlineNode(text.toString());
                readTextStyle(charPrs.get(run.charPrIDRef()), inline.style);
                block.inlines.add(inline);
                blank &= inline.text.trim().isEmpty();
            }
        }
        // An empty paragraph keeps one styled inline so that its font size survives.
        if (block.inlines.isEmpty()) {
            InlineNode inline = new InlineNode("");
            for (var run : para.runs()) {
                readTextStyle(charPrs.get(run.charPrIDRef()), inline.style);
                break;
            }
            block.inlines.add(inline);
        }
        if (!blank || objects.isEmpty()) {
            out.add(block);
        }
        out.addAll(objects);
    }

    private static void appendText(T t, StringBuilder out) {
        if (t.onlyText() != null) {
            out.append(t.onlyText());
            return;
        }
        if (t.items() == null) {
            return;
        }
        for (var item : t.items()) {
            if (item instanceof NormalText) {
                String text = ((NormalText) item).text();
                if (text != null) {
                    out.append(text);
                }
                continue;
            }
            switch (item.getClass().getSimpleName()) {
                case "Tab":
                    out.append('\t');
                    break;
                case "LineBreak":
                    out.append('\n');
                    break;
                case "NBSpace":
                    out.append('\u00a0');
                    break;
                case "FWSpace":
                    out.append('\u3000');
                    break;
                case "Hyphen":
                case "Hypen":
                    out.append('-');
                    break;
                default: // change-tracking and highlight markers carry no text
                    break;
            }
        }
    }

    private static void readParagraphStyle(ParaPr paraPr, ParagraphStyle style) {
        if (paraPr == null) {
            return;
        }
        if (paraPr.align() != null) {
            switch (String.valueOf(paraPr.align().horizontal())) {
                case "LEFT":
                    style.align = "left";
                    break;
                case "RIGHT":
                    style.align = "right";
                    break;
                case "CENTER":
                    style.align = "center";
                    break;
                default: // JUSTIFY, DISTRIBUTE, DISTRIBUTE_SPACE
                    style.align = "justify";
                    break;
            }
        }
        var spacing = paraPr.lineSpacing();
        if (spacing != null && "PERCENT".equals(String.valueOf(spacing.type())) && num(spacing.value(), 0) > 0) {
            style.lineHeight = num(spacing.value(), 160);
        }
        var margin = paraPr.margin();
        if (margin == null) {
            return;
        }
        if (margin.intent() != null) {
            style.indentFirstLinePt = toPt(margin.intent().value(), margin.intent().unit());
        }
        if (margin.left() != null) {
            style.indentLeftPt = toPt(margin.left().value(), margin.left().unit());
        }
        if (margin.prev() != null) {
            style.spaceBeforePt = toPt(margin.prev().value(), margin.prev().unit());
        }
        if (margin.next() != null) {
            style.spaceAfterPt = toPt(margin.next().value(), margin.next().unit());
        }
    }

    /** HWPUNIT is 1/100 pt; CHAR is 1/100 of a character, taken as 10 pt wide. */
    private static double toPt(Number value, Object unit) {
        double points = num(value, 0) / 100.0;
        return "CHAR".equals(String.valueOf(unit)) ? points * 10.0 : points;
    }

    private void readTextStyle(CharPr charPr, TextStyle style) {
        if (charPr == null) {
            return;
        }
        if (charPr.fontRef() != null) {
            String face = fonts.get(charPr.fontRef().hangul());
            if (face != null && !face.isEmpty()) {
                style.fontFamily = face;
            }
        }
        if (num(charPr.height(), 0) > 0) {
            style.fontSizePt = num(charPr.height(), 0) / 100.0;
        }
        String color = toHex(charPr.textColor());
        if (color != null) {
            style.color = color;
        }
        style.highlight = toHex(charPr.shadeColor());
        if (charPr.ratio() != null) {
            style.charScalePct = num(charPr.ratio().hangul(), 100);
        }
        if (charPr.spacing() != null) {
            style.letterSpacingPct = num(charPr.spacing().hangul(), 0);
        }
        style.bold = charPr.bold() != null;
        style.italic = charPr.italic() != null;
        style.underline = charPr.underline() != null && isSet(charPr.underline().type());
        style.strikethrough = charPr.strikeout() != null && isSet(charPr.strikeout().shape());
        style.superscript = charPr.supscript() != null;
        style.subscript = charPr.subscript() != null;
    }

    // ---- tables and pictures ----

    private BlockNode readTable(Table table) {
        BlockNode block = new BlockNode("table");
        block.rows = new ArrayList<>();
        List<double[]> spans = new ArrayList<>(); // {column, colSpan, widthMm}
        for (var tr : table.trs()) {
            TableRowNode rowNode = new TableRowNode();
            int nextColumn = 0;
            for (var tc : tr.tcs()) {
                TableCellNode node = new TableCellNode();
                if (tc.cellSpan() != null) {
                    node.colSpan = Math.max(1, (int) num(tc.cellSpan().colSpan(), 1));
                    node.rowSpan = Math.max(1, (int) num(tc.cellSpan().rowSpan(), 1));
                }
                int column = tc.cellAddr() == null
                        ? nextColumn
                        : (int) num(tc.cellAddr().colAddr(), nextColumn);
                nextColumn = column + node.colSpan;
                if (tc.cellSz() != null) {
                    node.widthMm = toMm(num(tc.cellSz().width(), 0));
                    spans.add(new double[] {column, node.colSpan, node.widthMm});
                    if (node.rowSpan == 1) {
                        double height = toMm(num(tc.cellSz().height(), 0));
                        rowNode.heightMm = rowNode.heightMm == null ? height : Math.max(rowNode.heightMm, height);
                    }
                }
                readBorderFill(borderFills.get(tc.borderFillIDRef()), node);
                if (tc.subList() != null) {
                    for (Para para : tc.subList().paras()) {
                        parseParagraph(para, node.blocks);
                    }
                }
                if (node.blocks.isEmpty()) {
                    node.blocks.add(new BlockNode("paragraph"));
                }
                rowNode.cells.add(node);
            }
            block.rows.add(rowNode);
        }
        block.colWidthsMm = columnWidths(spans);
        return block;
    }

    /** Uses unmerged cells first, then spreads the rest of merged cells over still unknown columns. */
    private static List<Double> columnWidths(List<double[]> spans) {
        int columns = 0;
        for (double[] s : spans) {
            columns = Math.max(columns, (int) (s[0] + s[1]));
        }
        double[] widths = new double[columns];
        for (double[] s : spans) {
            if (s[1] <= 1) {
                widths[(int) s[0]] = Math.max(widths[(int) s[0]], s[2]);
            }
        }
        for (double[] s : spans) {
            double rest = s[2];
            int unknown = 0;
            int end = (int) (s[0] + s[1]);
            for (int c = (int) s[0]; c < end; c++) {
                rest -= widths[c];
                unknown += widths[c] == 0 ? 1 : 0;
            }
            for (int c = (int) s[0]; c < end && unknown > 0 && rest > 0; c++) {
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
        if (fill.fillBrush() != null && fill.fillBrush().winBrush() != null) {
            node.backgroundColor = toHex(fill.fillBrush().winBrush().faceColor());
        }
        node.borderTop = toBorder(fill.topBorder());
        node.borderBottom = toBorder(fill.bottomBorder());
        node.borderLeft = toBorder(fill.leftBorder());
        node.borderRight = toBorder(fill.rightBorder());
    }

    private static BorderSpec toBorder(Border border) {
        if (border == null || !isSet(border.type())) {
            return null;
        }
        String type = String.valueOf(border.type()).toUpperCase(Locale.ROOT);
        String style;
        if (type.contains("DASH")) {
            style = "dashed";
        } else if (type.contains("DOT") || type.contains("CIRCLE")) {
            style = "dotted";
        } else if (type.contains("DOUBLE") || type.contains("SLIM") || type.contains("THICK")) {
            style = "double";
        } else {
            style = "solid";
        }
        Matcher width = LINE_WIDTH.matcher(String.valueOf(border.width()));
        double widthPt = width.find()
                ? round2(Double.parseDouble(width.group(1) + "." + width.group(2)) * 72.0 / 25.4)
                : 0.5;
        String color = toHex(border.color());
        return new BorderSpec(style, widthPt, color == null ? "#000000" : color);
    }

    private BlockNode readPicture(Picture picture) {
        if (picture.img() == null) {
            return null;
        }
        String src = images.get(picture.img().binaryItemIDRef());
        if (src == null) {
            return null;
        }
        BlockNode image = new BlockNode("image");
        image.src = src;
        if (picture.sz() != null) {
            image.widthMm = toMm(num(picture.sz().width(), 0));
            image.heightMm = toMm(num(picture.sz().height(), 0));
        }
        return image;
    }

    // ---- helpers ----

    private static boolean isSet(Object lineType) {
        return lineType != null && !"NONE".equals(String.valueOf(lineType));
    }

    private static double num(Number value, double fallback) {
        return value == null ? fallback : value.doubleValue();
    }

    /** "#RRGGBB" or "#AARRGGBB" to "#rrggbb"; "none" and malformed values yield null. */
    private static String toHex(String color) {
        if (color == null || !color.matches("#([0-9a-fA-F]{2})?[0-9a-fA-F]{6}")) {
            return null;
        }
        return "#" + color.substring(color.length() - 6).toLowerCase(Locale.ROOT);
    }

    private static double toMm(double hwpUnits) {
        return round2(hwpUnits / HWPUNIT_PER_MM);
    }

    private static double round2(double value) {
        return Math.round(value * 100.0) / 100.0;
    }
}
