package com.ddoocs.bridge.model;

import com.google.gson.Gson;
import com.google.gson.GsonBuilder;

import java.io.IOException;
import java.io.Reader;
import java.io.Writer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/** SSOT document AST. Field names are the JSON contract (camelCase); do not rename. */
public final class DocAst {

    private DocAst() {
    }

    public static class Document {
        public String version = "1.0";
        public Metadata metadata = new Metadata();
        public PageSetup pageSetup = new PageSetup();
        public List<BlockNode> blocks = new ArrayList<>();
        public List<CommentNode> comments = new ArrayList<>();
    }

    public static class Metadata {
        public String title = "";
        public String author = "";
        public String sourceFormat = "";
        public String createdAt = "";
        public String modifiedAt = "";
    }

    public static class PageSetup {
        public String paperSize = "A4";
        public double widthMm = 210.0;
        public double heightMm = 297.0;
        public String orientation = "portrait";
        public double marginTopMm = 20.0;
        public double marginBottomMm = 15.0;
        public double marginLeftMm = 20.0;
        public double marginRightMm = 20.0;
        public double headerMm = 10.0;
        public double footerMm = 10.0;
        public int columns = 1;
        public double columnGapMm = 7.0;
        public String headerText = "";
        public String footerText = "";
        public boolean showPageNumbers = false;
        public String pageNumberFormat = "dash";
        public String watermarkText = "";
        public boolean showCropMarks = true;
        public String pageBorder = "none";
    }

    public static class CommentNode {
        public String id;
        public String author;
        public String text;
        public String createdAt;
        public boolean resolved = false;
        public List<CommentReply> replies = new ArrayList<>();
    }

    public static class CommentReply {
        public String id;
        public String author;
        public String text;
        public String createdAt;
    }

    public static class BlockNode {
        public String id = UUID.randomUUID().toString();
        public String type = "paragraph";
        public Integer level;
        public String listType;
        public Integer listLevel;
        public Boolean checked;
        public String calloutIcon;
        public String language;
        public String latex;
        public ParagraphStyle style = new ParagraphStyle();
        public List<InlineNode> inlines = new ArrayList<>();

        // table
        public List<Double> colWidthsMm;
        public List<TableRowNode> rows;

        // image
        public String src;
        public Double widthMm;
        public Double heightMm;
        public String align;
        public String caption;
        public String alt;

        public BlockNode() {
        }

        public BlockNode(String type) {
            this.type = type;
        }
    }

    public static class ParagraphStyle {
        public String align = "left";
        public double lineHeight = 160.0;
        public double spaceBeforePt = 0.0;
        public double spaceAfterPt = 0.0;
        public double indentLeftPt = 0.0;
        public double indentFirstLinePt = 0.0;
        public String backgroundColor;
        public String borderLeftColor;
    }

    public static class InlineNode {
        public String type = "text";
        public String text = "";
        public String latex;
        public String chipType;
        public TextStyle style = new TextStyle();

        public InlineNode() {
        }

        public InlineNode(String text) {
            this.text = text;
        }
    }

    public static class TextStyle {
        public String fontFamily = "Noto Sans KR";
        public double fontSizePt = 10.5;
        public boolean bold;
        public boolean italic;
        public boolean underline;
        public boolean strikethrough;
        public boolean superscript;
        public boolean subscript;
        public String color = "#1f2937";
        public String highlight;
        public double letterSpacingPct = 0.0;
        public double charScalePct = 100.0;
        public String link;
        public String commentId;
        public String changeType;
        public String changeId;
        public String changeAuthor;
    }

    public static class TableRowNode {
        public Double heightMm;
        public boolean isHeader;
        public List<TableCellNode> cells = new ArrayList<>();
    }

    public static class TableCellNode {
        public int colSpan = 1;
        public int rowSpan = 1;
        public Double widthMm;
        public String backgroundColor;
        public String verticalAlign = "middle";
        public BorderSpec borderTop;
        public BorderSpec borderBottom;
        public BorderSpec borderLeft;
        public BorderSpec borderRight;
        public double paddingPt = 4.0;
        public List<BlockNode> blocks = new ArrayList<>();
    }

    public static class BorderSpec {
        public String style = "solid";
        public double widthPt = 0.5;
        public String color = "#334155";

        public BorderSpec() {
        }

        public BorderSpec(String style, double widthPt, String color) {
            this.style = style;
            this.widthPt = widthPt;
            this.color = color;
        }
    }

    public static Gson newGson() {
        return new GsonBuilder().disableHtmlEscaping().create();
    }

    public static Document readDocument(String path) throws IOException {
        try (Reader reader = Files.newBufferedReader(Paths.get(path), StandardCharsets.UTF_8)) {
            Document doc = newGson().fromJson(reader, Document.class);
            if (doc == null) {
                throw new IOException("Empty document JSON: " + path);
            }
            return doc;
        }
    }

    public static void writeDocument(Document doc, String path) throws IOException {
        try (Writer writer = Files.newBufferedWriter(Paths.get(path), StandardCharsets.UTF_8)) {
            newGson().toJson(doc, writer);
        }
    }

    public static String colorToHex(int r, int g, int b) {
        return String.format("#%02x%02x%02x", r & 0xFF, g & 0xFF, b & 0xFF);
    }

    /** Parses "#rrggbb" or "#rgb" into {r, g, b}; missing or malformed input yields black. */
    public static int[] hexToRgb(String hex) {
        if (hex != null) {
            String h = hex.trim();
            if (h.startsWith("#")) {
                h = h.substring(1);
            }
            if (h.matches("[0-9a-fA-F]{3}")) {
                h = "" + h.charAt(0) + h.charAt(0) + h.charAt(1) + h.charAt(1) + h.charAt(2) + h.charAt(2);
            }
            if (h.matches("[0-9a-fA-F]{6}")) {
                int rgb = Integer.parseInt(h, 16);
                return new int[] {(rgb >> 16) & 0xFF, (rgb >> 8) & 0xFF, rgb & 0xFF};
            }
        }
        return new int[] {0, 0, 0};
    }
}
