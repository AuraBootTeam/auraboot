package com.auraboot.framework.meta.service;

import com.auraboot.framework.meta.dto.FieldDefinition;
import com.auraboot.framework.meta.dto.ModelDefinition;
import java.util.List;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

class MultiTenantIndexManagerTest {
    @Test
    void generatesStableListOrderingOnlyForPhysicalPidModels() {
        ModelDefinition model = mock(ModelDefinition.class);
        when(model.getTableName()).thenReturn("mt_orders");
        FieldDefinition tenant = mock(FieldDefinition.class);
        when(tenant.getColumnName()).thenReturn("tenant_id");
        when(tenant.getCode()).thenReturn("tenant_id");
        FieldDefinition pid = mock(FieldDefinition.class);
        when(pid.getColumnName()).thenReturn("pid");
        when(pid.getCode()).thenReturn("pid");
        var manager = new MultiTenantIndexManager();
        when(model.getFields()).thenReturn(List.of(tenant));
        assertThat(manager.generateMultiTenantIndexDDLs(model))
                .noneMatch(sql -> sql.contains("(tenant_id, tenant_id)") || sql.contains("pid ASC"))
                .anyMatch(sql -> sql.endsWith("(tenant_id, updated_at)"));
        when(model.getFields()).thenReturn(List.of(tenant, pid));
        assertThat(manager.generateMultiTenantIndexDDLs(model))
                .anyMatch(sql -> sql.endsWith("(tenant_id, updated_at DESC, pid ASC)"));
    }
}
