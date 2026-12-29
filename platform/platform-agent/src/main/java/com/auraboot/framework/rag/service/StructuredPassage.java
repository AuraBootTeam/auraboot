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

    /** Require a clear lead and multiple lexical anchors before quoting a prose block. */
    static String prose(String question, List<RetrievalResult> hits) {
        var terms = new HashSet<>(CjkBigramSegmenter.tsQueryTerms(question));
        terms.removeIf(s -> s.length() < 2);
        if (terms.size() < 4) return null;
        var scores = new HashMap<String,Integer>();
        for (var hit : hits) {
            String raw = hit.getContent();
            if (raw.startsWith("@scope ") || raw.contains("\t") || !raw.contains("\n")) continue;
            String[] parts = raw.split("\\n\\s*\\n");
            for (int i=0; i<parts.length; i++) {
                String block = RelatedConditions.complete(parts,i);
                if (block.length() > 650 || block.length() < 12 || block.contains("`")
                        || !block.matches("(?s).*[。！？.!?]$")) continue;
                var present = new HashSet<>(CjkBigramSegmenter.tsQueryTerms(block));
                present.retainAll(terms);
                scores.put(block,present.size());
            }
        }
        var best = scores.entrySet().stream().sorted(Map.Entry.<String,Integer>comparingByValue().reversed())
                .limit(2).toList();
        if (best.isEmpty() || best.getFirst().getValue() < Math.max(4,terms.size()*0.55)
                || (best.size()>1 && best.getFirst().getValue()-best.getLast().getValue()<2)) return null;
        String block = best.getFirst().getKey();
        if (KnowledgeFactGuard.unitMismatch(question,block)) return null;
        return "匹配到以下原文，请核对适用条件。\n\n`"+block+"`";
    }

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
            } else if (content.contains("\n") && !content.contains("\t")) {
                String body = !content.startsWith("@scope ") ? content : content.substring(content.indexOf('\n')+1);
                Set<String> focus = new HashSet<>(CjkBigramSegmenter.tsQueryTerms(question));
                focus.removeIf(s -> s.length()<2 || !s.codePoints().allMatch(cp->Character.UnicodeScript.of(cp)==Character.UnicodeScript.HAN));
                String[] parts = body.split("\\n\\s*\\n");
                for (int i = 0; i < parts.length; i++) {
                    String part = parts[i];
                    if (!KnowledgeScope.codes(part).contains(id) || part.length()>500 || part.isBlank()) continue;
                    if (focus.stream().noneMatch(part::contains)) continue;
                    matches.add(RelatedConditions.complete(parts, i));
                }
            } else if (rows.size() == 1 && content.length() <= 500 && !content.contains("\n")
                    && !content.contains("\t") && KnowledgeScope.codes(content).equals(Set.of(id))
                    && KnowledgeFactGuard.singleRequestedMeasure(question, content)) {
                // Keep the entire record, including any restrictions following the quantity.
                matches.add(content);
            }
        }
        if (matches.isEmpty()) return null;
        // Rank competing prose by the requested attribute, never break a spreadsheet tie.
        if (matches.size()>1 && matches.stream().noneMatch(s -> s.startsWith("# Sheet:"))) {
            var attributes = new HashSet<>(CjkBigramSegmenter.tsQueryTerms(question));
            attributes.removeIf(t -> t.length()<2 || t.equalsIgnoreCase(id));
            var ranked = matches.stream().map(block -> {
                var overlap = new HashSet<>(CjkBigramSegmenter.tsQueryTerms(block));
                overlap.retainAll(attributes);
                return Map.entry(block,overlap.size());
            }).sorted(Map.Entry.<String,Integer>comparingByValue().reversed()).toList();
            if (ranked.getFirst().getValue()>=3 && ranked.getFirst().getValue()-ranked.get(1).getValue()>=2) {
                matches.retainAll(Set.of(ranked.getFirst().getKey()));
            }
        }
        if (matches.size()!=1 || matches.getFirst().contains("`") || matches.getFirst().length()>700) return UNCERTAIN;
        if (KnowledgeFactGuard.unitMismatch(question, matches.getFirst())) return UNCERTAIN;
        return "匹配到以下原文，请核对适用条件。\n\n`"+matches.getFirst()+"`";
    }
}
