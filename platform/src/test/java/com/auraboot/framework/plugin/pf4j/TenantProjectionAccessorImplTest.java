package com.auraboot.framework.plugin.pf4j;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.plugin.extension.BackgroundDataAccessor;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class TenantProjectionAccessorImplTest {

    @Test
    void bindsBoundedProjectionPagingWithoutLoadingAnUnboundedQuery() {
        BackgroundDataAccessor delegate = mock(BackgroundDataAccessor.class);
        var accessor = new TenantProjectionAccessorImpl(41L, delegate);
        var query = new com.auraboot.framework.plugin.extension.DataPageQuery(
                Map.of("owner_pid", "supplier-1"), Map.of(), List.of(), 2, 20);
        var page = new com.auraboot.framework.plugin.extension.DataPage(
                List.of(Map.of("pid", "quote-21")), 41, 2, 20);
        when(delegate.queryPage(41L, "quote", query)).thenReturn(page);
        assertThat(accessor.queryPage("quote", query)).isEqualTo(page);
        verify(delegate).queryPage(41L, "quote", query);
        org.mockito.Mockito.verifyNoMoreInteractions(delegate);
    }

    @Test
    void callerReadUsesOrdinaryScopeAndPreservesTheEnclosingCommandPermit() {
        var projection = mock(BackgroundDataAccessor.class);
        var service = mock(DynamicDataService.class);
        var reads = new DynamicDataAccessorImpl(service);
        var accessor = new TenantProjectionAccessorImpl(41L, projection, reads::canReadInCallerScope);
        when(service.getByIdForProcessing("task", "owned")).thenAnswer(invocation -> {
            assertThat(MetaContext.hasCommandPermitScope()).isFalse();
            return Map.of("pid", "owned");
        });
        when(service.getByIdForProcessing("task", "others"))
                .thenThrow(new org.springframework.security.access.AccessDeniedException("denied"));
        try {
            MetaContext.setContext(99L, 7L, "buyer", "buyer");
            assertThat(accessor.canReadInCallerScope("task", "owned")).isFalse();
            org.mockito.Mockito.verifyNoInteractions(service);
            MetaContext.setContext(41L, 7L, "buyer", "buyer");
            assertThat(new TenantProjectionAccessorImpl(41L, projection).canReadInCallerScope("task", "owned")).isFalse();
            MetaContext.runWithCommandPermitScope("ALL", () -> {
                assertThat(accessor.canReadInCallerScope("task", "owned")).isTrue();
                assertThat(accessor.canReadInCallerScope("task", "others")).isFalse();
                assertThat(MetaContext.hasCommandPermitScope()).isTrue();
                return null;
            });
            org.mockito.Mockito.verifyNoInteractions(projection);
        } finally {
            MetaContext.clear();
        }
    }

    @Test
    void bindsEveryReadToTheConstructedTenant() {
        BackgroundDataAccessor delegate = mock(BackgroundDataAccessor.class);
        TenantProjectionAccessorImpl accessor = new TenantProjectionAccessorImpl(41L, delegate);
        Map<String, Object> record = Map.of("pid", "CLS-1");
        List<Map<String, Object>> rows = List.of(record);
        when(delegate.getById(41L, "xy_classroom", "CLS-1")).thenReturn(record);
        when(delegate.query(41L, "xy_classroom", Map.of("status", "active"))).thenReturn(rows);
        when(delegate.queryIn(41L, "xy_student", "pid", List.of("STU-1"))).thenReturn(rows);

        assertThat(accessor.getById("xy_classroom", "CLS-1")).isEqualTo(record);
        assertThat(accessor.query("xy_classroom", Map.of("status", "active"))).isEqualTo(rows);
        assertThat(accessor.queryIn("xy_student", "pid", List.of("STU-1"))).isEqualTo(rows);

        verify(delegate).getById(41L, "xy_classroom", "CLS-1");
        verify(delegate).query(41L, "xy_classroom", Map.of("status", "active"));
        verify(delegate).queryIn(41L, "xy_student", "pid", List.of("STU-1"));
    }
    @Test
    void unavailableRecordUsesCodedDenialAndRetainsInternalCause() {
        var delegate=mock(BackgroundDataAccessor.class);
        var missing=new com.auraboot.framework.meta.exception.MetaRecordNotFoundException("private_model","foreign-record");
        when(delegate.getById(41L,"private_model","foreign-record")).thenThrow(missing);
        var accessor=new TenantProjectionAccessorImpl(41L,delegate);
        var denied=org.junit.jupiter.api.Assertions.assertThrows(
                com.auraboot.framework.plugin.extension.DataAccessorException.class,
                ()->accessor.getById("private_model","foreign-record"));
        assertThat(denied.code()).isEqualTo(com.auraboot.framework.plugin.extension.DataAccessErrorCode.PERMISSION_DENIED);
        assertThat(denied.getCause()).isSameAs(missing);
        assertThat(denied.getMessage()).doesNotContain("private_model","foreign-record","Record not found:");
        verify(delegate).getById(41L,"private_model","foreign-record");
        org.mockito.Mockito.verifyNoMoreInteractions(delegate);
    }

    @Test
    void unrelatedMetadataFailureKeepsItsTypeAndIdentity() {
        var delegate=mock(BackgroundDataAccessor.class);
        var failure=new com.auraboot.framework.meta.exception.MetaServiceException("Record not found: diagnostic text is not a type contract");
        when(delegate.getById(41L,"private_model","record")).thenThrow(failure);
        var accessor=new TenantProjectionAccessorImpl(41L,delegate);
        assertThat(org.junit.jupiter.api.Assertions.assertThrows(
                com.auraboot.framework.meta.exception.MetaServiceException.class,
                ()->accessor.getById("private_model","record"))).isSameAs(failure);
    }

    @Test
    void nullProjectionIsNotTurnedIntoAnInventedRecordOrRetry() {
        var delegate=mock(BackgroundDataAccessor.class);
        when(delegate.getById(41L,"private_model","record")).thenReturn(null);
        assertThat(new TenantProjectionAccessorImpl(41L,delegate).getById("private_model","record")).isNull();
        verify(delegate).getById(41L,"private_model","record");
        org.mockito.Mockito.verifyNoMoreInteractions(delegate);
    }

}
