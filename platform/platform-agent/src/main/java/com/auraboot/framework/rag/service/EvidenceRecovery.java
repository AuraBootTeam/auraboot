package com.auraboot.framework.rag.service;

import com.auraboot.framework.aurabot.service.KnowledgeFactGuard;
import com.auraboot.framework.rag.util.CjkBigramSegmenter;

import java.util.*;
import java.util.regex.Pattern;

/** Return only verbatim evidence when generated prose fails validation. Never upgrade the raw answer. */
public final class EvidenceRecovery {
    private EvidenceRecovery() {}

    private static final Pattern ABSTAIN = Pattern.compile(
            "未找到|无法|不确定|没有提供|抱歉|没有明确|未提及|未说明|暂无|(?i:cannot|sorry|insufficient|not found)");
    private static final Pattern NUMBER = Pattern.compile("(?<![A-Za-z0-9.])[-+]?\\d+(?:\\.\\d+)?(?![0-9.])");
    private static final Pattern BOUNDARY = Pattern.compile("[。？！.!?]$");

    private static Set<String> terms(String text) {
        var words = new HashSet<>(CjkBigramSegmenter.tsQueryTerms(text));
        words.removeIf(s -> s.length()<2);
        return words;
    }

    private static Set<String> numbers(String text) {
        var values = new HashSet<String>();
        NUMBER.matcher(text).results().forEach(m -> values.add(m.group().replaceFirst("(\\.\\d*?)0+$","$1").replaceFirst("\\.$","")));
        return values;
    }

    public static Optional<String> find(String question, String answer, List<String> sources) {
        if (answer == null || answer.length()<6 || answer.length()>1500 || ABSTAIN.matcher(answer).find()
                || question.contains("\n")) return Optional.empty();
        var anchors = terms(question);
        var claims = terms(answer);
        if (anchors.size()<4 || claims.size()<4) return Optional.empty();
        var values = numbers(answer);
        var identifiers = KnowledgeScope.codes(question);
        var scores = new HashMap<String,Integer>();
        for (String raw : sources) {
            if (raw.startsWith("@scope ") || raw.contains("\t") || raw.contains("`")
                    || raw.length()>8000 || !raw.contains("\n")) continue;
            String[] parts = raw.split("\\n\\s*\\n");
            for (int i=0;i<parts.length;i++) {
                String block = RelatedConditions.complete(parts,i);
                if (block.length()<12 || block.length()>650 || !BOUNDARY.matcher(block).find()
                        || !KnowledgeScope.codes(block).containsAll(identifiers)
                        || KnowledgeFactGuard.unitMismatch(question,block)) continue;
                var words = terms(block);
                var common = new HashSet<>(words);
                common.retainAll(anchors);
                if (common.size()<Math.max(3,anchors.size()*(values.isEmpty() ? 0.50 : 0.30))) continue;
                words.retainAll(claims);
                if (words.size()<Math.max(4,claims.size()*0.36)) continue;
                var novel = new HashSet<>(words);
                novel.removeAll(anchors);
                if (novel.size()<2 && values.isEmpty()) continue;
                // A shared number alone is insufficient. Competing passages still count against the margin.
                scores.put(block,common.size()*2+words.size());
            }
        }
        var ranked = scores.entrySet().stream().sorted(Map.Entry.<String,Integer>comparingByValue().reversed())
                .limit(2).toList();
        if (ranked.isEmpty() || (ranked.size()>1 && ranked.getFirst().getValue()-ranked.getLast().getValue()<3))
            return Optional.empty();
        String best = ranked.getFirst().getKey();
        if (!numbers(best).containsAll(values)) return Optional.empty();
        return Optional.of("生成回答未通过校验，以下仅展示匹配的原文，请核对适用条件。\n\n`"+best+"`");
    }
}
