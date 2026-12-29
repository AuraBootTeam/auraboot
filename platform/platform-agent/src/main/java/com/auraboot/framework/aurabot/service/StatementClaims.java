package com.auraboot.framework.aurabot.service;

import java.util.*;
import java.util.regex.Pattern;

/** Check intact assertions within a single record. Keep the subject, unit and comparator on each value. */
final class StatementClaims {
    private StatementClaims() {}
    private static final Pattern CLAUSE = Pattern.compile("[。；;\\n]+");
    private static final Pattern ASSERTION = Pattern.compile(
            "^([\\p{IsHan}A-Za-z0-9_ -]{2,48}?)(?:的)?(?:为|是|等于|[:：])([≤≥<>±]?[-+]?\\d+(?:[.]\\d+)?(?:[a-zA-Z℃%]+|[\\p{IsHan}]{1,4}))$");
    private static final Pattern RESTRICTED = Pattern.compile(
            "仅|当|但|若|如|除|限于|不得|不可|不应|不许|不适用|禁止|否则|条件|例外|后才|之前|之后|未|须|方可|允许|正常时|异常时|时[，,]|下[，,]|"
                    + "(?i:\\b(if|except|unless|only|never|not|before|after|when|must)\\b)");

    static boolean supported(String answer, String body) {
        if (body.length()>8000 || answer.length()>1200 || RESTRICTED.matcher(body).find()) return false;
        String[] assertions = CLAUSE.split(answer.strip());
        if (assertions.length==0 || assertions.length>10) return false;
        Set<String> originals = new HashSet<>();
        Map<String,Set<String>> values = new HashMap<>();
        for (String line : CLAUSE.split(body)) {
            String normalized = StatementEquivalence.canonical(line);
            originals.add(normalized);
            var m = ASSERTION.matcher(normalized);
            if (m.matches()) values.computeIfAbsent(m.group(1), k -> new HashSet<>()).add(m.group(2));
        }
        for (String assertion : assertions) {
            String normalized = StatementEquivalence.canonical(assertion);
            if (normalized.length()<4 || normalized.endsWith("？") || normalized.endsWith("?")) return false;
            var m = ASSERTION.matcher(normalized);
            if (m.matches()) {
                var bindings = values.get(m.group(1));
                if (bindings==null || !bindings.equals(Set.of(m.group(2)))) return false;
            } else if (assertions.length > 1 || !originals.contains(normalized)) return false;
        }
        return true;
    }
}
