package com.auraboot.framework.agent.provider;

import static org.assertj.core.api.Assertions.assertThat;
import com.auraboot.framework.agent.service.DeclaredAgentToolResolver;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.Map;
import java.util.List;
import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.anyMap;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.test.util.ReflectionTestUtils;

class DslListFilterContractTest {
    @Test
    void targetedCustomAndUpdateMergePidWithExplicitBusinessFields() {
        var provider = Mockito.mock(DslToolProvider.class, Mockito.CALLS_REAL_METHODS);
        var schema = Map.of("type", "object", "properties", Map.of("amount", Map.of("type", "number")),
                "required", List.of("amount"));
        for (var type : List.of("custom", "update")) {
            var result = provider.buildCommandParameterSchema(1L, "lead", schema, Map.of(
                    "type", type, "preconditions", List.of(Map.of("field", "status"))));
            assertThat(result.get("required")).isEqualTo(List.of("amount", "recordPid"));
        }
        assertThat(provider.buildCommandParameterSchema(1L, "lead", schema, Map.of("type", "create")))
                .isEqualTo(schema);
    }

    @Test
    void inferredCreateFieldsRespectServerDefaultsWithoutRelaxingExplicitContracts() {
        var provider = Mockito.mock(DslToolProvider.class, Mockito.CALLS_REAL_METHODS);
        var mapper = Mockito.mock(DynamicDataMapper.class);
        Mockito.when(mapper.selectByQuery(anyString(), anyMap())).thenReturn(List.of(
                Map.of("code", "subject", "data_type", "string", "editable", true, "required", true),
                Map.of("code", "date", "data_type", "datetime", "editable", true, "required", true)));
        ReflectionTestUtils.setField(provider, "dynamicDataMapper", mapper);
        Map<String, Object> config = Map.of("type", "create", "inputFields", List.of("subject", "date"),
                "autoSetFields", Map.of("date", Map.of("strategy", "current_datetime", "preserveInput", true)));
        var inferred = provider.buildCommandParameterSchema(1L, "activity", Map.of(), config);
        assertThat(inferred.get("required")).isEqualTo(List.of("subject"));
        var explicit = Map.of("type", "object", "properties", Map.of("date", Map.of("type", "string")),
                "required", List.of("date"));
        assertThat(provider.buildCommandParameterSchema(1L, "activity", explicit, config)).isEqualTo(explicit);
    }

    @Test
    void metadataFailureCannotYieldAnUnconstrainedWrite() {
        var mapper = Mockito.mock(DynamicDataMapper.class);
        var provider = new DslToolProvider(null, null, null, mapper, new ObjectMapper(), null);
        Mockito.when(mapper.selectByQuery(anyString(), anyMap())).thenThrow(new IllegalStateException("unavailable"));
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> provider.buildCommandParameterSchema(1L, "activity",
                Map.of(), Map.of("type", "create", "inputFields", List.of("type"))))
                .isInstanceOf(IllegalStateException.class).hasMessageContaining("Cannot infer command fields");
    }

    @Test
    void inferredCommandsUseCodesAndReferenceTargetsWithoutInferringPartialDictionaries() {
        var mapper = Mockito.mock(DynamicDataMapper.class);
        var json = new ObjectMapper();
        var provider = new DslToolProvider(null, null, null, mapper, json, null);
        Mockito.when(mapper.selectByQuery(anyString(), anyMap())).thenReturn(List.of(
                Map.of("code", "type", "data_type", "enum", "choices", Map.of("call", "电话")),
                Map.of("code", "large", "data_type", "enum"),
                Map.of("code", "contact", "data_type", "reference", "target_ref", Map.of("targetEntity", "contact_common"))));
        var inferred = provider.buildCommandParameterSchema(1L, "activity", Map.of(),
                Map.of("type", "create", "inputFields", List.of("type", "large", "contact")));
        var fields = json.valueToTree(inferred).path("properties");
        assertThat(fields.path("type").path("enum")).isEqualTo(json.valueToTree(List.of("call")));
        assertThat(fields.path("type").path("description").asText()).contains("电话");
        assertThat(fields.path("large").has("enum")).isFalse();
        assertThat(fields.path("contact").path("description").asText()).contains("contact_common");
    }

    @Test
    void discoveredAndDeclaredListsExplainTheActualQueryConditionFields() {
        ObjectMapper json = new ObjectMapper();
        for (Class<?> type : new Class<?>[]{DslToolProvider.class, DeclaredAgentToolResolver.class}) {
            Object provider = Mockito.mock(type, Mockito.CALLS_REAL_METHODS);
            DynamicDataMapper mapper = Mockito.mock(DynamicDataMapper.class);
            Mockito.when(mapper.selectByQuery(anyString(), anyMap())).thenReturn(List.of(
                    Map.of("code", "tpm_ts_project_id", "data_type", "reference"),
                    Map.of("code", "tpm_ts_title", "data_type", "text")));
            ReflectionTestUtils.setField(provider, "dynamicDataMapper", mapper);
            Map<String, Object> schema = ReflectionTestUtils.invokeMethod(provider, "listParameterSchema", 42L, "tpm_task");
            var item = json.valueToTree(schema).path("properties").path("filters").path("items").path("properties");
            assertThat(item.path("fieldName").path("type").asText()).isEqualTo("string");
            assertThat(item.path("operator").path("enum").toString()).contains("EQ", "IS_NULL", "BETWEEN");
            assertThat(item.has("subConditions")).isTrue();
            assertThat(item.has("values")).isTrue();
            assertThat(item.has("field")).isFalse();
            assertThat(item.path("fieldName").path("enum").toString()).contains("tpm_ts_project_id", "tpm_ts_title").doesNotContain("tpm_tk_project_id");
            Mockito.verify(mapper).selectByQuery(Mockito.contains("m.tenant_id = #{params.tenantId}"),
                    Mockito.eq(Map.of("tenantId", 42L, "modelCode", "tpm_task")));
        }
    }
}
