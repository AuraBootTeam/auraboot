package com.auraboot.framework.rag.service;

import com.auraboot.framework.rag.dto.RetrievalResult;
import com.auraboot.framework.rag.util.CjkBigramSegmenter;
import com.auraboot.framework.aurabot.service.KnowledgeFactGuard;

import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Objects;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** Deterministic applicability checks on already authorized candidates, before top-k truncation. */
public final class KnowledgeScope {
    private static final Pattern TOKEN = Pattern.compile("[A-Z0-9]+(?:,[0-9]{1,5}(?=[-_/]))?(?:[-_./][A-Z0-9]+)*", Pattern.CASE_INSENSITIVE);
    private static final Pattern FACTORY = Pattern.compile("([\\p{IsHan}]{2,8}(?:工厂|厂))");
    private static final Pattern WITHDRAWN = Pattern.compile(
            "(?:作废|失效版|已失效|废止|草稿|未批准|未生效|非现行|status=(?:withdrawn|obsolete|expired|draft)\\b)", Pattern.CASE_INSENSITIVE);
    private static final Pattern REVISION = Pattern.compile("(?i)(?:V|REV)[0-9]+(?:\\.[0-9]+)*");
    private static final Pattern CONTROLLED_LOOKUP = Pattern.compile(
            "替代料|替代品|首查|先查|峰值温度|传送速度|炉温|阻值公差|工艺参数|故障码|报警代码");
    private static final Pattern PROCESS = Pattern.compile("峰值温度|传送速度|炉温|工艺参数|工艺设定");
    private static final Pattern CURRENT = Pattern.compile("现行版|当前有效|已批准|已生效");
    private static final Pattern TRACE = Pattern.compile("追溯|最终客户|发给|收货客户|traceability", Pattern.CASE_INSENSITIVE);
    private final String question;
    private final Set<String> codes;
    private final String factory;
    private final boolean multiple;
    private static final Pattern MACHINE = Pattern.compile("(?<![0-9一二三四五六七八九十])([一二三四五六七八九十]|[0-9]{1,3})号(?:贴片机|贴装机)");
    private static final Pattern WORK_ORDER = Pattern.compile("工单[：:# ]*([A-Z]+[-_]?[0-9]+(?:[-_][A-Z0-9]+)*)", Pattern.CASE_INSENSITIVE);
    private static final Pattern SHIPPING = Pattern.compile("发给|发往|交付给|收货客户");
    private final boolean trace;
    private final ManufacturingTerms terms;
    private final Pattern machine;

    public KnowledgeScope(String query) {
        this(query, null);
    }

    KnowledgeScope(String query, ManufacturingTerms configured) {
        String current = query == null ? "" : query.strip();
        question = current.substring(current.lastIndexOf('\n') + 1).strip();
        codes = codes(question);
        Matcher location = FACTORY.matcher(question);
        factory = location.find() ? location.group(1).replaceFirst("^(?:请问|查询|按照|按|在|查看|根据)", "") : "";
        multiple = question.contains("分别") || question.contains("和") || question.contains("与")
                || question.contains("、") || question.contains("对比");
        int involves=question.indexOf("涉及");
        trace = TRACE.matcher(question).find() || (involves>=0 && question.indexOf("客户",involves+2)>=0);
        terms = configured == null ? ManufacturingTerms.from(question) : configured;
        Matcher numbered = MACHINE.matcher(question);
        if (numbered.find()) {
            String label = numbered.group(1);
            int digit = "零一二三四五六七八九十".indexOf(label);
            int number = digit >= 0 ? digit : Integer.parseInt(label);
            machine = Pattern.compile("(?i)(?<![A-Z0-9])SMT[-_ ]?0*" + Pattern.quote(Integer.toString(number))
                    + "(?![A-Z0-9_-])|(?<![0-9一二三四五六七八九十])" + Pattern.quote(label) + "号(?:贴片机|贴装机)");
        } else {
            machine = null;
        }
    }

    static Set<String> codes(String text) {
        Set<String> result = new LinkedHashSet<>();
        Matcher matcher = TOKEN.matcher(text);
        while (matcher.find()) {
            if (QuantityToken.isMeasure(text,matcher.start(),matcher.end())) continue;
            String token = matcher.group().toUpperCase(Locale.ROOT);
            if (token.chars().anyMatch(Character::isDigit) && token.chars().anyMatch(Character::isLetter)) {
                result.add(token);
            }
        }
        return result;
    }

    static boolean allowTableProjection(String text) {
        return !text.contains("@scope ") && !WITHDRAWN.matcher(text).find();
    }

    boolean parameterRequest() {
        return question.length()<=300 && !trace && factory.isEmpty() && machine==null && !CONTROLLED_LOOKUP.matcher(question).find()
                && !SpecificationTable.subjects(question).isEmpty();
    }

    String parameterPattern() {
        return parameterRequest() ? SpecificationTable.lookupPattern(question) : null;
    }

    List<RetrievalResult> parameterRows(List<RetrievalResult> rows) {
        if (!parameterRequest()) return List.of();
        var eligible=rows.stream().filter(r -> r.getContent()!=null
                && r.getContent().startsWith(SpecificationTable.PREFIX) && applicable(r.getContent())).toList();
        var exact=SpecificationTable.prioritized(question,eligible);
        var pages=PageSpecs.select(question,eligible);
        if (pages.isEmpty()) return exact;
        return java.util.stream.Stream.concat(exact.stream(),pages.stream()).distinct().toList();
    }

    public boolean constrained() {
        return !codes.isEmpty() || !factory.isEmpty() || question.contains("开封前") || question.contains("开封后");
    }

    // The tokenizer accepts only alphanumerics and literal separators. Bind each
    // expression as a parameter; exact identifiers must survive the SQL LIMIT.
    List<String> requiredPatterns() {
        if (multiple || (trace && !shipmentLookup())) return List.of();
        return codes.stream().limit(8)
                .map(id -> "(^|[^A-Za-z0-9_./-]|(^|[^A-Za-z0-9])[-_./])" + id.replace(".", "[.]") + "([^A-Za-z0-9_./-]|[-_./]($|[^A-Za-z0-9])|$)")
                .toList();
    }

    boolean shipmentLookup() {
        return trace && !question.contains("工单") && codes.size() == 1 && !multiple && question.contains("客户");
    }

    String searchText(String query) {
        return terms.expand(parameterRequest() ? EngineeringLexicon.expand(query) : query);
    }

    boolean supportsCell(List<RetrievalResult> rows) {
        return codes.size() == 1 && !shipmentLookup()
                && StructuredPassage.supportsCell(question, codes.iterator().next(), rows);
    }

    boolean supported(String text) {
        return terms.supportedBy(text)
                || (terms.anchors().size() == 1 && terms.coverage(text) == 1 && !codes.isEmpty()
                    && codes(text).containsAll(codes))
                || (shipmentLookup() && codes(text).containsAll(codes)
                && order(text) != null);
    }

    static String order(String text) {
        Matcher m = WORK_ORDER.matcher(text);
        if (!m.find()) return null;
        String order = m.group(1).toUpperCase(Locale.ROOT);
        return m.find() || !codes(text).contains(order) ? null : order;
    }

    boolean matchesDocument(String text) {
        return applicable(text) && codes(text).containsAll(codes);
    }

    private boolean applicable(String text) {
        if (machine != null && !machine.matcher(text).find()) return false;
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

        for (RetrievalResult row : candidates) {
            String text = row.getContent();
            if (text == null || text.startsWith(SpecificationTable.PREFIX) || !applicable(text)) continue;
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

        }
        if (!covered.containsAll(codes)) return List.of();
        if (shipmentLookup() && accepted.size() != 1) return List.of();
        if (shipmentLookup()) {
            RetrievalResult origin = accepted.getFirst();
            String key = order(origin.getContent());
            if (key != null) {
                for (RetrievalResult row : candidates) {
                    String body = row.getContent();
                    if (body != null && row != origin && Objects.equals(origin.getKbPid(), row.getKbPid())
                            && Objects.equals(origin.getIndexReleasePid(), row.getIndexReleasePid())
                            && applicable(body) && body.contains("客户")
                            && (key.equals(order(body)) || (!body.contains("工单") && codes(body).equals(Set.of(key))))) {
                        accepted.add(row);
                    }
                }
            }
        } else if (terms.anchors().size() >= 2) {
            accepted.sort(java.util.Comparator.comparing(row -> !terms.supportedBy(row.getContent())));
        }
        return accepted;
    }

    private static String family(String value) {
        for (int i=0;i<value.length();i++) {
            if (value.charAt(i)>='0' && value.charAt(i)<='9') return value.substring(0,i);
        }
        return value;
    }

    // An identifier alone does not prove that the requested attribute is present.
    private boolean attributeMatch(String text) {
        if (codes.isEmpty() || !KnowledgeFactGuard.sensitive(text)) return false;
        // A shared subject noun is not an attribute. For non-quantitative lookups only
        // a complete table column can justify this shortcut. Otherwise leave the
        // question to concept matching and the guarded response path.
        if (!KnowledgeFactGuard.sensitive(question)) {
            if (!codes(text).containsAll(codes)) return false;
            return text.lines().flatMap(line -> java.util.Arrays.stream(line.split("[|｜；;\\t]")))
                    .map(String::strip).filter(cell -> cell.length() >= 2 && cell.length() <= 32)
                    .anyMatch(cell -> codes(cell).isEmpty() && question.contains(cell));
        }
        Matcher identifiers = TOKEN.matcher(question);
        int end = 0;
        while (identifiers.find()) {
            if (codes.contains(identifiers.group().toUpperCase(Locale.ROOT))) end = identifiers.end();
        }
        String focus = question.substring(end).strip();
        if (focus.length() < 2) focus = question;
        Set<String> grams = new LinkedHashSet<>(CjkBigramSegmenter.tsQueryTerms(focus));
        grams.removeIf(term -> term.length() < 2 || !term.codePoints().allMatch(
                cp -> Character.UnicodeScript.of(cp) == Character.UnicodeScript.HAN));
        grams.retainAll(CjkBigramSegmenter.tsQueryTerms(text));
        return codes(text).containsAll(codes) && (!grams.isEmpty()
                || (!terms.anchors().isEmpty() && terms.coverage(text) == 1));
    }

    /** For exact controlled lookups, display source text without synthesizing values across records. */
    public String sourceExcerpt(List<RetrievalResult> rows) {
        if (parameterRequest()) {
            var projected=PageSpecs.quote(question,rows);
            if (projected!=null) {
                if (!SpecificationTable.matchingRows(question,rows).isEmpty())
                    return "暂未找到唯一的表格依据，请核对来源。";
                return projected;
            }
        }
        String excerpt=selectExcerpt(rows);
        if (excerpt!=null && excerpt.contains("匹配到以下原文") && parameterRequest()
                && (!ParameterAxis.covered(question,excerpt) || missingSubject(excerpt)))
            return "暂未找到与所问参数类型一致的完整依据，请核对原表。";
        return excerpt;
    }

    private boolean missingSubject(String excerpt) {
        var qualifier=Pattern.compile("的([\\p{IsHan}]{2,10})(?:版本|型号|编号|序列号)(?:是多少|是什么|为多少)?[？?]?$").matcher(question);
        if (qualifier.find() && !excerpt.replace(" ","").contains(qualifier.group(1))) return true;
        // A matching cover page or unaligned list of models alone is not evidence for a field.
        if (!excerpt.contains(" · PDF p.") && excerpt.length()>180
                && SpecificationTable.subjects(excerpt).size()>1) {
            var focus=CjkBigramSegmenter.tsQueryTerms(question.replaceAll("分别|多少|是什么|有哪些|系列|型号"," "));
            var terms=focus.stream().filter(s->s.length()>=2 && s.chars().allMatch(Character::isIdeographic))
                    .distinct().toList();
            return !terms.isEmpty() && terms.stream().filter(excerpt::contains).count()<Math.min(2,terms.size());
        }
        return false;
    }

    private String selectExcerpt(List<RetrievalResult> rows) {
        if (rows.isEmpty()) return null;
        if (parameterRequest()) {
            String table = SpecificationTable.quote(question,rows);
            if (table != null) return table;
        }
        if (!shipmentLookup() && factory.isEmpty() && !trace && !CONTROLLED_LOOKUP.matcher(question).find()) {
            String technical = TechnicalPassage.quote(question,rows);
            if (technical != null) return technical;
        }
        if (codes.size() == 1 && !shipmentLookup()) {
            String passage = StructuredPassage.select(question,codes.iterator().next(),rows);
            if (passage != null) return passage;
        }
        if (codes.isEmpty() && !shipmentLookup() && !multiple) {
            String prose = StructuredPassage.prose(question,rows);
            if (prose != null) return prose;
        }
        boolean shipment = shipmentLookup();
        if (shipment) {
            rows = filter(rows);
            if (rows.size() != 2 || order(rows.getLast().getContent()) == null
                    || !SHIPPING.matcher(rows.getLast().getContent()).find()
                    || rows.stream().anyMatch(row -> row.getContent().matches("(?s).*(?:未发|取消|撤销|待发|计划发|拟发|未交付).*"))) {
                return "暂未找到唯一且完整的工单发货依据，请核对批次与客户。";
            }
        } else {
            List<RetrievalResult> matches = rows.stream()
                    .filter(row -> terms.supportedBy(row.getContent()) || attributeMatch(row.getContent())).toList();
            if (matches.size() > 1 && !multiple) return "暂未找到唯一适用的记录，请补充型号、工厂或版次。";
            if (matches.size() == 1) rows = matches;
            else if (codes.isEmpty() || !CONTROLLED_LOOKUP.matcher(question).find()) return null;
        }
        if (rows.size() > 1 && !multiple && !shipment) return "暂未找到唯一适用的记录，请补充型号、工厂或版次。";
        Set<String> covered = new LinkedHashSet<>();
        List<String> quotes = new ArrayList<>();
        boolean differentUnit = false;
        for (RetrievalResult row : rows) {
            String body = row.getContent();
            if (body.startsWith("@scope ")) body = body.substring(body.indexOf('\n') + 1);
            if (body.isBlank() || body.length() > 500 || body.contains("\n") || body.contains("`")) {
                return shipment ? "暂未找到可核验的简短发货记录，请查询业务系统。" : null;
            }
            differentUnit |= KnowledgeFactGuard.unitMismatch(question, body);
            if (question.contains("替代料") && !body.contains("替代料")) {
                return "暂未找到该物料的替代料记录，请核对料号或联系人工客服。";
            }
            covered.addAll(codes(row.getContent()));
            quotes.add("`" + body + "`");
        }
        if (!covered.containsAll(codes)) return null;
        if (differentUnit) {
            return "所问单位与原文不一致，不能直接换算。匹配到以下原文，请人工核对。\n\n" + String.join("\n\n", quotes);
        }
        return "匹配到以下原文，请核对适用条件。\n\n" + String.join("\n\n", quotes);
    }
}
