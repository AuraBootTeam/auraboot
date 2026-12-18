package com.auraboot.framework.bi.report.runtime;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import com.auraboot.framework.meta.dto.FieldDefinition;
import com.auraboot.framework.meta.dto.FieldMaskRule;
import com.auraboot.framework.meta.entity.FieldMaskConfig;
import com.auraboot.framework.meta.service.*;

import org.junit.jupiter.api.Test;
import org.springframework.security.access.AccessDeniedException;

import java.util.*;

class EntryAccessTest {
    private final DataPermissionEngine policies = mock(DataPermissionEngine.class);
    private final FieldMaskService masks = mock(FieldMaskService.class);

    private void check() {
        EntryAccess.requireUnmasked(
                policies,
                masks,
                1L,
                2L,
                "orders",
                List.of(FieldDefinition.builder().code("total").columnName("amount").build()),
                Set.of("total"));
    }

    @Test
    void masksAndPoliciesCoverPhysicalAliasesAndFailClosed() {
        var config = new FieldMaskConfig();
        config.setFieldCode("unrelated");
        when(masks.getEffectiveConfigs("orders", 2L, "list")).thenReturn(List.of(config));
        check();
        config.setFieldCode("amount");
        assertEquals(403, assertThrows(RunProtocol.Problem.class, this::check).status);
        config.setFieldCode("other");
        when(policies.getFieldMaskRules(1L, "orders", 2L))
                .thenReturn(List.of(FieldMaskRule.builder().fieldCode("total").build()));
        assertThrows(RunProtocol.Problem.class, this::check);
        when(policies.getFieldMaskRules(1L, "orders", 2L)).thenReturn(List.of());
        when(masks.getEffectiveConfigs("orders", 2L, "export")).thenReturn(null);
        assertThrows(RunProtocol.Problem.class, this::check);
    }

    @Test
    void snapshotChecksEverySourceAndOnlyCachesWithinOneRequest() {
        var records = mock(DynamicDataService.class);
        var a = new EntryAccess.RecordRef("orders", "a");
        var b = new EntryAccess.RecordRef("orders", "b");
        when(records.getById("orders", "a"))
                .thenReturn(Map.of("pid", "a"))
                .thenThrow(new AccessDeniedException("denied"));
        when(records.getById("orders", "b")).thenReturn(null);
        var access = new EntryAccess(records);
        assertTrue(access.visible(List.of(a, a)));
        assertFalse(access.visible(List.of(a, b)));
        assertFalse(access.visible(null));
        verify(records, times(1)).getById("orders", "a");
        assertFalse(new EntryAccess(records).visible(List.of(a)));
    }
}
