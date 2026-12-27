package com.auraboot.framework.agent.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;

class ToolInputContractTest {
    @Test
    void dictionaryLabelCannotReplaceTheStoredCode() {
        var mapper = new ObjectMapper();
        Map<String, Object> schema = Map.of("type", "object", "properties",
                Map.of("activity", Map.of("type", "string", "enum", List.of("call", "meeting"))));
        assertThat(ToolInputContract.validate(schema, Map.of("activity", "电话跟进"), mapper)).isNotNull();
        assertThat(ToolInputContract.validate(schema, Map.of("activity", "call"), mapper)).isNull();
    }

    @Test
    void validatesRequiredTypesAndRejectsRemoteReferences() {
        var mapper = new ObjectMapper();
        Map<String, Object> schema = Map.of("type", "object", "required", List.of("pid"),
                "properties", Map.of("pid", Map.of("type", "string", "pattern", "\\S")));
        assertThat(ToolInputContract.validate(schema, Map.of(), mapper)).contains("required");
        assertThat(ToolInputContract.validate(schema, Map.of("pid", 4), mapper)).contains("type");
        assertThat(ToolInputContract.validate(schema, Map.of("pid", " "), mapper)).contains("pattern");
        assertThat(ToolInputContract.validate(schema, Map.of("pid", "x"), mapper)).isNull();
        assertThat(ToolInputContract.validate(Map.of("$ref", "https://invalid.example/test"), Map.of(), mapper))
                .isNotNull();
    }
}
