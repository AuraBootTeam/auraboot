package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.meta.dto.FieldDefinition;
import com.auraboot.framework.meta.dto.ModelDefinition;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;

class PhysicalListProjectionTest {
    private final List<String> select = List.of("pid", "name", "cost", "deleted_flag", "row_version", "pid AS __ab_auth_pid");
    private final ModelDefinition model = ModelDefinition.builder().tableName("mt_orders").fields(List.of(
            FieldDefinition.builder().code("name").columnName("name").build(),
            FieldDefinition.builder().code("cost").columnName("cost").build())).build();

    @Test void onlySubsetOfHostColumnsWithAuthorizationAndVersionFacts() {
        var hint = PhysicalListProjection.plan(model, select, "name,name");
        assertThat(hint.select()).containsExactly("pid", "name", "deleted_flag", "row_version", "pid AS __ab_auth_pid");
        var result = hint.trim(List.of(Map.of("pid","test","row_version",2,"cost",3,"deleted_flag",false)));
        assertThat(result.getFirst()).containsOnlyKeys("pid","row_version");
    }

    @Test void unsupportedHintsAndComputedFieldsLeaveQueryUnchanged() {
        for (String hint : List.of("", "name,*", "unknown", "name,", "count(*)", "__ab_auth_pid"))
            assertThat(PhysicalListProjection.plan(model, select, hint)).isNull();
        model.getFields().getFirst().setVirtualType("computed_readonly");
        assertThat(PhysicalListProjection.plan(model, select, "name")).isNull();
    }
}
