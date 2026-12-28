package com.ddoocs.bridge;

import com.ddoocs.bridge.doc.DocBinaryImporter;
import com.ddoocs.bridge.hwp.HwpExporter;
import com.ddoocs.bridge.hwp.HwpImporter;
import com.ddoocs.bridge.hwpx.HwpxExporter;
import com.ddoocs.bridge.hwpx.HwpxImporter;

/** CLI entry point: {@code <command> <inputPath> <outputPath>}. */
public final class Main {

    private Main() {
    }

    public static void main(String[] args) {
        try {
            if (args.length != 3) {
                throw new IllegalArgumentException("Usage: <import-hwp|export-hwp|import-hwpx|export-hwpx|import-doc>"
                        + " <inputPath> <outputPath>");
            }
            run(args[0], args[1], args[2]);
        } catch (Throwable e) {
            e.printStackTrace(System.err);
            System.exit(1);
        }
    }

    private static void run(String command, String in, String out) throws Exception {
        switch (command) {
            case "import-hwp":
                HwpImporter.importFile(in, out);
                break;
            case "export-hwp":
                HwpExporter.exportFile(in, out);
                break;
            case "import-hwpx":
                HwpxImporter.importFile(in, out);
                break;
            case "export-hwpx":
                HwpxExporter.exportFile(in, out);
                break;
            case "import-doc":
                DocBinaryImporter.importFile(in, out);
                break;
            default:
                throw new IllegalArgumentException("Unknown command: " + command);
        }
    }
}
