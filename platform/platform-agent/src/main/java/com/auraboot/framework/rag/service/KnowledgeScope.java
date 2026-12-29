package com.auraboot.framework.rag.service;

import com.auraboot.framework.rag.dto.RetrievalResult;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Deterministic applicability checks on already authorized candidates, before top-k truncation. */
public final class KnowledgeScope {
    private static final Pattern TOKEN = Pattern.compile("[A-Z0-9]+(?:[-_./][A-Z0-9]+)*", Pattern.CASE_INSENSITIVE);
    private static final Pattern FACTORY = Pattern.compile("([\\p{IsHan}]{2,8}(?:工厂|厂))");
    private static final Pattern WITHDRAWN = Pattern.compile(
            "(?:作废|失效版|已失效|废止|草稿|未批准|未生效|非现行|status=(?:withdrawn|obsolete|expired|draft)\\b)", Pattern.CASE_INSENSITIVE);
    private static final Pattern REVISION = Pattern.compile("(?i)(?:V|REV)[0-9]+(?:\\.[0-9]+)*");
    private static final Pattern CONTROLLED_LOOKUP = Pattern.compile(
            "替代料|替代品|首查|先查|峰值温度|传送速度|炉温|阻值公差|工艺参数|故障码|报警代码");
    private static final Pattern PROCESS = Pattern.compile("峰值温度|传送速度|炉温|工艺参数|工艺设定");
    private static final Pattern CURRENT = Pattern.compile("现行版|当前有效|已批准|已生效");
    private static final Pattern TRACE = Pattern.compile("追溯|最终客户|发给|涉及.*客户|traceability", Pattern.CASE_INSENSITIVE);
    private final String question;
    private final Set<String> codes;
    private final String factory;
    private final boolean multiple;
    private final boolean trace;

    public KnowledgeScope(String query) {
        String current = query == null ? "" : query.strip();
        question = current.substring(current.lastIndexOf('\n') + 1).strip();
        codes = codes(question);
        Matcher location = FACTORY.matcher(question);
        factory = location.find() ? location.group(1).replaceFirst("^(?:请问|查询|按照|按|在|查看|根据)", "") : "";
        multiple = question.contains("分别") || question.contains("和") || question.contains("与")
                || question.contains("、") || question.contains("对比");
        trace = TRACE.matcher(question).find();
    }

    private static Set<String> codes(String text) {
        Set<String> result = new LinkedHashSet<>();
        Matcher matcher = TOKEN.matcher(text.toUpperCase(Locale.ROOT));
        while (matcher.find()) {
            String token = matcher.group();
            if (token.chars().anyMatch(Character::isDigit) && token.chars().anyMatch(Character::isLetter)) {
                result.add(token);
            }
        }
        return result;
    }

    public boolean constrained() {
        return !codes.isEmpty() || !factory.isEmpty() || question.contains("开封前") || question.contains("开封后");
    }

    // The tokenizer accepts only alphanumerics and literal separators. Bind each
    // expression as a parameter; exact identifiers must survive the SQL LIMIT.
    List<String> requiredPatterns() {
        if (trace || multiple) return List.of();
        return codes.stream().limit(8)
                .map(id -> "(^|[^A-Za-z0-9_./-]|(^|[^A-Za-z0-9])[-_./])" + id.replace(".", "[.]") + "([^A-Za-z0-9_./-]|[-_./]($|[^A-Za-z0-9])|$)")
                .toList();
    }

    boolean matchesDocument(String text) {
        return applicable(text) && codes(text).containsAll(codes);
    }

    private boolean applicable(String text) {
        if (WITHDRAWN.matcher(text).find()) return false;
        if (!factory.isEmpty() && !text.contains(factory)) return false;
        if (question.contains("开封前") && !text.contains("开封前")) return false;
        if (question.contains("开封后") && !text.contains("开封后")) return false;
        if (question.contains("采购单价") && !text.contains("采购单价")) return false;
        if (text.startsWith("@scope ")) {
            Set<String> fields = new LinkedHashSet<>();
            String header = text.lines().findFirst().orElseThrow();
            for (String field : header.substring(7).split(";")) {
                String[] pair = field.strip().split("=", 2);
                if (pair.length != 2 || pair[1].isBlank()) return false;
                if (!fields.add(pair[0].strip())) return false;
                String value = pair[1].strip();
                switch (pair[0].strip()) {
                    case "factory", "product", "equipment" -> {
                        Set<String> required = codes(value);
                        boolean matches = required.isEmpty() ? question.contains(value) : codes.containsAll(required);
                        if (!matches) {
                            return false;
                        }
                    }
                    case "revision" -> {
                        for (String code : codes) {
                            if (REVISION.matcher(code).matches() && !code.equalsIgnoreCase(value)) return false;
                        }
                    }
                    case "status" -> {
                        if (!"active".equalsIgnoreCase(value)) return false;
                    }
                    default -> { return false; }
                }
            }
            return fields.contains("status");
        }
        if (PROCESS.matcher(question).find() && !CURRENT.matcher(text).find()) return false;
        return true;
    }

    public List<RetrievalResult> filter(List<RetrievalResult> candidates) {
        List<RetrievalResult> accepted = new ArrayList<>();
        Set<String> covered = new LinkedHashSet<>();
        Set<String> linked = new LinkedHashSet<>();
        for (RetrievalResult row : candidates) {
            String text = row.getContent();
            if (text == null || !applicable(text)) continue;
            if (codes.isEmpty()) {
                accepted.add(row);
                continue;
            }
            Set<String> found = codes(text);
            if (!found.containsAll(codes)) {
                if (!multiple || codes.stream().noneMatch(found::contains)) continue;
                // Shared keys (e.g. the alarm code) must match on every compared machine.
                if (codes.stream().anyMatch(key -> !found.contains(key) && codes.stream()
                        .noneMatch(other -> found.contains(other) && family(key).equals(family(other))))) continue;
            }
            accepted.add(row);
            covered.addAll(found);
            if (trace) linked.addAll(found);
        }
        if (!covered.containsAll(codes)) return List.of();
        if (trace && !codes.isEmpty()) {
            linked.removeAll(codes);
            linked.removeIf(key -> REVISION.matcher(key).matches());
            for (RetrievalResult row : candidates) {
                if (row.getContent() != null && !accepted.contains(row) && applicable(row.getContent())
                        && codes(row.getContent()).stream().anyMatch(linked::contains)) accepted.add(row);
            }
        }
        return accepted;
    }

    private static String family(String value) {
        return value.replaceFirst("[0-9].*$", "");
    }

    /** For exact controlled lookups, display source text without synthesizing values across records. */
    public String sourceExcerpt(List<RetrievalResult> rows) {
        if (codes.isEmpty() || !CONTROLLED_LOOKUP.matcher(question).find() || rows.isEmpty()) return null;
        if (rows.size() > 1 && !multiple) return "暂未找到唯一适用的记录，请补充型号、工厂或版次。";
        Set<String> covered = new LinkedHashSet<>();
        List<String> quotes = new ArrayList<>();
        for (RetrievalResult row : rows) {
            String body = row.getContent();
            if (body.startsWith("@scope ")) body = body.substring(body.indexOf('\n') + 1);
            if (body.isBlank() || body.length() > 500 || body.contains("\n") || body.contains("`")) return null;
            if (question.contains("替代料") && !body.contains("替代料")) {
                return "暂未找到该物料的替代料记录，请核对料号或联系人工客服。";
            }
            covered.addAll(codes(row.getContent()));
            quotes.add("`" + body + "`");
        }
        if (!covered.containsAll(codes)) return null;
        return "匹配到以下原文，请核对适用条件。\n\n" + String.join("\n\n", quotes);
    }
}
