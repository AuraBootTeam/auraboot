package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.meta.dto.ModelDefinition;
import java.util.*;

/** A hint may only remove entries from the host SELECT. Never interpolate client tokens. */
record PhysicalListProjection(List<String> select, Set<String> output) {
    private static final Set<String> REQUIRED = Set.of("id", "pid", "tenant_id", "created_by", "updated_by",
            "deleted_flag", "row_version", "updated_at");

    static PhysicalListProjection plan(ModelDefinition model, List<String> original, String hint) {
        if (hint == null || hint.isBlank() || hint.length() > 2048 || model.getFields() == null
                || !model.getTableName().matches("mt_[a-z0-9_]+")) return null;
        Set<String> wanted = new HashSet<>(Arrays.asList(hint.split(",", -1)));
        if (wanted.size() > 128 || wanted.stream().anyMatch(k -> !k.matches("[a-zA-Z_][a-zA-Z0-9_]{0,127}")))
            return null;
        Set<String> output = new HashSet<>(Set.of("pid", "row_version", "updated_at"));
        for (var field : model.getFields()) {
            if (field.isTransientField()) continue;
            if (field.isJsonbVirtual() || field.isComputedReadonly() || field.getColumnName() == null
                    || !field.getColumnName().equals(field.getCode())) return null;
            if (wanted.remove(field.getCode())) output.add(field.getCode());
        }
        wanted.removeAll(output);
        if (!wanted.isEmpty()) return null;
        var select = original.stream().filter(k -> REQUIRED.contains(k) || output.contains(k)
                || k.contains(" AS __ab_auth_")).toList();
        if (original.contains("*") || select.size() == original.size()) return null;
        return new PhysicalListProjection(select, output);
    }

    List<Map<String,Object>> trim(List<Map<String,Object>> rows) {
        List<Map<String,Object>> result = new ArrayList<>(rows.size());
        for (var row : rows) {
            var kept = new LinkedHashMap<>(row);
            kept.keySet().retainAll(output);
            result.add(kept);
        }
        return result;
    }
}
