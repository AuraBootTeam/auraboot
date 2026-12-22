package com.auraboot.framework.bi.report.layout;

import java.util.List;

/** Only visible, formatted cells from the authorized sealed pages. No raw dataset or expressions. */
public record GridText(String format, String watermark, List<Page> pages) {
    public record Page(int number, List<List<String>> rows) {}

    public static GridText project(PaperLayout.Plan plan, String watermark) {
        return new GridText(
                "auraboot.report.text.v1",
                watermark,
                plan.pages().stream()
                        .map(page -> new Page(page.number(), page.lines().stream()
                                .map(line -> line.boxes().stream()
                                        .map(box -> box.ink().text())
                                        .toList())
                                .filter(row -> !row.isEmpty())
                                .toList()))
                        .toList());
    }
}
