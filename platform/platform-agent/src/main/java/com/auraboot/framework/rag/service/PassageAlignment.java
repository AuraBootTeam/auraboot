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
    private static final Pattern END = Pattern.compile("[。！？.!?][）)”]?$");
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

    private static final Pattern SETTING=Pattern.compile("(?<![A-Za-z0-9_])[A-Za-z][A-Za-z0-9]{1,128}_[A-Za-z0-9_]{2,42}(?![A-Za-z0-9_])");

    /** Return a complete, uniquely documented assignment, including its unit and adjacent warnings. */
    private static Optional<String> documentedSetting(String question,String answer,List<String> sources) {
        var keys=SETTING.matcher(question).results().map(m->m.group()).distinct().limit(2).toList();
        if (keys.size()!=1 || !answer.contains(keys.getFirst()) || sources.size()>8) return Optional.empty();
        var assignment=Pattern.compile("^"+Pattern.quote(keys.getFirst())+" *[:=] *([+-]?[0-9]+(?:[.][0-9]+)?)(?![0-9.])");
        Set<String> values=new HashSet<>(),complete=new HashSet<>();
        for (String source:sources) {
            if (source.length()>4000 || source.contains("\t") || source.contains("`") || source.startsWith("@scope ")) continue;
            String[] parts=source.split("\\n\\s*\\n");
            if (parts.length>100) continue;
            for(int i=0;i<parts.length;i++) {
                var match=assignment.matcher(parts[i].strip());
                if (!match.find()) continue;
                values.add(match.group(1));
                String span=RelatedConditions.complete(parts,i);
                if (span.length()>match.end()+8 && span.length()<=600 && END.matcher(span).find()
                        && !KnowledgeFactGuard.unitMismatch(question,span)
                        && Pattern.compile("(?<![0-9.+-])"+Pattern.quote(match.group(1))+"(?![0-9.])").matcher(answer).find())
                    complete.add(span);
            }
        }
        return values.size()==1 && complete.size()==1?Optional.of(complete.iterator().next()):Optional.empty();
    }

    static Optional<String> locate(String question, String answer, List<String> sources) {
        var setting=documentedSetting(question,answer,sources);
        if (setting.isPresent()) return setting;
        var query = terms(question);
        var required = tokens(question);
        if (required.contains("<oversize>")) return Optional.empty();
        required.removeIf(s -> !CODE.matcher(s).matches() && !NUMERIC.matcher(s).matches());
        var claim = terms(answer);
        var bindings = tokens(answer);
        bindings.removeIf(s -> !CODE.matcher(s).matches() && !NUMERIC.matcher(s).matches());
        if (query.size()<3 || claim.size()<3 || bindings.size()>24) return Optional.empty();
        // Prefer a unique verbatim paragraph over a similarity tie between overlapping chunks.
        // Return the complete surrounding qualification, never the isolated model string.
        if (answer.strip().length()>=18 && END.matcher(answer.strip()).find() && sources.size()<=8
                && overlap(query,claim)>=3 && !KnowledgeFactGuard.unitMismatch(question,answer)) {
            Set<String> passages=new LinkedHashSet<>();
            for (String source:sources) {
                if (source.length()>8000 || source.contains("\t") || source.contains("`") || source.contains("@scope ")) continue;
                String[] parts=source.split("\\n\\s*\\n");
                if (parts.length>100) continue;
                for (int i=0;i<parts.length;i++) if (answer.strip().equals(parts[i].strip())) {
                    String span=RelatedConditions.complete(parts,i);
                    if (span.length()<=650 && END.matcher(span).find() && terms(span).containsAll(required)
                            && !KnowledgeFactGuard.unitMismatch(question,span)) passages.add(span);
                }
            }
            if (passages.size()==1) return Optional.of(passages.iterator().next());
            if (passages.size()>1) return Optional.empty();
        }
        var scores = new HashMap<String,Integer>();
        for (String raw : sources) {
            if (raw.length()>8000 || raw.contains("\t") || raw.contains("`") || raw.startsWith("@scope ")
                    || !raw.contains("\n")) continue;
            String[] parts = raw.split("\\n\\s*\\n");
            if (parts.length>100) continue;
            for (int i=0;i<parts.length;i++) {
                String span = RelatedConditions.complete(parts,i);
                if (i>0 && parts[i-1].strip().endsWith("：") && parts[i-1].length()<150
                        && !span.contains(parts[i-1].strip())) span=parts[i-1].strip()+"\n\n"+span;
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
        if (best.isEmpty()) return contextWindow(question,sources,query,claim,required,bindings);
        if (best.size()==2 && best.getFirst().getValue()-best.getLast().getValue()<3)
            return Optional.empty();
        String span = best.getFirst().getKey();
        if (!tokens(span).containsAll(bindings)) return Optional.empty();
        return Optional.of(span);
    }

    /** Recover the original paragraph, including adjacent qualifiers. Never promote a paraphrase. */
    private static Optional<String> contextWindow(String question,List<String> sources,Set<String> query,
                                                   Set<String> claim,Set<String> required,Set<String> bindings) {
        if (sources.size()>8 || query.size()<5 || claim.size()<4) return Optional.empty();
        Map<String,Integer> scores=new HashMap<>();
        for (String text:sources) {
            if (text.length()>1600 || text.contains("\t") || text.contains("`") || text.contains("@scope ")
                    || text.startsWith("# Specification:") || !text.contains("\n")) continue;
            // Manuals frequently put one complete instruction per line. Never split wrapped
            // clauses or labels from their continuation.
            String[] parts=text.split("(?<=[。！？])\\n+|\\n\\s*\\n");
            if (parts.length>30) continue;
            for (int i=0;i<parts.length;i++) {
                String span=RelatedConditions.complete(parts,i);
                if (span.length()<18 || span.length()>540 || !END.matcher(span).find()
                        || KnowledgeFactGuard.unitMismatch(question,span)) continue;
                var words=terms(span);
                if (!words.containsAll(required) || !words.containsAll(bindings)) continue;
                int q=overlap(query,words),a=overlap(claim,words);
                long distinct=claim.stream().filter(w->!query.contains(w) && words.contains(w)).count();
                // A pair of distinct bound measurements and a common noun can locate an
                // abbreviated example. Never allow less lexical context for a lone number.
                boolean measured=bindings.size()>=2 && q>=2 && distinct>=3 && a>=5;
                boolean closeQuote=a>=8 && distinct>=5 && a*2>=claim.size() && q>=3;
                if ((!measured && !closeQuote && (q<3 || q*4<query.size()))
                        || a<4 || distinct<2 || a*4<claim.size()) continue;
                if (bindings.isEmpty() && (q<4 || distinct<3)) continue;
                scores.put(span,3*q+a);
            }
        }
        var best=scores.entrySet().stream().sorted(Map.Entry.<String,Integer>comparingByValue().reversed()).limit(2).toList();
        return best.isEmpty() || best.size()==2 && best.getFirst().getValue()-best.getLast().getValue()<4
                ? Optional.empty():Optional.of(best.getFirst().getKey());
    }
}
