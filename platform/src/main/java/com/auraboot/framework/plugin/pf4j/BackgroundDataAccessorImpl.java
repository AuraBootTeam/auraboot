package com.auraboot.framework.plugin.pf4j;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.integration.InventoryOwnerCommandScope;
import com.auraboot.framework.integration.ProcurementReceiptCommandScope;
import com.auraboot.framework.integration.RejectedPurchaseReturnDeliveryScope;
import com.auraboot.framework.integration.InventoryIncomingInspectionScope;
import com.auraboot.framework.meta.dto.DynamicQueryRequest;
import com.auraboot.framework.meta.dto.PaginationResult;
import com.auraboot.framework.meta.dto.QueryCondition;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.plugin.extension.BackgroundDataAccessor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import javax.sql.DataSource;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.function.Supplier;

/**
 * Default {@link BackgroundDataAccessor} that delegates to
 * {@link DynamicDataService} after binding the caller-supplied tenant id to
 * the current thread via {@link MetaContext}. Restores the prior tenant on
 * exit so nested calls (an outer command that invoked into background code)
 * see no state leak.
 *
 * @since 2.5.0
 */
@Slf4j
@Service
public class BackgroundDataAccessorImpl implements BackgroundDataAccessor {

    private final DynamicDataService dynamicDataService;
    private final BackgroundDataBatchService batchService;
    private final String transactionResourceId;
    private final TransactionTemplate transactionTemplate;
    private final TransactionTemplate idempotentCreateTemplate;

    /** Lightweight constructor retained for hermetic callers that only use the legacy methods. */
    public BackgroundDataAccessorImpl(DynamicDataService dynamicDataService) {
        this(dynamicDataService, null, null, null);
    }

    public BackgroundDataAccessorImpl(DynamicDataService dynamicDataService,
                                      BackgroundDataBatchService batchService,
                                      @Qualifier("dataSource") DataSource dataSource) {
        this(dynamicDataService, batchService, dataSource, null);
    }

    @Autowired
    public BackgroundDataAccessorImpl(DynamicDataService dynamicDataService,
                                      BackgroundDataBatchService batchService,
                                      @Qualifier("dataSource") DataSource dataSource,
                                      PlatformTransactionManager transactionManager) {
        this.dynamicDataService = dynamicDataService;
        this.batchService = batchService;
        this.transactionResourceId = dataSource == null
                ? null : TransactionResourceIdentityRegistry.identityOf(dataSource);
        this.transactionTemplate = transactionManager == null
                ? null : new TransactionTemplate(transactionManager);
        this.idempotentCreateTemplate = transactionManager == null
                ? null : new TransactionTemplate(transactionManager);
        if (this.idempotentCreateTemplate != null) {
            this.idempotentCreateTemplate.setPropagationBehavior(
                    org.springframework.transaction.TransactionDefinition.PROPAGATION_NESTED);
        }
    }

    @Override
    public Map<String, Object> create(long tenantId, String modelCode, Map<String, Object> data) {
        return withTenant(tenantId, modelCode, "create", () -> dynamicDataService.create(modelCode, data));
    }

    @Override
    public Optional<Map<String, Object>> tryCreate(long tenantId, String modelCode, Map<String, Object> data) {
        return withTenant(tenantId, modelCode, "create", () -> {
            try {
                // A duplicate must roll back its savepoint, not poison the enclosing outbox batch.
                Map<String, Object> created = idempotentCreateTemplate == null
                        ? dynamicDataService.create(modelCode, data == null ? null : new java.util.LinkedHashMap<>(data))
                        : idempotentCreateTemplate.execute(status -> dynamicDataService.create(modelCode,
                                data == null ? null : new java.util.LinkedHashMap<>(data)));
                return Optional.of(java.util.Objects.requireNonNull(created, "Idempotent create returned no record"));
            } catch (RuntimeException error) {
                if (!IdempotentCreateSupport.isUniqueViolation(error)) throw error;
                log.debug("tryCreate hit unique violation (idempotent skip): tenant={} model={} cause={}",
                        tenantId, modelCode, error.getMessage());
                return Optional.<Map<String, Object>>empty();
            }
        });
    }

    @Override
    public Map<String, Object> getById(long tenantId, String modelCode, String recordId) {
        if (RejectedPurchaseReturnDeliveryScope.active())
            return RejectedPurchaseReturnDeliveryScope.read(tenantId, modelCode, recordId, dynamicDataService);
        if (InventoryIncomingInspectionScope.active())
            return InventoryIncomingInspectionScope.read(tenantId, modelCode, recordId, dynamicDataService);
        if (ProcurementReceiptCommandScope.active() && ProcurementReceiptCommandScope.ASN_MODEL.equals(modelCode))
            return ProcurementReceiptCommandScope.readBoundAsn(tenantId, recordId, dynamicDataService);
        return withTenant(tenantId, modelCode, "read", () -> dynamicDataService.getById(modelCode, recordId));
    }

    @Override
    public com.auraboot.framework.plugin.extension.DataPage queryPage(long tenantId, String modelCode,
            com.auraboot.framework.plugin.extension.DataPageQuery query) {
        return withTenant(tenantId, modelCode, "read", () -> new DynamicDataAccessorImpl(dynamicDataService).queryPage(modelCode, query));
    }

    @Override
    public List<Map<String, Object>> query(long tenantId, String modelCode, Map<String, Object> filters) {
        return withTenant(tenantId, modelCode, "read", () -> {
            List<QueryCondition> conditions = new ArrayList<>();
            if (filters != null) {
                for (Map.Entry<String, Object> entry : filters.entrySet()) {
                    conditions.add(QueryCondition.builder()
                            .fieldName(entry.getKey())
                            .operator(QueryCondition.Operator.EQ)
                            .value(entry.getValue())
                            .build());
                }
            }
            DynamicQueryRequest request = DynamicQueryRequest.builder()
                    .pageNum(1)
                    .pageSize(10000)
                    .recordsOnly(true)
                    .conditions(conditions)
                    .build();
            PaginationResult<Map<String, Object>> result = dynamicDataService.list(modelCode, request);
            return result.getRecords() != null ? result.getRecords() : List.<Map<String, Object>>of();
        });
    }

    @Override
    public BoundedPage queryPage(long tenantId,
                                 String modelCode,
                                 Map<String, Object> exactFilters,
                                 String afterRecordPid,
                                 int limit) {
        BackgroundDataBatchService service = requireBatchService("bounded-page");
        return withTenant(tenantId, modelCode, "read", () -> service.queryPage(
                modelCode, exactFilters, afterRecordPid, limit));
    }

    @Override
    public List<Map<String, Object>> claimBatch(long tenantId, BatchClaimRequest request) {
        BackgroundDataBatchService service = requireBatchService("atomic-claim");
        return withTenant(tenantId, null, "claim", () -> service.claimBatch(tenantId, request));
    }

    @Override
    public String transactionResourceId() {
        if (transactionResourceId == null || transactionResourceId.isBlank()) {
            throw new UnsupportedOperationException(
                    "BackgroundDataAccessor transaction-resource identity is unavailable");
        }
        return transactionResourceId;
    }

    @Override
    public void executeInTransaction(Runnable work) {
        if (transactionTemplate == null) {
            throw new UnsupportedOperationException(
                    "BackgroundDataAccessor transaction-execution capability is unavailable");
        }
        java.util.Objects.requireNonNull(work, "work");
        transactionTemplate.executeWithoutResult(status -> work.run());
    }

    @Override
    public List<Map<String, Object>> queryIn(long tenantId, String modelCode,
                                              String fieldName, Collection<?> values) {
        if (fieldName == null || fieldName.isBlank()) {
            throw new IllegalArgumentException("fieldName cannot be null or blank");
        }
        LinkedHashSet<Object> distinct = new LinkedHashSet<>();
        if (values != null) values.stream().filter(java.util.Objects::nonNull).forEach(distinct::add);
        if (distinct.isEmpty()) return List.of();
        return withTenant(tenantId, modelCode, "read", () -> {
            DynamicQueryRequest request = DynamicQueryRequest.builder()
                    .pageNum(1)
                    .pageSize(10000)
                    .recordsOnly(true)
                    .conditions(List.of(QueryCondition.builder()
                            .fieldName(fieldName)
                            .operator(QueryCondition.Operator.IN)
                            .values(List.copyOf(distinct))
                            .build()))
                    .build();
            PaginationResult<Map<String, Object>> result = dynamicDataService.list(modelCode, request);
            return result.getRecords() != null ? result.getRecords() : List.<Map<String, Object>>of();
        });
    }

    @Override
    public Map<String, Object> update(long tenantId, String modelCode, String recordId, Map<String, Object> data) {
        InventoryOwnerCommandScope.requireAllowedIntakeUpdate(tenantId, modelCode, recordId, data);
        return withTenant(tenantId, modelCode, "update", () -> dynamicDataService.update(modelCode, recordId, data));
    }

    @Override
    public boolean compareAndSet(long tenantId,
                                 String modelCode,
                                 String recordId,
                                 String fieldCode,
                                 Object expectedValue,
                                 Object nextValue) {
        if (RejectedPurchaseReturnDeliveryScope.active())
            return RejectedPurchaseReturnDeliveryScope.compareAndSet(tenantId, modelCode, recordId, fieldCode,
                    expectedValue, java.util.Collections.singletonMap(fieldCode, nextValue), dynamicDataService);
        InventoryOwnerCommandScope.requireAllowedIntakeUpdate(tenantId, modelCode, recordId,
                java.util.Collections.singletonMap(fieldCode, nextValue));
        if (InventoryIncomingInspectionScope.active())
            return InventoryIncomingInspectionScope.compareAndSet(tenantId, modelCode, recordId, fieldCode,
                    expectedValue, java.util.Collections.singletonMap(fieldCode, nextValue), dynamicDataService);
        if (ProcurementReceiptCommandScope.active())
            return ProcurementReceiptCommandScope.compareAndSet(tenantId, modelCode, recordId, fieldCode, expectedValue,
                    java.util.Collections.singletonMap(fieldCode, nextValue), dynamicDataService);
        return withTenant(tenantId, modelCode, "update", () -> dynamicDataService.compareAndSet(
                modelCode, recordId, fieldCode, expectedValue, nextValue));
    }

    @Override
    public boolean compareAndSet(long tenantId,
                                 String modelCode,
                                 String recordId,
                                 String fieldCode,
                                 Object expectedValue,
                                 Map<String, Object> nextValues) {
        if (RejectedPurchaseReturnDeliveryScope.active())
            return RejectedPurchaseReturnDeliveryScope.compareAndSet(tenantId, modelCode, recordId, fieldCode,
                    expectedValue, nextValues, dynamicDataService);
        InventoryOwnerCommandScope.requireAllowedIntakeUpdate(tenantId, modelCode, recordId, nextValues);
        if (InventoryIncomingInspectionScope.active())
            return InventoryIncomingInspectionScope.compareAndSet(tenantId, modelCode, recordId, fieldCode,
                    expectedValue, nextValues, dynamicDataService);
        if (ProcurementReceiptCommandScope.active())
            return ProcurementReceiptCommandScope.compareAndSet(tenantId, modelCode, recordId, fieldCode, expectedValue, nextValues, dynamicDataService);
        return withTenant(tenantId, modelCode, "update", () -> dynamicDataService.compareAndSet(
                modelCode, recordId, fieldCode, expectedValue, nextValues));
    }

    @Override
    public void delete(long tenantId, String modelCode, String recordId) {
        withTenant(tenantId, modelCode, "delete", () -> {
            dynamicDataService.delete(modelCode, recordId);
            return null;
        });
    }

    @Override
    public Optional<Long> incrementWithinCap(long tenantId, String modelCode, String recordId,
                                              String counterCode, long delta, String capCode) {
        InventoryOwnerCommandScope.requireAllowedIntakeUpdate(tenantId, modelCode, recordId,
                java.util.Collections.singletonMap(counterCode, delta));
        return withTenant(tenantId, modelCode, "update", () -> dynamicDataService.incrementWithinCap(modelCode, recordId, counterCode, delta, capCode));
    }

    /** Synthetic user id for background-context writes. ab_data_change_log
     * requires non-null changed_by; this matches DigestService convention. */
    private static final long SYSTEM_USER_ID = 0L;

    /**
     * Bind {@code tenantId} to the current thread, run the supplier, restore
     * whatever tenant (if any) was on the thread before. Always restores,
     * even if the supplier throws.
     */

    private <T> T withTenant(long tenantId, String modelCode, String operation, Supplier<T> work) {
        if (RejectedPurchaseReturnDeliveryScope.active()) throw RejectedPurchaseReturnDeliveryScope.denied();
        if (InventoryIncomingInspectionScope.active()) throw InventoryIncomingInspectionScope.denied();
        if (ProcurementReceiptCommandScope.active())
            return ProcurementReceiptCommandScope.access(tenantId, modelCode, operation, work);
        if (InventoryOwnerCommandScope.active()) {
            return InventoryOwnerCommandScope.access(tenantId, modelCode, operation, work);
        }
        boolean hadPriorContext = MetaContext.exists();
        Long priorTenant = hadPriorContext ? MetaContext.getCurrentTenantId() : null;
        Long priorUser = hadPriorContext ? MetaContext.getCurrentUserId() : null;
        String priorUserPid = hadPriorContext ? MetaContext.getCurrentUserPid() : null;
        String priorUsername = hadPriorContext ? MetaContext.getCurrentUsername() : null;
        Long priorMember = MetaContext.getCurrentMemberId();
        Long priorEnv = MetaContext.getCurrentEnvironmentId();
        java.util.Set<Long> priorRoles = hadPriorContext
                ? MetaContext.getCurrentRoleIds() : java.util.Set.of();
        // Bind full context (tenant + synthetic system user) so DynamicDataServiceImpl's
        // populateSystemFields finds a non-null userId for changed_by / created_by.
        MetaContext.setContext(tenantId, SYSTEM_USER_ID, null, "system");
        MetaContext.setMemberId(null);
        MetaContext.setEnvironmentId(priorEnv);
        try {
            return MetaContext.runWithCommandPermitScope("ALL", work);
        } finally {
            if (hadPriorContext) {
                MetaContext.setContext(priorTenant, priorUser, priorUserPid, priorUsername, priorRoles);
                MetaContext.setMemberId(priorMember);
                MetaContext.setEnvironmentId(priorEnv);
            } else {
                MetaContext.clear();
            }
        }
    }

    private BackgroundDataBatchService requireBatchService(String capability) {
        if (batchService == null) {
            throw new UnsupportedOperationException(
                    "BackgroundDataAccessor " + capability + " capability is unavailable");
        }
        return batchService;
    }
}
