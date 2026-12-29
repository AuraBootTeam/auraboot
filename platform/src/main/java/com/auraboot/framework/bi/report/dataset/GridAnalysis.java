package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.dataset.DatasetValues.*;

import com.fasterxml.jackson.databind.JsonNode;

import io.swagger.v3.oas.annotations.media.Schema;

import java.math.BigDecimal;
import java.util.*;

/** One bounded live projection. Only fields explicitly exposed by the author leave the server. */
public final class GridAnalysis {
    public record Query(
            int sheet,
            List<String> path,
            String minimum,
            String maximum,
            boolean details,
            int page) {}

    public record Tab(int index, String label, String trigger) {}

    @Schema(name = "GridAnalysisGroup")
    public record Group(List<String> path, long count, String total) {}

    @Schema(name = "GridAnalysisResult")
    public record Result(
            List<String> labels,
            List<List<String>> options,
            List<Group> groups,
            long count,
            String total,
            List<String> columns,
            List<List<String>> rows,
            int page,
            List<String> ancestors) {}

    private final List<String> levels, details;
    private final List<List<String>> levelsOptions = new ArrayList<>();
    private final List<Set<String>> choices = new ArrayList<>();
    private final List<String> path;
    private final String amount;
    private final BigDecimal min, max;
    private final Map<List<String>, Bucket> groups = new LinkedHashMap<>();
    private final Map<String, String> labels = new HashMap<>();
    private final List<List<String>> rows = new ArrayList<>();
    private final List<Bucket> ancestors = new ArrayList<>();
    private final Bucket root = new Bucket();
    private final Query query;
    private int chars;
    private final boolean exporting;

    private static final class Bucket {
        long count;
        BigDecimal sum = BigDecimal.ZERO;

        void add(BigDecimal value) {
            count++;
            if (value != null) sum = sum.add(value);
        }
    }

    static BigDecimal limit(String value) {
        if (value == null || value.isBlank()) return null;
        check(value.matches("-?[0-9]{1,38}([.][0-9]{1,18})?"), "ANALYSIS_RANGE");
        return new BigDecimal(value);
    }

    GridAnalysis(JsonNode ds, JsonNode spec, Query q) {
        this(ds, spec, q, false);
    }

    GridAnalysis(JsonNode ds, JsonNode spec, Query q, boolean exporting) {
        this.exporting = exporting;
        query = q;
        check(!exporting || (q.details() && q.page() == 0), "ANALYSIS_EXPORT");
        levels = names(spec.path("levels"), null);
        details = names(spec.path("details"), null);
        amount = spec.path("amount").asText(null);
        path = q.path() == null ? List.of() : q.path();
        check(path.size() <= levels.size() && q.page() >= 0 && q.page() < 2000, "ANALYSIS_PATH");
        for (int i = 0; i < path.size(); i++) ancestors.add(new Bucket());
        check(!q.details() || !details.isEmpty(), "DETAIL_DISABLED");
        min = limit(q.minimum());
        max = limit(q.maximum());
        check(
                (min == null && max == null)
                        || amount != null
                                && (min == null || max == null || min.compareTo(max) <= 0),
                "ANALYSIS_RANGE");
        for (var f : ds.path("fields")) labels.put(f.path("id").asText(), f.path("label").asText());
        for (String key : levels)
            choices.add(new TreeSet<>(Comparator.nullsLast(Comparator.naturalOrder())));
    }

    private String text(Object value) {
        String s =
                value instanceof BigDecimal d ? d.toPlainString() : Objects.toString(value, null);
        check(s == null || s.length() <= 2000, "ANALYSIS_VALUE");
        return s;
    }

    private void charge(String s) {
        chars += s == null ? 1 : s.length();
        check(chars <= 1000000, "ANALYSIS_LIMIT");
    }

    void accept(Map<String, Object> row) {
        BigDecimal v =
                amount == null
                        ? BigDecimal.ONE
                        : row.get(amount) == null
                                ? null
                                : new BigDecimal(row.get(amount).toString());
        if (min != null && (v == null || min.compareTo(v) > 0)
                || max != null && (v == null || max.compareTo(v) < 0)) return;
        List<String> keys = new ArrayList<>();
        for (int i = 0; i < levels.size(); i++) {
            String value = text(row.get(levels.get(i)));
            if (choices.get(i).add(value)) {
                check(choices.get(i).size() <= 1000, "ANALYSIS_LIMIT");
                charge(value);
            }
            if (i < path.size()) {
                ancestors.get(i).add(v);
                if (!Objects.equals(path.get(i), value)) return;
            }
            keys.add(value);
        }
        if (query.details() && (exporting || root.count / 25 == query.page())) {
            check(!exporting || root.count < 10000, "ANALYSIS_LIMIT");
            var line = details.stream().map(k -> text(row.get(k))).toList();
            line.forEach(this::charge);
            rows.add(line);
        }
        root.add(v);
        for (int i = path.size() + 1; i <= keys.size(); i++) {
            var prefix = keys.subList(0, i);
            groups.computeIfAbsent(
                            prefix,
                            k -> {
                                check(groups.size() < 2000, "ANALYSIS_LIMIT");
                                k.forEach(this::charge);
                                return new Bucket();
                            })
                    .add(v);
        }
    }

    Result result() {
        for (int i = 0; i < choices.size(); i++) {
            levelsOptions.add(new ArrayList<>(choices.get(i)));
            if (i < path.size()) check(choices.get(i).contains(path.get(i)), "ANALYSIS_PATH");
        }
        var items =
                groups.entrySet().stream()
                        .map(
                                e ->
                                        new Group(
                                                e.getKey(),
                                                e.getValue().count,
                                                e.getValue().sum.toPlainString()))
                        .toList();
        return new Result(
                levels.stream().map(labels::get).toList(),
                levelsOptions,
                items,
                root.count,
                root.sum.toPlainString(),
                details.stream().map(labels::get).toList(),
                rows,
                query.page(),
                ancestors.stream().map(b -> b.sum.toPlainString()).toList());
    }
}
