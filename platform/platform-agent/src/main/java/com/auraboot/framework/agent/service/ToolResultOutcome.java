package com.auraboot.framework.agent.service;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.Map;

/** Shared interpretation of the existing tool result contract. */
final class ToolResultOutcome {
    private ToolResultOutcome() {}

    static boolean isSuccess(String result, ObjectMapper mapper) {
        if (result == null || result.isBlank() || result.startsWith("Error")) return false;
        try {
            Object parsed = mapper.readValue(result, Object.class);
            if (parsed == null) return false;
            if (parsed instanceof Map<?, ?> map) {
                if (Boolean.TRUE.equals(map.get("approvalRequired")) || "failed".equals(map.get("status"))
                        || "partial_success".equals(map.get("status"))) return false;
                if (map.get("failedCount") instanceof Number n && n.longValue() > 0) return false;
                if (map.containsKey("success")) return Boolean.TRUE.equals(map.get("success"));
                return map.get("error") == null;
            }
        } catch (JsonProcessingException nonJson) {
            // Plain text remains a supported successful tool response.
        }
        return true;
    }
}
