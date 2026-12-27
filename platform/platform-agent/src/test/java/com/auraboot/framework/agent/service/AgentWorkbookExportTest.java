package com.auraboot.framework.agent.service;

import com.auraboot.framework.agent.dto.AgentToolDefinition;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.dto.ExportTaskDTO;
import com.auraboot.framework.meta.entity.NamedQuery;
import com.auraboot.framework.meta.mapper.NamedQueryMapper;
import com.auraboot.framework.meta.service.impl.ExportTaskService;
import com.auraboot.framework.permission.constants.MetaPermission;
import com.auraboot.framework.permission.service.UserPermissionService;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class AgentWorkbookExportTest {
    private final NamedQueryMapper queries = mock(NamedQueryMapper.class);
    private final UserPermissionService permissions = mock(UserPermissionService.class);
    private final ExportTaskService exports = mock(ExportTaskService.class);
    private final AgentWorkbookExport service = new AgentWorkbookExport(queries, permissions, exports);

    @AfterEach void clear() { MetaContext.clear(); }

    @Test void declarationsAndExecutionsRequireTheSameAuthorizedActorAndPublishedQuery() {
        MetaContext.setContext(1L, 2L, "u2", "test");
        var tool = AgentToolDefinition.builder().name("xlsx:balance").sourceCode("xlsx:balance").build();
        assertThat(service.resolve(1L, 3L, tool.getName())).isNull();
        assertThat(service.resolve(3L, 2L, tool.getName())).isNull();
        assertThat(service.resolve(1L, 2L, "xlsx:../other")).isNull();
        assertThat(service.allowed(1L, tool, Map.of())).isFalse();
        verifyNoInteractions(queries);
        when(permissions.hasPermission(2L, MetaPermission.QUERY_READ)).thenReturn(true);
        var report = new NamedQuery();
        report.setTenantId(1L);
        report.setCode("balance");
        report.setStatus("draft");
        when(queries.findByCode("balance")).thenReturn(report);
        assertThat(service.allowed(1L, tool, Map.of())).isFalse();
        report.setStatus("published");
        assertThat(service.allowed(1L, tool, Map.of())).isTrue();
        assertThat(service.allowed(1L, tool, Map.of("tenantId", 3))).isFalse();
        tool.setSourceCode("xlsx:other");
        assertThat(service.allowed(1L, tool, Map.of())).isFalse();
        tool.setSourceCode("xlsx:balance");
        report.setTenantId(3L);
        assertThat(service.allowed(1L, tool, Map.of())).isFalse();
        report.setTenantId(1L);
        when(permissions.hasPermission(2L, MetaPermission.QUERY_READ)).thenReturn(false);
        assertThat(service.allowed(1L, tool, Map.of())).isFalse();
        verifyNoInteractions(exports);
    }

    @Test void pendingOrInaccessibleOrMalformedArtifactsNeverCountAsCompleted() {
        var task = new ExportTaskDTO();
        task.setPid("task");
        task.setStatus("pending");
        task.setQueryCode("balance");
        task.setTotalRows(1L);
        task.setFileSize(2L);
        task.setDownloadUrl("/api/meta/named-queries/export-tasks/task/download");
        when(exports.getTaskStatus("task")).thenReturn(task);
        assertThatThrownBy(() -> service.verify("xlsx:balance", "task")).isInstanceOf(IOException.class);
        task.setStatus("completed");
        assertThatThrownBy(() -> service.verify("xlsx:other", "task")).isInstanceOf(IOException.class);
        verify(exports, never()).openArtifact(any());
        assertThatThrownBy(() -> service.verify("xlsx:balance", "task")).isInstanceOf(IOException.class);
        when(exports.openArtifact("task")).thenReturn(new ExportTaskService.ExportArtifactDownload(
                new ByteArrayInputStream(new byte[]{0,1}), 2, ".xlsx"));
        assertThatThrownBy(() -> service.verify("xlsx:balance", "task")).isInstanceOf(IOException.class);
    }

    @Test void publishedReportsRequireUniqueTitlesAndReadPermissionOnEverySourceAtConfirmation() {
        MetaContext.setContext(1L, 2L, "u2", "test");
        var q = new NamedQuery(1L, "regional_sales", "Regional sales",
                "SELECT a.name FROM mt_account a JOIN mt_orders o ON o.account_id = a.pid WHERE o.tenant_id = #{params.tenantId}");
        q.setStatus("published");
        when(queries.findByTitlePattern("Regional sales")).thenReturn(java.util.List.of(q));
        when(permissions.hasPermission(2L, MetaPermission.QUERY_READ)).thenReturn(true);
        when(permissions.hasPermission(2L, "model.account.read")).thenReturn(true);
        assertThat(service.report(1L, "《Regional sales》")).isNull();
        when(permissions.hasPermission(2L, "model.orders.read")).thenReturn(true);
        var def = service.report(1L, "《Regional sales》");
        assertThat(def.requiresConfirmation()).isTrue();
        var tool = AgentToolDefinition.builder().name("xlsx_regional_sales").sourceCode(def.sourceCode())
                .toolType(def.toolType()).build();
        Map<String,Object> input = Map.of("report", "Regional sales");
        assertThat(service.allowed(1L, tool, input)).isTrue();
        assertThat(service.allowed(1L, tool, Map.of("report", "Regional sales", "sql", "ignored"))).isFalse();
        when(permissions.hasPermission(2L, "model.account.read")).thenReturn(false);
        assertThat(service.allowed(1L, tool, input)).isFalse();
        when(permissions.hasPermission(2L, "model.account.read")).thenReturn(true);
        when(queries.findByTitlePattern("Regional sales")).thenReturn(java.util.List.of(q,q));
        assertThat(service.report(1L, "《Regional sales》")).isNull();
        verifyNoInteractions(exports);
    }
}
