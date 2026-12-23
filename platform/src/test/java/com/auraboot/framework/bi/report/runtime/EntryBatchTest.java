package com.auraboot.framework.bi.report.runtime;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.meta.service.impl.DynamicDataQueryScope;
import com.auraboot.framework.permission.engine.PermissionEvaluator;
import com.auraboot.framework.permission.service.BusinessCommandRecordAuthorization;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.util.*;
import java.util.function.Supplier;

@ExtendWith(MockitoExtension.class)
class EntryBatchTest {
    @Mock BusinessCommandRecordAuthorization authorization;
    @Mock DynamicDataService records;
    @Mock PermissionEvaluator models;
    @Mock RunSecurity security;
    @InjectMocks ReportEntries entries;

    @Test
    void sharesOnlyConfigurationAndRechecksEveryRowEvenAfterFailure() {
        when(authorization.withReadProjectionSnapshot(any())).thenAnswer(call -> {
            assertTrue(DynamicDataQueryScope.isActive());
            return call.<Supplier<?>>getArgument(0).get();
        });
        when(models.canAction(7L, "orders", "create")).thenReturn(true, false, true);
        when(records.create(eq("orders"), any())).thenReturn(Map.of("pid", "one"), Map.of("pid", "two"));
        when(records.getById("orders", "one")).thenReturn(Map.of("amount", 1));
        when(records.getById("orders", "two")).thenReturn(Map.of("amount", 2));
        when(security.encode(any())).thenAnswer(call -> call.getArgument(0).toString());
        var a = new EntryRows.Row("a", Map.of("amount", 1));
        var b = new EntryRows.Row("b", Map.of("amount", 2));
        var form = new EntryRows.Form(null, Map.of(), List.of());
        var names = Map.of("main", "orders");
        MetaContext.runWithSnapshot(
                new MetaContext.Snapshot(1L, 2L, "one", "user", Set.of(), 7L, 1L, null, null),
                () -> {
                    var ex = assertThrows(RunProtocol.Problem.class, () ->
                            entries.apply(form, names, Map.of("main", List.of(a, b)), Map.of()));
                    assertEquals("ENTRY_WRITE", ex.getMessage());
                    assertFalse(DynamicDataQueryScope.isActive());
                    verify(records, times(1)).create(eq("orders"), any());
                    var fresh = entries.apply(form, names, Map.of("main", List.of(b)), Map.of());
                    assertEquals("two", fresh.get("main:b").pid());
                    assertFalse(DynamicDataQueryScope.isActive());
                });
        verify(authorization, times(2)).withReadProjectionSnapshot(any());
        verify(records).getById("orders", "one");
        verify(records).getById("orders", "two");
    }
}
