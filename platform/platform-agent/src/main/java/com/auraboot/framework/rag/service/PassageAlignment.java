package com.auraboot.framework.rag.service;

import com.auraboot.framework.aurabot.service.KnowledgeFactGuard;
import com.auraboot.framework.rag.util.CjkBigramSegmenter;
import java.math.BigDecimal;
import java.util.*;
import java.util.regex.Pattern;

/** Locate an evidence span, never authorize a generated answer based on similarity. */
final class PassageAlignment {
    private PassageAlignment() {}
    private static final Pattern TOKEN = Pattern.compile(
            "(?i)[a-z][a-z0-9_]*(?:[-.][a-z0-9_]+)*|[+-]?[0-9]+(?:[.][0-9]+)?");
    private static final Pattern CODE = Pattern.compile("[a-z][a-z0-9_-]*[0-9][a-z0-9_-]*");
    private static final Pattern END = Pattern.compile("[。！？.!?]$");
    private static final Pattern LIST = Pattern.compile("(?m)^\\s*[0-9]{1,2}[.)、]\\s+");
    private static final Pattern NUMERIC = Pattern.compile("[+-]?[0-9]+(?:[.][0-9]+)?");

    private static Set<String> tokens(String s) {
        Set<String> words = new HashSet<>();
        var matcher = TOKEN.matcher(LIST.matcher(s).replaceAll(""));
        while (matcher.find()) {
            String word = matcher.group().toLowerCase(Locale.ROOT);
            if (NUMERIC.matcher(word).matches()) {
                if (word.length()>30) return new HashSet<>(Set.of("<oversize>"));
                words.add(new BigDecimal(word).stripTrailingZeros().toPlainString());
            } else if (word.length()>=2) words.add(word);
        }
        return words;
    }

    private static Set<String> terms(String s) {
        Set<String> terms = new HashSet<>(CjkBigramSegmenter.tsQueryTerms(s));
        terms.removeIf(t -> t.length()<2 || t.chars().allMatch(Character::isDigit));
        terms.addAll(tokens(s));
        return terms;
    }

    private static int overlap(Set<String> left, Set<String> right) {
        return (int) left.stream().filter(right::contains).count();
    }

    static Optional<String> locate(String question, String answer, List<String> sources) {
        var query = terms(question);
        var required = tokens(question);
        if (required.contains("<oversize>")) return Optional.empty();
        required.removeIf(s -> !CODE.matcher(s).matches() && !NUMERIC.matcher(s).matches());
        var claim = terms(answer);
        var bindings = tokens(answer);
        bindings.removeIf(s -> !CODE.matcher(s).matches() && !NUMERIC.matcher(s).matches());
        if (query.size()<3 || claim.size()<3 || bindings.size()>24) return Optional.empty();
        var scores = new HashMap<String,Integer>();
        for (String raw : sources) {
            if (raw.length()>8000 || raw.contains("\t") || raw.contains("`") || raw.startsWith("@scope ")
                    || !raw.contains("\n")) continue;
            String[] parts = raw.split("\\n\\s*\\n");
            if (parts.length>100) continue;
            for (int i=0;i<parts.length;i++) {
                String span = RelatedConditions.complete(parts,i);
                if (span.length()<12 || span.length()>650 || !END.matcher(span).find()
                        || KnowledgeFactGuard.unitMismatch(question,span)) continue;
                var words = terms(span);
                if (!words.containsAll(required)) continue;
                int q = overlap(query,words);
                int a = overlap(claim,words);
                int shared = overlap(bindings,words);
                if (q<3 || a<3) continue;
                boolean anchored = shared>0 && bindings.size()==shared;
                if (!anchored && (q<query.size()*0.5 || a<claim.size()*0.45)) continue;
                if (anchored && (q<query.size()*0.22 || a<Math.min(8,claim.size()*0.32))) continue;
                if (bindings.isEmpty() && words.stream().filter(claim::contains).filter(w -> !query.contains(w)).count()<2)
                    continue;
                scores.put(span, q*3 + Math.min(a,20) + 2*shared);
            }
        }
        var best = scores.entrySet().stream().sorted(Map.Entry.<String,Integer>comparingByValue().reversed())
                .limit(2).toList();
        if (best.isEmpty() || (best.size()==2 && best.getFirst().getValue()-best.getLast().getValue()<3))
            return Optional.empty();
        String span = best.getFirst().getKey();
        if (!tokens(span).containsAll(bindings)) return Optional.empty();
        return Optional.of(span);
    }
}
