package com.auraboot.framework.plugin.pf4j;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.dto.ValidationResult;
import com.auraboot.framework.meta.exception.ValidationException;
import com.auraboot.framework.meta.dto.DynamicQueryRequest;
import com.auraboot.framework.meta.dto.PaginationResult;
import com.auraboot.framework.meta.dto.QueryCondition;
import com.auraboot.framework.meta.service.DynamicDataService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.TransactionStatus;
import org.springframework.transaction.support.SimpleTransactionStatus;

import javax.sql.DataSource;

import java.util.List;
import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

class BackgroundDataAccessorImplTest {

    @Test
    void projectionPageUsesDatabasePagingAndRestoresTenantAndPermitOnFailure() {
        var query = new com.auraboot.framework.plugin.extension.DataPageQuery(
                Map.of("owner_pid", "supplier-1"), Map.of(), List.of(), 3, 20);
        when(dds.list(eq("quote"), any())).thenAnswer(inv -> {
            assertThat(MetaContext.getCurrentTenantId()).isEqualTo(42L);
            assertThat(MetaContext.getCommandPermitScopeFor("quote")).isEqualTo("ALL");
            DynamicQueryRequest request = inv.getArgument(1);
            assertThat(request.getPageNum()).isEqualTo(3);
            assertThat(request.getPageSize()).isEqualTo(20);
            assertThat(request.getConditions()).hasSize(1);
            assertThat(request.getSortFields()).hasSize(1);
            throw new IllegalStateException("storage unavailable");
        });
        assertThatThrownBy(() -> accessor.queryPage(42L, "quote", query))
                .isInstanceOf(IllegalStateException.class).hasMessage("storage unavailable");
        assertThat(MetaContext.exists()).isFalse();
        assertThat(MetaContext.hasCommandPermitScope()).isFalse();
    }

    private DynamicDataService dds;
    private BackgroundDataAccessorImpl accessor;

    @BeforeEach
    void setUp() {
        dds = mock(DynamicDataService.class);
        accessor = new BackgroundDataAccessorImpl(dds);
        MetaContext.clear();
    }

    @AfterEach
    void tearDown() {
        MetaContext.clear();
    }

    @Test
    void create_bindsTenantContextDuringDelegate_thenClears() {
        when(dds.create(eq("cr_crawl_url"), any())).thenAnswer(inv -> {
            assertThat(MetaContext.getCurrentTenantId()).isEqualTo(42L);
            return Map.of("id", "x1");
        });

        Map<String, Object> result = accessor.create(42L, "cr_crawl_url", Map.of("k", "v"));

        assertThat(result).containsEntry("id", "x1");
        assertThat(MetaContext.exists()).isFalse();
    }

    @Test
    void tryCreate_returnsResult_onSuccess() {
        when(dds.create(eq("cr_crawl_url"), any())).thenReturn(Map.of("id", "x1"));

        Optional<Map<String, Object>> result = accessor.tryCreate(42L, "cr_crawl_url", Map.of("k", "v"));

        assertThat(result).isPresent().get().asInstanceOf(
                org.assertj.core.api.InstanceOfAssertFactories.MAP).containsEntry("id", "x1");
    }

    @Test
    void tryCreate_allowsHostNormalizationWithoutMutatingImmutableCallerData() {
        when(dds.create(anyString(), any())).thenAnswer(invocation -> {
            Map<String, Object> payload = invocation.getArgument(1);
            payload.put("normalized", true);
            return payload;
        });
        Map<String, Object> original = Map.of("slot_at", "2026-10-12T06:00:00Z");
        assertThat(accessor.tryCreate(42L, "qo_procurement_reminder_common", original).orElseThrow())
                .containsEntry("normalized", true);
        assertThat(original).containsOnlyKeys("slot_at");
    }

    @Test
    void tryCreate_returnsEmpty_onDuplicateKey() {
        when(dds.create(anyString(), any()))
                .thenThrow(new DuplicateKeyException("unique constraint failed"));

        Optional<Map<String, Object>> result = accessor.tryCreate(42L, "cr_crawl_url", Map.of("k", "v"));

        assertThat(result).isEmpty();
        assertThat(MetaContext.exists()).isFalse();
    }

    @Test
    void tryCreate_returnsEmpty_onPreInsertUniqueValidation() {
        ValidationResult result = ValidationResult.builder()
                .valid(false)
                .errors(List.of("Field 'Operation key' value 'op-1' already exists"))
                .build();
        when(dds.create(anyString(), any()))
                .thenThrow(new ValidationException("Validation failed", result));

        assertThat(accessor.tryCreate(42L, "crm_lead_owner_history_common", Map.of("operation_key", "op-1")))
                .isEmpty();
        assertThat(MetaContext.exists()).isFalse();
    }

    @Test
    void tryCreate_propagatesMixedValidationFailures() {
        ValidationResult result = ValidationResult.builder()
                .valid(false)
                .errors(List.of(
                        "Field 'Operation key' value 'op-1' already exists",
                        "Field 'Lead' is required"))
                .build();
        ValidationException error = new ValidationException("Validation failed", result);
        when(dds.create(anyString(), any())).thenThrow(error);

        assertThatThrownBy(() -> accessor.tryCreate(42L, "crm_lead_owner_history_common", Map.of()))
                .isSameAs(error);
        assertThat(MetaContext.exists()).isFalse();
    }

    @Test
    void tryCreate_letsOtherExceptionsPropagate() {
        when(dds.create(anyString(), any())).thenThrow(new IllegalStateException("validation"));

        assertThatThrownBy(() -> accessor.tryCreate(42L, "cr_crawl_url", Map.of("k", "v")))
                .isInstanceOf(IllegalStateException.class)
                .hasMessage("validation");
        assertThat(MetaContext.exists()).isFalse();
    }

    @Test
    void compareAndSet_bindsTenantAndDelegatesOneAtomicTransition() {
        when(dds.compareAndSet("m", "row-1", "status", "claimed", "recycling"))
                .thenAnswer(invocation -> {
                    assertThat(MetaContext.getCurrentTenantId()).isEqualTo(42L);
                    assertThat(MetaContext.getCurrentUserId()).isEqualTo(0L);
                    return true;
                });

        assertThat(accessor.compareAndSet(42L, "m", "row-1", "status", "claimed", "recycling"))
                .isTrue();
        assertThat(MetaContext.exists()).isFalse();
        verify(dds).compareAndSet("m", "row-1", "status", "claimed", "recycling");
    }

    @Test
    void compareAndSet_bindsTenantAndDelegatesAtomicMultiFieldTransition() {
        Map<String, Object> nextValues = new java.util.HashMap<>();
        nextValues.put("status", "available");
        nextValues.put("lease_token", null);
        when(dds.compareAndSet("m", "row-1", "lease_token", "op:commit", nextValues))
                .thenAnswer(invocation -> {
                    assertThat(MetaContext.getCurrentTenantId()).isEqualTo(42L);
                    return true;
                });

        assertThat(accessor.compareAndSet(
                42L, "m", "row-1", "lease_token", "op:commit", nextValues)).isTrue();
        assertThat(MetaContext.exists()).isFalse();
        verify(dds).compareAndSet("m", "row-1", "lease_token", "op:commit", nextValues);
    }

    @Test
    void context_isRestoredEvenOnException() {
        MetaContext.setCurrentTenantId(7L);
        when(dds.create(anyString(), any())).thenThrow(new RuntimeException("boom"));

        assertThatThrownBy(() -> accessor.create(42L, "cr_crawl_url", Map.of()))
                .isInstanceOf(RuntimeException.class);

        // Prior tenant context is restored.
        assertThat(MetaContext.getCurrentTenantId()).isEqualTo(7L);
    }

    @Test
    void query_buildsEqualityConditions_andUnwrapsRecords() {
        PaginationResult<Map<String, Object>> page = new PaginationResult<>();
        page.setRecords(List.of(Map.of("id", "x1")));
        when(dds.list(eq("cr_crawl_url"), any(DynamicQueryRequest.class))).thenReturn(page);

        List<Map<String, Object>> result = accessor.query(42L, "cr_crawl_url",
                Map.of("cr_cu_url_hash", "abc123"));

        ArgumentCaptor<DynamicQueryRequest> captor = ArgumentCaptor.forClass(DynamicQueryRequest.class);
        verify(dds).list(eq("cr_crawl_url"), captor.capture());
        assertThat(captor.getValue().isRecordsOnly()).isTrue();
        assertThat(captor.getValue().getConditions()).hasSize(1);
        assertThat(captor.getValue().getConditions().get(0).getFieldName()).isEqualTo("cr_cu_url_hash");
        assertThat(captor.getValue().getConditions().get(0).getValue()).isEqualTo("abc123");
        assertThat(result).hasSize(1);
    }

    @Test
    void query_withNullFilters_yieldsEmptyConditions() {
        PaginationResult<Map<String, Object>> page = new PaginationResult<>();
        page.setRecords(List.of());
        when(dds.list(eq("cr_crawl_url"), any(DynamicQueryRequest.class))).thenReturn(page);

        accessor.query(42L, "cr_crawl_url", null);

        ArgumentCaptor<DynamicQueryRequest> captor = ArgumentCaptor.forClass(DynamicQueryRequest.class);
        verify(dds).list(eq("cr_crawl_url"), captor.capture());
        assertThat(captor.getValue().getConditions()).isEmpty();
    }

    @Test
    void queryIn_usesOneTenantScopedINQueryForDistinctValues() {
        PaginationResult<Map<String, Object>> page = new PaginationResult<>();
        page.setRecords(List.of(Map.of("pid", "a1")));
        when(dds.list(eq("crm_activity_common"), any(DynamicQueryRequest.class))).thenAnswer(inv -> {
            assertThat(MetaContext.getCurrentTenantId()).isEqualTo(42L);
            assertThat(MetaContext.getCurrentUserId()).isEqualTo(0L);
            return page;
        });

        List<Map<String, Object>> result = accessor.queryIn(
                42L, "crm_activity_common", "crm_act_related_id",
                java.util.Arrays.asList("c1", "c2", "c1", null));

        ArgumentCaptor<DynamicQueryRequest> captor = ArgumentCaptor.forClass(DynamicQueryRequest.class);
        verify(dds).list(eq("crm_activity_common"), captor.capture());
        assertThat(captor.getValue().isRecordsOnly()).isTrue();
        QueryCondition condition = captor.getValue().getConditions().getFirst();
        assertThat(condition.getFieldName()).isEqualTo("crm_act_related_id");
        assertThat(condition.getOperator()).isEqualTo(QueryCondition.Operator.IN);
        assertThat(condition.getValues()).containsExactly("c1", "c2");
        assertThat(result).hasSize(1);
        assertThat(MetaContext.exists()).isFalse();
    }

    @Test
    void query_bypassesForegroundDataProjection_andRestoresPriorMemberContext() {
        MetaContext.setContext(7L, 99L, "user-pid", "operator", java.util.Set.of(11L));
        MetaContext.setMemberId(123L);
        PaginationResult<Map<String, Object>> page = new PaginationResult<>();
        page.setRecords(List.of(Map.of("id", "x1", "cr_cj_status", "RUNNING")));
        when(dds.list(eq("cr_crawl_job"), any(DynamicQueryRequest.class))).thenAnswer(inv -> {
            assertThat(MetaContext.getCurrentTenantId()).isEqualTo(42L);
            assertThat(MetaContext.getCurrentUserId()).isEqualTo(0L);
            assertThat(MetaContext.getCurrentMemberId()).isNull();
            assertThat(MetaContext.getCommandPermitScope()).isEqualTo("ALL");
            return page;
        });

        List<Map<String, Object>> result = accessor.query(42L, "cr_crawl_job", Map.of());

        assertThat(result).hasSize(1);
        assertThat(result.get(0)).containsEntry("cr_cj_status", "RUNNING");
        assertThat(MetaContext.getCurrentTenantId()).isEqualTo(7L);
        assertThat(MetaContext.getCurrentUserId()).isEqualTo(99L);
        assertThat(MetaContext.getCurrentMemberId()).isEqualTo(123L);
        assertThat(MetaContext.getCommandPermitScope()).isNull();
        assertThat(MetaContext.getCurrentRoleIds()).containsExactly(11L);
    }

    @Test
    void productionConstructorReportsStableIdentityForTheActualDataSourceObject() {
        BackgroundDataBatchService batches = mock(BackgroundDataBatchService.class);
        DataSource firstDataSource = mock(DataSource.class);
        DataSource secondDataSource = mock(DataSource.class);

        BackgroundDataAccessorImpl first =
                new BackgroundDataAccessorImpl(dds, batches, firstDataSource);
        BackgroundDataAccessorImpl sameResource =
                new BackgroundDataAccessorImpl(dds, batches, firstDataSource);
        BackgroundDataAccessorImpl otherResource =
                new BackgroundDataAccessorImpl(dds, batches, secondDataSource);

        assertThat(first.transactionResourceId()).isNotBlank();
        assertThat(sameResource.transactionResourceId())
                .isEqualTo(first.transactionResourceId());
        assertThat(otherResource.transactionResourceId())
                .isNotEqualTo(first.transactionResourceId());
    }

    @Test
    void executeInTransactionDelegatesToHostManagerAndPropagatesFailure() {
        BackgroundDataBatchService batches = mock(BackgroundDataBatchService.class);
        DataSource dataSource = mock(DataSource.class);
        PlatformTransactionManager transactionManager = mock(PlatformTransactionManager.class);
        TransactionStatus status = new SimpleTransactionStatus();
        when(transactionManager.getTransaction(any(TransactionDefinition.class))).thenReturn(status);
        BackgroundDataAccessorImpl productionAccessor =
                new BackgroundDataAccessorImpl(dds, batches, dataSource, transactionManager);

        java.util.concurrent.atomic.AtomicBoolean ran = new java.util.concurrent.atomic.AtomicBoolean();
        productionAccessor.executeInTransaction(() -> ran.set(true));

        assertThat(ran).isTrue();
        verify(transactionManager).commit(status);

        RuntimeException failure = new RuntimeException("rollback-me");
        assertThatThrownBy(() -> productionAccessor.executeInTransaction(() -> {
            throw failure;
        })).isSameAs(failure);
        verify(transactionManager).rollback(status);
    }

    @Test
    void queryPageBindsTenantAndDelegatesToDbNativeBatchService() {
        BackgroundDataBatchService batches = mock(BackgroundDataBatchService.class);
        DataSource dataSource = mock(DataSource.class);
        BackgroundDataAccessorImpl productionAccessor =
                new BackgroundDataAccessorImpl(dds, batches, dataSource);
        when(batches.queryPage("job", Map.of("lane", 3), null, 10))
                .thenAnswer(invocation -> {
                    assertThat(MetaContext.getCurrentTenantId()).isEqualTo(42L);
                    return new com.auraboot.framework.plugin.extension.BackgroundDataAccessor.BoundedPage(
                            List.of(Map.of("pid", "p1")), null);
                });

        assertThat(productionAccessor.queryPage(42L, "job", Map.of("lane", 3), null, 10)
                .records()).singleElement().satisfies(row ->
                        assertThat(row).containsEntry("pid", "p1"));
        assertThat(MetaContext.exists()).isFalse();
    }

    @Test
    void lightweightConstructorFailsClosedForNewBatchCapabilities() {
        assertThatThrownBy(() -> accessor.queryPage(42L, "job", Map.of(), null, 10))
                .isInstanceOf(UnsupportedOperationException.class);
        assertThatThrownBy(accessor::transactionResourceId)
                .isInstanceOf(UnsupportedOperationException.class);
        assertThatThrownBy(() -> accessor.executeInTransaction(() -> { }))
                .isInstanceOf(UnsupportedOperationException.class);
    }

    @Test
    void delete_returnsNullSafely_andClearsContext() {
        doThrow(new RuntimeException("no")).when(dds).delete(anyString(), anyString());

        assertThatThrownBy(() -> accessor.delete(42L, "cr_crawl_url", "id1"))
                .isInstanceOf(RuntimeException.class);
        assertThat(MetaContext.exists()).isFalse();

        // happy path
        org.mockito.Mockito.reset(dds);
        accessor.delete(42L, "cr_crawl_url", "id1");
        verify(dds, times(1)).delete("cr_crawl_url", "id1");
    }
}
