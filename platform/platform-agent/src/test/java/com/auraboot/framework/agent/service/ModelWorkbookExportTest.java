package com.auraboot.framework.agent.service;

import com.auraboot.framework.agent.dto.AgentToolDefinition;
import com.auraboot.framework.agent.provider.DslToolProvider;
import com.auraboot.framework.agent.provider.DslToolProvider.ExportField;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.dto.DataExportRequest;
import com.auraboot.framework.meta.dto.DynamicDataExportRequest;
import com.auraboot.framework.meta.dto.QueryCondition;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.meta.service.impl.ExportTaskService;
import com.auraboot.framework.permission.service.UserPermissionService;
import com.auraboot.module.exchange.profile.ExportProfile;
import com.auraboot.module.exchange.profile.ExportProfileResolver;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class ModelWorkbookExportTest {
    private final DslToolProvider provider = mock(DslToolProvider.class);
    private final ExportProfileResolver profiles = mock(ExportProfileResolver.class);
    private final UserPermissionService permissions = mock(UserPermissionService.class);
    private final DynamicDataService data = mock(DynamicDataService.class);
    private final ExportTaskService exports = mock(ExportTaskService.class);
    private final ModelWorkbookExport service = new ModelWorkbookExport(provider, profiles, permissions, data, exports);

    @AfterEach void clear() { MetaContext.clear(); }

    @Test void rechecksActorProfileAndExactFilterAfterConfirmation() {
        MetaContext.setContext(1L, 2L, "u2", "test");
        when(permissions.hasPermission(2L, "model.asset.read")).thenReturn(true);
        assertThat(service.discover(1L, "asset")).isNull();
        verifyNoInteractions(provider, profiles);
        when(permissions.hasPermission(2L, "model.asset.export")).thenReturn(true);
        assertThat(service.discover(3L, "asset")).isNull();
        assertThat(service.discover(1L, "../asset")).isNull();
        var profile = ExportProfile.builder().fields(List.of("state"))
                .formats(Set.of(DataExportRequest.ExportFormat.EXCEL))
                .scopes(Set.of(DynamicDataExportRequest.Scope.selected)).build();
        when(profiles.requireEnabled("asset")).thenReturn(profile);
        assertThat(service.discover(1L, "asset")).isNull();
        profile.setScopes(Set.of(DynamicDataExportRequest.Scope.filtered));
        when(provider.exportFields(1L, "asset", List.of("state"))).thenReturn(Map.of("State",
                new ExportField("state", "enum", Map.of("open", "Open"))));
        var def = service.discover(1L, "asset");
        assertThat(def.requiresConfirmation()).isTrue();
        var tool = AgentToolDefinition.builder().name("xlsx_model_asset").sourceCode(def.sourceCode())
                .toolType(def.toolType()).build();
        Map<String, Object> input = Map.of("filter", "State = Open");
        assertThat(service.allowed(1L, tool, input)).isTrue();
        assertThat(service.allowed(1L, tool, Map.of())).isFalse();
        assertThat(service.allowed(1L, tool, Map.of("filter", "State = Closed"))).isFalse();
        assertThat(service.allowed(1L, tool, Map.of("filter", "State = Open", "userId", 3))).isFalse();
        when(permissions.hasPermission(2L, "model.asset.export")).thenReturn(false);
        assertThatThrownBy(() -> service.create(1L, tool, input)).isInstanceOf(SecurityException.class);
        verifyNoInteractions(data, exports);
    }

    @Test void parseBindsTypedRangesAndAlternativesAndRejectsTheEntireInvalidSet() {
        var fields = Map.of("State", new ExportField("state", "enum", Map.of("a","Active","b","Blocked")),
                "Day", new ExportField("day", "date", Map.of()), "Units", new ExportField("units", "integer", Map.of()));
        var conditions = ModelWorkbookExport.parse(fields,
                List.of("State IN Active|Blocked", "Day >= 2026-03-01", "Day < 2026-04-01", "Units > 10"));
        assertThat(conditions).hasSize(4);
        assertThat(conditions.get(0).getValues()).containsExactly("a", "b");
        assertThat(conditions.get(1).getOperator()).isEqualTo(QueryCondition.Operator.GE);
        assertThat(conditions.get(2).getOperator()).isEqualTo(QueryCondition.Operator.LT);
        assertThat(conditions.get(3).getValue()).isEqualTo(10L);
        for (var bad : List.of("Day >= 2026-02-29", "State = missing", "State IN Active|invalid",
                "State > Active", "Units > 1.5", "owner = other", "Units > 1 OR 1=1", "Day < ")) {
            assertThat(ModelWorkbookExport.parse(fields, List.of("State = Active", bad))).isEmpty();
        }
        assertThat(ModelWorkbookExport.parse(fields, java.util.Collections.nCopies(9, "State = Active"))).isEmpty();
    }
}
