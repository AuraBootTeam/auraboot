package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.require;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.IOException;
import java.math.*;
import java.security.*;
import java.util.*;

/** Trial-local evidence. No source values or dimension keys are returned to the designer. */
final class RepairEvidence {
    private final ObjectMapper json;
    private final MessageDigest digest;
    private final JsonNode measure;
    private final List<Object> values = new ArrayList<>();
    private String firstSheet;

    RepairEvidence(ObjectMapper json, JsonNode measure) {
        this.json = json;
        this.measure = measure;
        try {
            digest = MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    void include(Object value) {
        try {
            digest.update(json.writeValueAsBytes(value));
            digest.update((byte) '\n');
        } catch (IOException invalid) {
            throw new IllegalArgumentException(invalid);
        }
    }

    String finish() {
        return HexFormat.of().formatHex(digest.digest());
    }

    void add(String sheet, String dataset, boolean history, Map<String, Object> row) {
        include(List.of(sheet, dataset, history, row));
        if (history || measure == null || !dataset.equals(measure.path("dataset").asText())) return;
        if (firstSheet == null) firstSheet = sheet;
        if (!sheet.equals(firstSheet)) return;
        String field = measure.path("field").asText();
        require(row.containsKey(field), 422, "NO_EVIDENCE");
        if (row.get(field) != null) values.add(row.get(field));
    }

    // Independent column reduction. Never combine rendered subtotals to compute an average.
    static BigDecimal reduce(String op, List<Object> values) {
        if ("count".equals(op)) return BigDecimal.valueOf(values.size());
        var numbers = values.stream().map(v -> new BigDecimal(v.toString())).toList();
        if ("min".equals(op)) return numbers.stream().min(BigDecimal::compareTo).orElse(null);
        if ("max".equals(op)) return numbers.stream().max(BigDecimal::compareTo).orElse(null);
        var total = numbers.stream().reduce(BigDecimal.ZERO, BigDecimal::add);
        return "avg".equals(op) ? numbers.isEmpty() ? null
                : total.divide(BigDecimal.valueOf(numbers.size()), MathContext.DECIMAL128) : total;
    }

    int groupsChecked;

    void groups(String dataset, List<String> axes, List<Map<String, Object>> rows,
                Map<List<Object>, Map<String, BigDecimal>> groups) {
        if (measure == null || !dataset.equals(measure.path("dataset").asText())) return;
        Map<List<Object>, List<Object>> buckets = new HashMap<>();
        for (var row : rows) {
            var key = axes.stream().map(row::get).toList();
            var bucket = buckets.computeIfAbsent(key, k -> new ArrayList<>());
            var value = row.get(measure.path("field").asText());
            if (value != null) bucket.add(value);
        }
        for (var group : groups.entrySet()) {
            verify(group.getValue(), buckets.getOrDefault(group.getKey(), List.of()));
            groupsChecked++;
        }
    }

    void verify(Map<String, BigDecimal> totals) {
        verify(totals, values);
    }

    private void verify(Map<String, BigDecimal> totals, List<Object> values) {
        if (measure == null) return;
        String id = measure.path("id").asText();
        var expected = reduce(measure.path("op").asText(), values);
        var actual = totals.get(id);
        require(totals.containsKey(id) && (expected == null ? actual == null
                : actual != null && actual.compareTo(expected) == 0), 422, "CHECK_FAILED");
    }
}
