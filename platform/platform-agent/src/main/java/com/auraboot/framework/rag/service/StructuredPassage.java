package com.auraboot.framework.rag.service;

import com.auraboot.framework.aurabot.service.KnowledgeFactGuard;
import com.auraboot.framework.rag.dto.RetrievalResult;
import com.auraboot.framework.rag.util.CjkBigramSegmenter;
import java.util.*;
import java.util.regex.Pattern;

/** Extracts a full scoped paragraph or an exact spreadsheet row, preserving its header and units. */
final class StructuredPassage {
    private static final Pattern COLUMN = Pattern.compile("^(.+?)(?:[(（]([^()（）]+)[)）])?$");
    private static final String UNCERTAIN = "暂未找到唯一、完整的依据，请核对版本、工作表和适用条件。";

    static boolean supportsCell(String question, String id, List<RetrievalResult> rows) {
        var sheets = rows.stream().filter(row -> row.getContent().startsWith("# Sheet: ")).toList();
        if (sheets.isEmpty()) return false;
        var match = select(question, id, sheets);
        return match != null && !UNCERTAIN.equals(match);
    }

    static String select(String question, String id, List<RetrievalResult> rows) {
        var matches = new LinkedHashSet<String>();
        for (var row : rows) {
            String content = row.getContent();
            if (content.startsWith("# Sheet: ")) {
                var lines = content.lines().toList();
                if (lines.size() < 3) continue;
                String[] headers = lines.get(1).split("\\t",-1);
                for (String line : lines.subList(2, lines.size())) {
                    String[] cells = line.split("\\t",-1);
                    if (cells.length != headers.length || Arrays.stream(cells).noneMatch(id::equalsIgnoreCase)) continue;
                    for (int i=1;i<headers.length;i++) {
                        var m = COLUMN.matcher(headers[i].strip());
                        if (!m.matches()) continue;
                        String column = m.group(1).strip();
                        String shortName = column.replaceFirst("(编号|代码|名称)$", "");
                        if (column.length() < 2 || !(question.contains(column)
                                || shortName.length() >= 2 && question.contains(shortName))) continue;
                        if (cells[i].isBlank()) return UNCERTAIN;
                        String unit = m.group(2)==null ? "" : m.group(2);
                        matches.add(lines.getFirst()+" · "+cells[0]+" · "+id+" · "+headers[i]+" = "+cells[i]+unit);
                    }
                }
            } else if (content.startsWith("@scope ") && content.contains("\n")) {
                String body = content.substring(content.indexOf('\n')+1);
                Set<String> focus = new HashSet<>(CjkBigramSegmenter.tsQueryTerms(question));
                focus.removeIf(s -> s.length()<2 || !s.codePoints().allMatch(cp->Character.UnicodeScript.of(cp)==Character.UnicodeScript.HAN));
                for (String part : body.split("\\n\\s*\\n")) {
                    if (!KnowledgeScope.codes(part).contains(id) || part.length()>500 || part.isBlank()) continue;
                    if (focus.stream().noneMatch(part::contains)) continue;
                    matches.add(part.strip());
                }
            } else if (rows.size() == 1 && content.length() <= 500 && !content.contains("\n")
                    && !content.contains("\t") && KnowledgeScope.codes(content).equals(Set.of(id))
                    && KnowledgeFactGuard.singleRequestedMeasure(question, content)) {
                // Keep the entire record, including any restrictions following the quantity.
                matches.add(content);
            }
        }
        if (matches.isEmpty()) return null;
        if (matches.size()!=1 || matches.getFirst().contains("`") || matches.getFirst().length()>700) return UNCERTAIN;
        if (KnowledgeFactGuard.unitMismatch(question, matches.getFirst())) return UNCERTAIN;
        return "匹配到以下原文，请核对适用条件。\n\n`"+matches.getFirst()+"`";
    }
}
