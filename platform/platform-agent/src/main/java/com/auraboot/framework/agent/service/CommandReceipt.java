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

    private static boolean same(Object expected, Object actual) {
        if (expected instanceof Number a && actual instanceof Number b) {
            return new BigDecimal(a.toString()).compareTo(new BigDecimal(b.toString())) == 0;
        }
        return Objects.equals(expected, actual);
    }
}
