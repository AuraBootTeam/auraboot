package com.auraboot.framework.plugin.dto.imports;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;

import java.util.Map;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNotNull;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * DR-20260715-A-006: {@code concurrencyKey} / {@code lockTimeoutMs} are read at runtime
 * (LoadPhase / CommandExecutorImpl via {@code config.get(...)}), but were never declared
 * on {@link CommandDefinitionDTO}. Jackson dropped them into {@code unknownFields} and
 * {@code getConsolidatedExecutionConfig()} — which only merges declared fields — never
 * surfaced them, so a plugin's declared concurrency lock silently did nothing.
 */
class CommandDefinitionDTOTest {

    private final ObjectMapper mapper = new ObjectMapper();

    @Test
    void retainsAuthoringMetadataAcrossSnapshotRoundTrip() throws Exception {
        var source = mapper.readTree("""
                {"code":"crm:update","agent_hint":"Update","precondition_description":"Record exists",
                 "idempotent":true,"reversible":false}
                """);
        var dto = mapper.treeToValue(source, CommandDefinitionDTO.class);
        var snapshot = mapper.readTree(mapper.writeValueAsString(dto));
        for (var key : source.properties()) {
            assertEquals(key.getValue(), snapshot.get(key.getKey()));
        }
    }

    @Test
    void formalExecutionSchemaAcceptsOnlyBooleanCachePolicy() throws Exception {
        var manifest = mapper.readTree(java.nio.file.Files.readString(
                java.nio.file.Path.of("../plugins/schemas/plugin-manifest.schema.json")));
        var schema = com.networknt.schema.JsonSchemaFactory.getInstance(com.networknt.schema.SpecVersion.VersionFlag.V7)
                .getSchema(manifest.at("/$defs/commandDefinition/properties/executionConfig"));
        for (String value : java.util.List.of("true", "false"))
            assertTrue(schema.validate(mapper.readTree("{\"cacheResult\":" + value + "}")).isEmpty());
        for (String value : java.util.List.of("\"false\"", "null", "0", "{}", "[]"))
            assertFalse(schema.validate(mapper.readTree("{\"cacheResult\":" + value + "}")).isEmpty());
    }

    @Test
    void resultCachePolicySurvivesTypedImportAndStoredJson() throws Exception {
        for (boolean cache : new boolean[]{false, true}) {
            var dto = mapper.readValue("{\"code\":\"fixture:query\",\"type\":\"query\","
                    + "\"executionConfig\":{\"cacheResult\":" + cache + "}}", CommandDefinitionDTO.class);
            var stored = mapper.readTree(mapper.writeValueAsString(dto.getConsolidatedExecutionConfig()));
            assertEquals(cache, stored.get("cacheResult").booleanValue());
            assertEquals("query", stored.get("type").textValue());
        }
        assertFalse(mapper.readValue("{\"type\":\"query\"}", CommandDefinitionDTO.class)
                .getConsolidatedExecutionConfig().containsKey("cacheResult"));
    }

    @Test
    void resultCachePolicyRejectsJacksonScalarCoercion() {
        for (String invalid : java.util.List.of("\"false\"", "\"true\"", "0", "1", "null", "{}", "[]"))
            org.junit.jupiter.api.Assertions.assertThrows(com.fasterxml.jackson.core.JsonProcessingException.class,
                    () -> mapper.readValue("{\"type\":\"query\",\"executionConfig\":{\"cacheResult\":"
                            + invalid + "}}", CommandDefinitionDTO.class));
    }

    @Test
    void crudDefaultSurvivesPluginImportWithoutChangingCommandExecutionType() throws Exception {
        var dto = mapper.readValue("""
                {"code":"wd:update_leave_request","type":"update","crudDefault":true}
                """, CommandDefinitionDTO.class);
        assertEquals(Boolean.TRUE, dto.getConsolidatedExecutionConfig().get("crudDefault"));
        assertEquals("update", dto.getConsolidatedExecutionConfig().get("type"));
        assertTrue(dto.getUnknownFields() == null || dto.getUnknownFields().isEmpty());
        dto.setCrudDefault(false);
        assertEquals(Boolean.FALSE, dto.getConsolidatedExecutionConfig().get("crudDefault"));
    }


    @Test
    void currentStatePolicySurvivesDslImportWithItsStateBoundaries() throws Exception {
        var dto = mapper.readValue("""
                {"code":"bom:cancel_task","type":"state_transition",
                 "stateField":"bom_task_status","fromStates":["pending","parsing"],
                 "toState":"cancelled","executionConfig":{"options":{
                   "targetVersionPolicy":"current_state"}}}
                """, CommandDefinitionDTO.class);
        var config = dto.getConsolidatedExecutionConfig();
        assertEquals("current_state", ((Map<?, ?>) config.get("options")).get("targetVersionPolicy"));
        assertEquals("state_transition", config.get("type"));
        assertEquals(java.util.List.of("pending", "parsing"), config.get("fromStates"));
        assertEquals("cancelled", config.get("toState"));
    }


    @Test
    void concurrencyFields_parseIntoDeclaredFields_notUnknownFields() throws Exception {
        String json = """
            {
              "code": "so:approve",
              "type": "state_transition",
              "concurrencyKey": "so:${payload.sl_so_code}",
              "lockTimeoutMs": 8000
            }
            """;

        CommandDefinitionDTO dto = mapper.readValue(json, CommandDefinitionDTO.class);

        // Parsed into the declared fields...
        assertEquals("so:${payload.sl_so_code}", dto.getConcurrencyKey());
        assertEquals(8000L, dto.getLockTimeoutMs());
        // ...and therefore NOT swallowed into unknownFields.
        Map<String, Object> unknown = dto.getUnknownFields();
        if (unknown != null) {
            assertFalse(unknown.containsKey("concurrencyKey"),
                    "concurrencyKey must be a declared field, not an unknown one");
            assertFalse(unknown.containsKey("lockTimeoutMs"),
                    "lockTimeoutMs must be a declared field, not an unknown one");
        }
    }

    @Test
    void consolidatedExecutionConfig_carriesConcurrencyKeys_soRuntimeCanReadThem() throws Exception {
        String json = """
            {
              "code": "so:approve",
              "type": "state_transition",
              "concurrencyKey": "so:${payload.sl_so_code}",
              "lockTimeoutMs": 8000
            }
            """;

        Map<String, Object> config = mapper.readValue(json, CommandDefinitionDTO.class)
                .getConsolidatedExecutionConfig();

        assertNotNull(config);
        // These are the exact keys LoadPhase / CommandExecutorImpl read via config.get(...).
        assertEquals("so:${payload.sl_so_code}", config.get("concurrencyKey"));
        assertEquals(8000L, config.get("lockTimeoutMs"));
    }

    @Test
    void consolidatedExecutionConfig_omitsConcurrencyKeys_whenUnset() throws Exception {
        String json = "{\"code\": \"so:approve\", \"type\": \"update\"}";
        Map<String, Object> config = mapper.readValue(json, CommandDefinitionDTO.class)
                .getConsolidatedExecutionConfig();

        assertNotNull(config);
        assertTrue(config.containsKey("type"));
        // Absent keys are not injected (runtime distinguishes "no lock" from a lock).
        assertNull(config.get("concurrencyKey"));
        assertNull(config.get("lockTimeoutMs"));
    }
}
