package com.auraboot.framework.agent.service;

import com.auraboot.framework.meta.dto.CommandExecuteResult;
import java.math.BigDecimal;
import java.util.Map;
import java.util.Objects;

/** Verify after execution. An inconclusive write must not invite an automatic retry. */
final class CommandReceipt {
    private CommandReceipt() {}

    static String failure(String kind, CommandExecuteResult result, Map<String, Object> input,
                          Map<String, Object> persisted) {
        if (result == null) return "Missing command receipt";
        Map<String, Object> data = result.getData();
        if (data != null && Boolean.FALSE.equals(data.get("success"))) return "Command declined";
        if (data != null && data.get("failedCount") instanceof Number n && n.longValue() > 0) {
            return "Batch contains failed items";
        }
        if ("create".equalsIgnoreCase(kind)) {
            String pid = ActionRecorder.commandRecordPid(result);
            if (pid == null || pid.isBlank() || (data.get("recordPid") == null && data.get("pid") == null
                    && !(data.get("record") instanceof Map<?, ?> record && record.get("pid") != null))) {
                return "Missing created record PID";
            }
            if (hasDirectLink(input)) {
                for (String field : input.keySet()) {
                    if (!field.endsWith("_related_model")) continue;
                    String related = field.substring(0, field.length() - 5) + "id";
                    if (!input.containsKey(related)) continue;
                    if (persisted == null || !same(input.get(field), persisted.get(field))
                            || !same(input.get(related), persisted.get(related))) {
                        return "Unverified direct link on created record";
                    }
                }
            }
        }
        if ("update".equalsIgnoreCase(kind)) {
            if (persisted == null || input == null) return "Missing persisted update";
            boolean compared = false;
            for (var entry : input.entrySet()) {
                String key = entry.getKey();
                if ("recordPid".equals(key) || "expectedVersion".equals(key)) continue;
                if (!persisted.containsKey(key) || !same(entry.getValue(), persisted.get(key))) {
                    return "Unverified persisted field: " + key;
                }
                compared = true;
            }
            if (!compared) return "No persisted fields verified";
        }
        return null;
    }

    static boolean hasDirectLink(Map<String, Object> input) {
        if (input == null) return false;
        for (var entry : input.entrySet()) {
            String field = entry.getKey();
            if (field.endsWith("_related_model") && entry.getValue() instanceof String model && !model.isBlank()
                    && input.get(field.substring(0, field.length() - 5) + "id") instanceof String pid && !pid.isBlank()) {
                return true;
            }
        }
        return false;
    }

    private static boolean same(Object expected, Object actual) {
        if (expected instanceof Number a && actual instanceof Number b) {
            return new BigDecimal(a.toString()).compareTo(new BigDecimal(b.toString())) == 0;
        }
        return Objects.equals(expected, actual);
    }
}
