package com.auraboot.framework.meta.util;

import com.auraboot.framework.common.util.JsonUtil;
import com.auraboot.framework.common.constant.ResponseCode;
import com.auraboot.framework.exception.BusinessException;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.auraboot.framework.meta.dto.FieldDefinition;
import com.auraboot.framework.meta.dto.ModelDefinition;

import java.util.*;

/**
 * Helper for JSONB virtual field operations.
 * Handles merging virtual fields into host JSONB columns (write path)
 * and extracting virtual fields from JSONB columns (read path).
 */
public class JsonbFieldHelper {

    /** Multiple native attachments are structured JSON; scalar file identifiers remain strings. */
    public static boolean isMultipleFile(FieldDefinition field) {
        return field != null && "file".equalsIgnoreCase(field.getDataType())
                && field.getExtraProps() != null
                && Boolean.TRUE.equals(field.getExtraProps().get("multiple"));
    }

    // The native multi-file field is stored as a JSON array. Validate both
    // encoded read-back values and structured writes before PostgreSQL binding.
    private static void validateAttachments(FieldDefinition field, Map<String, Object> values) {
        if (!isMultipleFile(field) || field.isJsonbVirtual()) return;
        Object value = values.containsKey(field.getCode()) ? values.get(field.getCode())
                : field.getColumnName() == null ? null : values.get(field.getColumnName());
        if (value == null || value instanceof Collection<?> || value.getClass().isArray()) return;
        if (value instanceof String text) {
            try {
                if (JsonUtil.getObjectMapper().reader().with(DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
                        .readTree(text).isArray()) return;
            } catch (JsonProcessingException invalid) {
                throw invalidAttachments(field);
            }
        }
        throw invalidAttachments(field);
    }

    private static BusinessException invalidAttachments(FieldDefinition field) {
        return new BusinessException(ResponseCode.BadParam, "Expected an attachment array for " + field.getCode());
    }

    /**
     * Merge JSONB virtual field values into their host JSONB columns.
     * Called during INSERT/UPDATE to convert frontend field-level data into column-level data.
     *
     * Input:  { "subject": "Call", "call_duration": 30, "call_direction": "outbound" }
     * Output: { "subject": "Call", "ext": {"duration": 30, "direction": "outbound"} }
     */
    @SuppressWarnings("unchecked")
    public static Map<String, Object> mergeJsonbFields(ModelDefinition model, Map<String, Object> data) {
        if (model.getFields() == null || data == null) return new LinkedHashMap<>(data != null ? data : Map.of());

        // Collect JSONB virtual fields grouped by host column
        Map<String, List<FieldDefinition>> hostToVirtualFields = new LinkedHashMap<>();
        Set<String> virtualFieldCodes = new HashSet<>();
        for (FieldDefinition field : model.getFields()) {
            validateAttachments(field, data);
            if (field.isJsonbVirtual()) {
                hostToVirtualFields
                        .computeIfAbsent(field.getJsonbColumn(), k -> new ArrayList<>())
                        .add(field);
                virtualFieldCodes.add(field.getCode());
            }
        }

        // No JSONB virtual fields — return as-is
        if (hostToVirtualFields.isEmpty()) {
            return new LinkedHashMap<>(data);
        }

        Map<String, Object> result = new LinkedHashMap<>();
        // Map to accumulate JSONB objects per host column
        Map<String, Map<String, Object>> jsonbAccumulators = new LinkedHashMap<>();

        // Initialize accumulators with existing host column data (if provided)
        for (String hostColumn : hostToVirtualFields.keySet()) {
            Map<String, Object> existing = new LinkedHashMap<>();
            Object hostValue = data.get(hostColumn);
            if (hostValue instanceof Map) {
                existing.putAll((Map<String, Object>) hostValue);
            }
            jsonbAccumulators.put(hostColumn, existing);
        }

        // Process each data entry
        for (Map.Entry<String, Object> entry : data.entrySet()) {
            String key = entry.getKey();
            if (virtualFieldCodes.contains(key)) {
                // Find the virtual field definition to get host column and path
                for (FieldDefinition field : model.getFields()) {
                    if (field.isJsonbVirtual() && key.equals(field.getCode())) {
                        jsonbAccumulators.get(field.getJsonbColumn())
                                .put(field.getJsonbPath(), entry.getValue());
                        break;
                    }
                }
            } else if (!hostToVirtualFields.containsKey(key)) {
                // Regular field — pass through (skip host column keys already handled via accumulators)
                result.put(key, entry.getValue());
            }
        }

        // Merge accumulated JSONB objects into result
        for (Map.Entry<String, Map<String, Object>> acc : jsonbAccumulators.entrySet()) {
            if (!acc.getValue().isEmpty()) {
                result.put(acc.getKey(), acc.getValue());
            }
        }

        return result;
    }

    /**
     * For UPDATE operations: merge new JSONB virtual field values with existing record data.
     * Reads the current JSONB column value from the existing record and merges new values in.
     * This preserves unmodified keys in the JSONB column.
     *
     * @param model         the model definition
     * @param updateData    the new field values being updated
     * @param existingRecord the current record from database (with JSONB fields already extracted)
     * @return merged column data ready for SQL UPDATE
     */
    @SuppressWarnings("unchecked")
    public static Map<String, Object> mergeJsonbFieldsForUpdate(
            ModelDefinition model, Map<String, Object> updateData, Map<String, Object> existingRecord) {
        if (model.getFields() == null || updateData == null) return new LinkedHashMap<>(updateData != null ? updateData : Map.of());

        // Collect JSONB virtual fields grouped by host column
        Map<String, List<FieldDefinition>> hostToVirtualFields = new LinkedHashMap<>();
        Set<String> virtualFieldCodes = new HashSet<>();
        for (FieldDefinition field : model.getFields()) {
            validateAttachments(field, updateData);
            if (field.isJsonbVirtual()) {
                hostToVirtualFields
                        .computeIfAbsent(field.getJsonbColumn(), k -> new ArrayList<>())
                        .add(field);
                virtualFieldCodes.add(field.getCode());
            }
        }

        if (hostToVirtualFields.isEmpty()) {
            return new LinkedHashMap<>(updateData);
        }

        // Check if any virtual fields are being updated
        boolean hasVirtualFieldUpdate = updateData.keySet().stream().anyMatch(virtualFieldCodes::contains);
        if (!hasVirtualFieldUpdate) {
            return new LinkedHashMap<>(updateData);
        }

        Map<String, Object> result = new LinkedHashMap<>();
        Map<String, Map<String, Object>> jsonbAccumulators = new LinkedHashMap<>();

        // Initialize accumulators from EXISTING record's virtual fields (to preserve unmodified keys)
        for (Map.Entry<String, List<FieldDefinition>> entry : hostToVirtualFields.entrySet()) {
            Map<String, Object> existing = new LinkedHashMap<>();
            for (FieldDefinition vf : entry.getValue()) {
                Object existingValue = existingRecord != null ? existingRecord.get(vf.getCode()) : null;
                if (existingValue != null) {
                    existing.put(vf.getJsonbPath(), existingValue);
                }
            }
            jsonbAccumulators.put(entry.getKey(), existing);
        }

        // Apply new values (overwrite existing keys, add new keys)
        for (Map.Entry<String, Object> entry : updateData.entrySet()) {
            String key = entry.getKey();
            if (virtualFieldCodes.contains(key)) {
                for (FieldDefinition field : model.getFields()) {
                    if (field.isJsonbVirtual() && key.equals(field.getCode())) {
                        jsonbAccumulators.get(field.getJsonbColumn())
                                .put(field.getJsonbPath(), entry.getValue());
                        break;
                    }
                }
            } else if (!hostToVirtualFields.containsKey(key)) {
                result.put(key, entry.getValue());
            }
        }

        // Merge accumulated JSONB objects into result
        for (Map.Entry<String, Map<String, Object>> acc : jsonbAccumulators.entrySet()) {
            if (!acc.getValue().isEmpty()) {
                result.put(acc.getKey(), acc.getValue());
            }
        }

        return result;
    }

    /**
     * Collect the set of JSONB host column names from a model definition.
     */
    public static Set<String> getJsonbHostColumns(ModelDefinition model) {
        if (model.getFields() == null) return Set.of();
        Set<String> hostColumns = new LinkedHashSet<>();
        for (FieldDefinition field : model.getFields()) {
            String dt = field.getDataType();
            if (("jsonb".equalsIgnoreCase(dt) || "json".equalsIgnoreCase(dt) || isMultipleFile(field)) && !field.isJsonbVirtual()) {
                hostColumns.add(field.getColumnName());
            }
        }
        return hostColumns;
    }

    /**
     * Serialize a Map to a JSONB-compatible string for PostgreSQL.
     */
    public static String toJsonString(Object value) {
        if (value == null) return null;
        if (value instanceof String) return (String) value;
        return JsonUtil.toJson(value);
    }

    /**
     * Return whether a JSON/JSONB field value should be converted to JSON text
     * before binding into SQL. Strings are treated as already-encoded JSON.
     */
    public static boolean shouldSerializeJsonValue(Object value) {
        return value instanceof Map<?, ?>
                || value instanceof Collection<?>
                || (value != null && value.getClass().isArray());
    }

    /**
     * Read-shape contract: a {@code json}/{@code jsonb} dynamic field leaves the
     * platform as a plain <b>JSON string</b> — never as the driver's raw
     * {@code org.postgresql.util.PGobject}.
     *
     * <p>The dynamic read paths use a generic no-type-handler query, so the PG
     * driver hands back a {@code PGobject} for jsonb columns. Consumers written
     * against the string shape ({@code String.valueOf(...)} + parse — the
     * dominant idiom across plugins) survived that only by accident of
     * {@code PGobject.toString()}, while {@code (String)} casts threw
     * {@code ClassCastException} and {@code instanceof}-branch parsers silently
     * dropped values (2026-07-21 quote quick-lane outage: every BOM row was
     * filtered out and nothing was priced, with no error anywhere). REST callers
     * saw the serialized wrapper {@code {"type":"jsonb","value":"..."}} instead
     * of the field value.
     *
     * <p>JSON string is the pinned target because it is the one shape every
     * surveyed consumer accepts, and it matches the platform's own entity-level
     * convention ({@code JsonbStringTypeHandler} returns {@code obj.toString()}).
     *
     * <p>Mutates the given records in place. Values that are already strings
     * (or parsed structures handed back by non-physical model executors) are
     * serialized/kept as JSON text; {@code null} stays {@code null}.
     */
    public static void normalizeJsonReadValues(ModelDefinition model, List<Map<String, Object>> records) {
        if (model == null || records == null || records.isEmpty() || model.getFields() == null) return;
        List<String[]> jsonKeys = jsonReadKeys(model);
        if (jsonKeys.isEmpty()) return;
        for (Map<String, Object> record : records) {
            normalizeRecord(jsonKeys, record);
        }
    }

    /** Single-record variant of {@link #normalizeJsonReadValues(ModelDefinition, List)}. */
    public static void normalizeJsonReadValues(ModelDefinition model, Map<String, Object> record) {
        if (model == null || record == null || model.getFields() == null) return;
        normalizeRecord(jsonReadKeys(model), record);
    }

    /** [columnName, code] pairs for every non-virtual JSON-backed field, including native files. */
    private static List<String[]> jsonReadKeys(ModelDefinition model) {
        List<String[]> keys = new ArrayList<>();
        for (FieldDefinition field : model.getFields()) {
            String dt = field.getDataType();
            if (("jsonb".equalsIgnoreCase(dt) || "json".equalsIgnoreCase(dt) || isMultipleFile(field)) && !field.isJsonbVirtual()) {
                keys.add(new String[]{field.getColumnName(), field.getCode()});
            }
        }
        return keys;
    }

    private static void normalizeRecord(List<String[]> jsonKeys, Map<String, Object> record) {
        if (record == null) return;
        for (String[] pair : jsonKeys) {
            for (String key : pair) {
                if (key == null || !record.containsKey(key)) continue;
                Object value = record.get(key);
                Object normalized = toJsonReadShape(value);
                if (normalized != value) {
                    record.put(key, normalized);
                }
            }
        }
    }

    /**
     * Normalize one json-field value to the JSON-string read shape.
     * {@code PGobject.toString()} returns its {@code getValue()} — the JSON text —
     * but is matched by class name so this helper stays driver-agnostic.
     */
    private static Object toJsonReadShape(Object value) {
        if (value == null || value instanceof String) return value;
        if ("org.postgresql.util.PGobject".equals(value.getClass().getName())) {
            return value.toString();
        }
        if (shouldSerializeJsonValue(value)) {
            return JsonUtil.toJson(value);
        }
        return value;
    }
}
