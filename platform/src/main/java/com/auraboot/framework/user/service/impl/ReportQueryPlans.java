package com.auraboot.framework.user.service.impl;

import com.auraboot.framework.common.constant.ResponseCode;
import com.auraboot.framework.exception.BusinessException;
import com.fasterxml.jackson.databind.JsonNode;

import java.nio.charset.StandardCharsets;
import java.util.*;

/** Versioned, per-publication snapshots of user-editable inputs only. No executable rules. */
final class ReportQueryPlans {
    private ReportQueryPlans() {}

    static boolean managed(String key) {
        return key != null && key.startsWith("report.plans.");
    }

    static void validate(String key, JsonNode next, JsonNode current) {
        check(key.matches("report[.]plans[.][A-Za-z0-9_-]{1,48}[.][0-9]{1,16}[.][0-9]{1,16}"));
        check(
                next != null
                        && next.isObject()
                        && next.size() == 2
                        && next.path("version").isInt()
                        && next.path("version").intValue() > 0);
        if (next.get("version").intValue()
                != (current == null ? 1 : 1L + current.path("version").asLong())) throw conflict();
        var items = next.path("items");
        check(items.isArray() && items.size() <= 20);
        var names = new HashSet<String>();
        for (var item : items) {
            var name = item.path("name").asText("");
            check(
                    item.isObject()
                            && item.size() == 3
                            && item.path("name").isTextual()
                            && !name.isBlank()
                            && name.equals(name.strip())
                            && name.length() <= 32
                            && names.add(name)
                            && item.path("pinned").isBoolean());
            var values = item.path("values");
            check(values.isObject() && values.size() <= 256);
            values.fields()
                    .forEachRemaining(
                            e -> {
                                check(
                                        e.getKey().matches("[A-Za-z][A-Za-z0-9_]{0,63}")
                                                && !Set.of("constructor", "prototype")
                                                        .contains(e.getKey()));
                                var v = e.getValue();
                                if (v.isArray()) {
                                    check(v.size() <= 100);
                                    v.forEach(
                                            x ->
                                                    check(
                                                            x.isTextual()
                                                                    && x.textValue().length()
                                                                            <= 512));
                                } else if (v.isObject()) {
                                    check(v.size() == 2);
                                    for (String field : List.of("start", "end"))
                                        check(
                                                v.path(field).isTextual()
                                                        && v.path(field)
                                                                .asText()
                                                                .matches(
                                                                        "[0-9]{4}-[0-9]{2}-[0-9]{2}"));
                                } else check(v.isTextual() && v.textValue().length() <= 2000);
                            });
        }
        check(next.toString().getBytes(StandardCharsets.UTF_8).length <= 131072);
    }

    static BusinessException conflict() {
        return new BusinessException(ResponseCode.BadParam, "REPORT_QUERY_CONFLICT");
    }

    private static void check(boolean valid) {
        if (!valid) throw new BusinessException(ResponseCode.BadParam, "REPORT_QUERY_INVALID");
    }
}
