package com.auraboot.framework.rag.service;

import com.auraboot.framework.aurabot.service.KnowledgeFactGuard;
import com.auraboot.framework.rag.dto.RetrievalResult;
import com.auraboot.framework.rag.util.CjkBigramSegmenter;
import java.util.*;
import java.util.regex.Pattern;

/** Rank complete lines of a technical manual, keeping adjoining restrictions in the same quotation. */
final class TechnicalPassage {
    private TechnicalPassage() {}
    private static final Pattern ENTITY = Pattern.compile(
            "[A-Za-z][A-Za-z0-9_]*(?:[.-][A-Za-z0-9_]+)*|[+-]?\\d+(?:\\.\\d+)?(?:\\s*(?:[a-zA-ZµμΩΩ℃%]+))?");
    private static final Pattern VALUE = Pattern.compile(
            "\\d+(?:[.]\\d+)?\\s*(?:[a-zA-ZµμΩΩ℃%]+|[毫厘微千]?米|秒|分钟|小时|天|次|个|件)");
    private static final Pattern FOLLOW = Pattern.compile(
            "^(?:但|除|若|如果|否则|注意|仅|只有|此时|例外|限制|然而|上述|该|其|同时|因此|且|还需|反之|不得|禁止|不应|不能|当|(?i:if |unless |except |however |only ))");
    private static final Pattern LEAD = Pattern.compile("^(?:前提|适用|条件|若|如果|仅当|只有|必须先|注意|例外|限制)|[：:]$");
    private static final Pattern END = Pattern.compile("[。！？!?]$|(?<!\\d)[.]$");

    private static Set<String> entities(String text) {
        Set<String> result = new HashSet<>();
        var matcher = ENTITY.matcher(text);
        while (matcher.find()) {
            String token = matcher.group().replaceAll("\\s","").replace('µ','μ').replace('Ω','Ω');
            result.add(Character.isLetter(token.charAt(0)) ? token.toLowerCase(Locale.ROOT) : token);
        }
        return result;
    }

    private static Set<String> anchors(String text) {
        var terms = new HashSet<>(CjkBigramSegmenter.tsQueryTerms(text));
        terms.removeIf(t -> t.length()<2 || !t.chars().allMatch(Character::isIdeographic));
        return terms;
    }

    // Count informative Chinese bigrams on the same line, excluding boilerplate and product IDs.
    static double lineCoverage(String question,String text) {
        if (text.length()>8000 || !text.contains("\n")) return 0;
        var focus=anchors(question.replaceAll("是多少|是多少个|什么|请问|分别|哪些|多少|哪个"," "));
        if (focus.size()<2) return 0;
        return text.lines().limit(100).mapToDouble(line -> {
            var shared=anchors(line);
            shared.retainAll(focus);
            return shared.size()<2 ? 0 : (double)shared.size()/focus.size();
        }).max().orElse(0);
    }

    static String quote(String question, List<RetrievalResult> rows) {
        if (question.length()>300 || rows.stream().map(RetrievalResult::getContent)
                .anyMatch(s -> s.startsWith("@scope ") || s.contains("\t") || s.startsWith("# Sheet:"))) return null;
        var query = anchors(question);
        var ids = entities(question);
        if (query.size()<3 || ids.size()>10) return null;
        Map<String,Integer> scores = new HashMap<>();
        for (var row : rows) {
            String raw = row.getContent();
            if (raw.length()>8000 || !raw.contains("\n") || raw.contains("`")) continue;
            var lines = raw.lines().toList();
            if (lines.size()>100 || lines.stream().anyMatch(l -> l.startsWith("|"))) continue;
            int title = -1;
            for (int i=0;i<lines.size();i++) {
                String line = lines.get(i).strip();
                if (line.startsWith("# ")) title = i;
                if (line.startsWith("#") || line.length()<12 || !END.matcher(line).find() || !entities(line).containsAll(ids)) continue;
                if (!VALUE.matcher(line).find() && ids.isEmpty() && !KnowledgeFactGuard.sensitive(line)) continue;
                if (KnowledgeFactGuard.quantitative(question) && !VALUE.matcher(line).find()) continue;
                var shared = anchors(line);
                shared.retainAll(query);
                if (shared.size()<Math.max(ids.isEmpty()?4:3,query.size()*0.45)) continue;
                int start=i, end=i;
                while (start>0 && (FOLLOW.matcher(lines.get(start).strip()).find()
                        || LEAD.matcher(lines.get(start-1).strip()).find())) start--;
                while (end+1<lines.size() && (FOLLOW.matcher(lines.get(end+1).strip()).find()
                        || LEAD.matcher(lines.get(end).strip()).find())) end++;
                if (title>=0) start = Math.min(title,start);
                String block = String.join("\n",lines.subList(start,end+1)).strip();
                if (block.length()>600 || !END.matcher(block).find() || KnowledgeFactGuard.unitMismatch(question,line)
                        || !raw.contains(block)) continue;
                scores.merge(block,shared.size(),Math::max);
            }
        }
        var ranked = scores.entrySet().stream().sorted(Map.Entry.<String,Integer>comparingByValue().reversed()).limit(2).toList();
        if (ranked.isEmpty() || ranked.size()>1 && ranked.getFirst().getValue()-ranked.getLast().getValue()<2) return null;
        return "匹配到以下原文，请核对适用条件。\n\n`"+ranked.getFirst().getKey()+"`";
    }
}
