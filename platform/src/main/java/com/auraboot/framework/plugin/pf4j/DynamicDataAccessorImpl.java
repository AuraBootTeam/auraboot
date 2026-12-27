package com.auraboot.framework.plugin.pf4j;

import com.auraboot.framework.application.security.MachineDataAccessContext;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.dto.DynamicQueryRequest;
import com.auraboot.framework.meta.dto.PaginationResult;
import com.auraboot.framework.meta.dto.QueryCondition;
import com.auraboot.framework.meta.dto.SortField;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.plugin.extension.DataAccessErrorCode;
import com.auraboot.framework.plugin.extension.DataAccessor;
import com.auraboot.framework.plugin.extension.DataAccessorException;
import com.auraboot.framework.plugin.extension.DataPage;
import com.auraboot.framework.plugin.extension.DataPageQuery;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.security.access.AccessDeniedException;

import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * Implementation of DataAccessor that delegates to DynamicDataService.
 * Provides plugin command handlers with controlled access to dynamic entity data.
 *
 * <p>Every operation consumes the permit-plan context already opened by the command pipeline (or
 * reconstructed at the async task boundary). Re-deciding authorization here, on a different axis
 * and without knowing what the boundary ruled, is what caused the 2026-07-22 production incident.
 *
 * <p>Absent that authority — no scope open — behaviour is exactly what it was: the caller's
 * projection applies. Commands that declare no permissions never open a scope, so they gain
 * nothing here.
 *
 * @author AuraBoot Team
 * @since 2.4.0
 */
@Slf4j
@RequiredArgsConstructor
public class DynamicDataAccessorImpl implements DataAccessor {

    private static final int QUERY_PAGE_SIZE = 1_000;

    private final DynamicDataService dynamicDataService;

    @Override
    public Map<String, Object> getById(String modelCode, String recordId) {
        log.debug("Plugin DataAccessor: getById({}, {})", modelCode, recordId);
        return withReadCommandAuthority(modelCode, recordId);
    }

    @Override
    public Optional<Map<String, Map<String, Object>>> getByPidsForProcessing(
            String modelCode, List<String> pids) {
        if (pids == null || pids.size() > 100 || pids.stream().anyMatch(id -> id == null || id.isBlank())) {
            throw new IllegalArgumentException("Expected at most 100 nonblank PIDs");
        }
        if (pids.isEmpty()) return Optional.of(Map.of());
        var keys = List.copyOf(new LinkedHashSet<>(pids));
        return withCommandAuthority(() -> dynamicDataService.getByPidsForProcessing(modelCode, keys));
    }

    @Override
    public Map<String,Object> getByIdForProcessing(String modelCode, String recordId) {
        return withReadCommandAuthority(modelCode,recordId,false);
    }

    @Override
    public Map<String, Object> getByIdOrNull(String modelCode, String recordId) {
        log.debug("Plugin DataAccessor: getByIdOrNull({}, {})", modelCode, recordId);
        try {
            return withReadCommandAuthority(modelCode, recordId);
        } catch (com.auraboot.framework.meta.exception.MetaRecordNotFoundException e) {
            // Typed not-found (2026-10-24): never couple to the exception's
            // message text — MetaRecordNotFoundException is the platform's
            // contract for "absent from this model + tenant scope".
            return null;
        }
    }

    @Override
    public List<Map<String, Object>> query(String modelCode, Map<String, Object> filters) {
        log.debug("Plugin DataAccessor: query({}, {})", modelCode, filters);

        List<QueryCondition> conditions = new ArrayList<>();
        if (filters != null) {
            for (Map.Entry<String, Object> entry : filters.entrySet()) {
                conditions.add(QueryCondition.builder()
                        .fieldName(entry.getKey())
                        .operator(entry.getValue()==null?QueryCondition.Operator.IS_NULL:QueryCondition.Operator.EQ)
                        .value(entry.getValue())
                        .build());
            }
        }

        return queryAll(modelCode, conditions);
    }

    @Override
    public DataPage queryPage(String modelCode, DataPageQuery query) {
        java.util.Objects.requireNonNull(query, "query");
        List<QueryCondition> conditions = new ArrayList<>();
        query.exactFilters().forEach((field, value) -> conditions.add(QueryCondition.builder()
                .fieldName(field).operator(value == null ? QueryCondition.Operator.IS_NULL : QueryCondition.Operator.EQ).value(value).build()));
        query.anyOfFilters().forEach((field, values) -> conditions.add(QueryCondition.builder()
                .fieldName(field).operator(QueryCondition.Operator.IN).values(values).build()));
        query.timeRanges().forEach((field, range) -> {
            conditions.add(QueryCondition.builder().fieldName(field).operator(QueryCondition.Operator.GE)
                    .value(range.fromInclusive().toString()).build());
            conditions.add(QueryCondition.builder().fieldName(field).operator(QueryCondition.Operator.LT)
                    .value(range.untilExclusive().toString()).build());
        });
        List<SortField> sorts = new ArrayList<>();
        for (DataPageQuery.Sort sort : query.sorts()) {
            sorts.add(SortField.builder().fieldName(sort.field())
                    .direction(sort.descending() ? SortField.SortDirection.DESC : SortField.SortDirection.ASC)
                    .priority(sorts.size()).build());
        }
        if (query.sorts().stream().noneMatch(sort -> sort.field().equals("pid"))) {
            sorts.add(SortField.builder().fieldName("pid").priority(sorts.size()).build());
        }
        DynamicQueryRequest request = DynamicQueryRequest.builder().countMode(DynamicQueryRequest.CountMode.exact)
                .pageNum(query.page()).pageSize(query.size()).conditions(conditions).sortFields(sorts)
                .keyword(query.keyword().isEmpty() ? null : query.keyword()).build();
        PaginationResult<Map<String, Object>> result = withCommandAuthority(
                () -> dynamicDataService.list(modelCode, request));
        if (result == null || result.getRecords() == null || result.getTotal() == null) {
            throw new IllegalStateException("Host query returned an incomplete database page");
        }
        return new DataPage(result.getRecords(), result.getTotal(), query.page(), query.size());
    }

    @Override
    public List<Map<String, Object>> queryIn(String modelCode, String fieldName, Collection<?> values) {
        if (fieldName == null || fieldName.isBlank()) {
            throw new IllegalArgumentException("fieldName cannot be null or blank");
        }
        List<Object> queryValues = distinctNonNullValues(values);
        if (queryValues.isEmpty()) {
            return List.of();
        }

        log.debug("Plugin DataAccessor: queryIn({}, {}, {} values)", modelCode, fieldName, queryValues.size());

        return queryAll(modelCode, List.of(QueryCondition.builder()
                        .fieldName(fieldName)
                        .operator(QueryCondition.Operator.IN)
                        .values(queryValues)
                        .build()));
    }

    @Override
    public Optional<List<Map<String, Object>>> queryMatchingAny(String modelCode,
            Map<String, Object> exactFilters, String fieldName, List<String> values) {
        if (fieldName == null || fieldName.isBlank() || exactFilters == null || exactFilters.isEmpty()
                || exactFilters.containsKey(fieldName) || values == null || values.size() > 100
                || values.stream().anyMatch(v -> v == null || v.isBlank())
                || exactFilters.entrySet().stream().anyMatch(e -> e.getKey() == null
                        || e.getKey().isBlank() || e.getValue() == null)) {
            throw new IllegalArgumentException("Expected exact filters and up to 100 nonblank values on another field");
        }
        if (values.isEmpty()) return Optional.of(List.of());
        List<QueryCondition> conditions = new ArrayList<>();
        exactFilters.forEach((key, value) -> conditions.add(QueryCondition.builder()
                .fieldName(key).operator(QueryCondition.Operator.EQ).value(value).build()));
        conditions.add(QueryCondition.builder().fieldName(fieldName).operator(QueryCondition.Operator.IN)
                .values(distinctNonNullValues(values)).build());
        return Optional.of(queryAll(modelCode, conditions));
    }

    private List<Map<String, Object>> queryAll(String modelCode, List<QueryCondition> conditions) {
        List<Map<String, Object>> records = new ArrayList<>();
        for (int pageNum = 1; ; pageNum++) {
            DynamicQueryRequest request = DynamicQueryRequest.builder().countMode(DynamicQueryRequest.CountMode.exact)
                    .pageNum(pageNum)
                    .pageSize(QUERY_PAGE_SIZE)
                    .conditions(conditions)
                    .build();
            PaginationResult<Map<String, Object>> result =
                    withCommandAuthority(() -> dynamicDataService.list(modelCode, request));
            List<Map<String, Object>> page = result == null || result.getRecords() == null
                    ? List.of() : result.getRecords();
            records.addAll(page);
            Long total = result == null ? null : result.getTotal();
            if (page.isEmpty() || page.size() < QUERY_PAGE_SIZE
                    || (total != null && records.size() >= total)) {
                return List.copyOf(records);
            }
        }
    }

    private static List<Object> distinctNonNullValues(Collection<?> values) {
        if (values == null || values.isEmpty()) {
            return List.of();
        }
        LinkedHashSet<Object> distinct = new LinkedHashSet<>();
        for (Object value : values) {
            if (value != null) {
                distinct.add(value);
            }
        }
        return List.copyOf(distinct);
    }

    @Override
    public Map<String, Object> create(String modelCode, Map<String, Object> data) {
        log.debug("Plugin DataAccessor: create({}, {} fields)", modelCode, data != null ? data.size() : 0);
        Map<String,Object> created = withCommandAuthority(() -> dynamicDataService.create(modelCode, mutableCopy(data)));
        CommandTargetFileAccessorFactory.recordCreated(modelCode, created);
        return created;
    }

    @Override
    public void createWithoutResult(String modelCode, Map<String, Object> data) {
        withCommandAuthority(() -> {
            dynamicDataService.createWithoutResult(modelCode, mutableCopy(data));
            return null;
        });
    }

    @Override
    public Optional<Map<String, Object>> tryCreate(String modelCode, Map<String, Object> data) {
        log.debug("Plugin DataAccessor: tryCreate({}, {} fields)", modelCode, data != null ? data.size() : 0);
        try {
            Map<String,Object> created = withCommandAuthority(() -> dynamicDataService.create(modelCode, mutableCopy(data)));
            CommandTargetFileAccessorFactory.recordCreated(modelCode, created);
            return Optional.of(created);
        } catch (RuntimeException error) {
            if (!IdempotentCreateSupport.isUniqueViolation(error)) throw error;
            log.debug("Plugin DataAccessor: tryCreate hit unique violation for model={}", modelCode);
            return Optional.empty();
        }
    }

    @Override
    public Map<String, Object> update(String modelCode, String recordId, Map<String, Object> data) {
        log.debug("Plugin DataAccessor: update({}, {})", modelCode, recordId);
        return withCommandAuthority(() -> dynamicDataService.update(modelCode, recordId, mutableCopy(data)));
    }

    @Override
    public boolean compareAndSet(String modelCode,
                                 String recordId,
                                 String fieldCode,
                                 Object expectedValue,
                                 Object nextValue) {
        log.debug("Plugin DataAccessor: compareAndSet({}, {}, {})", modelCode, recordId, fieldCode);
        return withCommandAuthority(() -> dynamicDataService.compareAndSet(
                modelCode, recordId, fieldCode, expectedValue, nextValue));
    }

    @Override
    public boolean compareAndSet(String modelCode,
                                 String recordId,
                                 String fieldCode,
                                 Object expectedValue,
                                 Map<String, Object> nextValues) {
        log.debug("Plugin DataAccessor: compareAndSet({}, {}, {})", modelCode, recordId, fieldCode);
        return withCommandAuthority(() -> dynamicDataService.compareAndSet(
                modelCode, recordId, fieldCode, expectedValue, mutableCopy(nextValues)));
    }

    @Override
    public void compareAndSetBatch(String modelCode, String fieldCode,
            List<com.auraboot.framework.plugin.extension.CompareAndSetUpdate> updates) {
        withCommandAuthority(() -> {
            dynamicDataService.compareAndSetBatch(modelCode, fieldCode, updates);
            return null;
        });
    }

    @Override
    public List<Map<String, Object>> batchCreate(String modelCode, List<Map<String, Object>> dataList) {
        log.debug("Plugin DataAccessor: batchCreate({}, {} records)", modelCode, dataList != null ? dataList.size() : 0);
        List<Map<String, Object>> safeData = mutableCopies(dataList);
        var response = withCommandAuthority(() -> dynamicDataService.batchCreate(modelCode, safeData));
        if (response != null && response.getSuccessItems() != null) {
            return response.getSuccessItems();
        }
        return dataList != null ? dataList : List.of();
    }

    @Override
    public List<Map<String,Object>> bulkCreateForProcessing(String modelCode,List<Map<String,Object>> rows) {
        return withCommandAuthority(() -> dynamicDataService.bulkCreateForProcessing(modelCode,mutableCopies(rows)));
    }

    @Override
    public List<Map<String, Object>> bulkCreate(String modelCode, List<Map<String, Object>> dataList) {
        log.debug("Plugin DataAccessor: bulkCreate({}, {} records)", modelCode, dataList != null ? dataList.size() : 0);
        return withCommandAuthority(() -> dynamicDataService.bulkCreate(modelCode, mutableCopies(dataList)));
    }

    @Override
    public void delete(String modelCode, String recordId) {
        log.debug("Plugin DataAccessor: delete({}, {})", modelCode, recordId);
        withCommandAuthority(() -> { dynamicDataService.delete(modelCode, recordId); return null; });
    }

    @Override
    public void batchDelete(String modelCode, Collection<String> recordIds) {
        List<String> ids = recordIds == null
                ? List.of()
                : recordIds.stream()
                        .filter(java.util.Objects::nonNull)
                        .filter(id -> !id.isBlank())
                        .distinct()
                        .toList();
        if (ids.isEmpty()) {
            return;
        }
        log.debug("Plugin DataAccessor: batchDelete({}, {} records)", modelCode, ids.size());
        withCommandAuthority(() -> {
            dynamicDataService.batchDelete(modelCode, ids);
            return null;
        });
    }

    @Override
    public Optional<Long> incrementWithinCap(String modelCode,
                                             String recordId,
                                             String counterCode,
                                             long delta,
                                             String capCode) {
        log.debug("Plugin DataAccessor: incrementWithinCap({}, {}, {}, {})",
                modelCode, recordId, counterCode, delta);
        return withCommandAuthority(() -> dynamicDataService.incrementWithinCap(
                modelCode, recordId, counterCode, delta, capCode));
    }

    private Map<String, Object> withReadCommandAuthority(String modelCode, String recordId) {
        return withReadCommandAuthority(modelCode,recordId,true);
    }

    private Map<String,Object> withReadCommandAuthority(String modelCode,String recordId,boolean enrichDisplay) {
        String root = MetaContext.getCommandPermitTargetFor(modelCode);
        boolean relatedRead = !MachineDataAccessContext.isActive()
                && "TARGET".equals(MetaContext.getCommandPermitScopeFor(modelCode)) && root != null && !root.isBlank()
                && recordId != null && !recordId.isBlank() && !root.equals(recordId);
        // Another record never inherits the root's mutation permit. Reuse the actor's
        // ordinary read path, including current function/TEAM/required-reference checks.
        java.util.function.Supplier<Map<String,Object>> reader=() -> enrichDisplay
                ? dynamicDataService.getById(modelCode,recordId)
                : dynamicDataService.getByIdForProcessing(modelCode,recordId);
        return withCommandAuthority(() -> relatedRead ? MetaContext.runWithoutCommandPermit(reader) : reader.get());
    }

    /** The authoritative permit context is installed outside this adapter. */
    private <T> T withCommandAuthority(java.util.function.Supplier<T> operation) {
        try {
            return operation.get();
        } catch (AccessDeniedException | com.auraboot.framework.exception.PermissionDeniedException denied) {
            // CATCH: public plugin boundary — translate host authorization types
            // into the stable, transport-neutral DataAccessor contract.
            log.warn("Plugin data authorization rejected command={} tenant={} user={}",
                    MetaContext.getAuthorizedCommandCode(), MetaContext.exists() ? MetaContext.getCurrentTenantId() : null,
                    MetaContext.exists() ? MetaContext.getCurrentUserId() : null, denied);
            throw new DataAccessorException(DataAccessErrorCode.PERMISSION_DENIED, denied);
        }
    }

    private static Map<String, Object> mutableCopy(Map<String, Object> data) {
        return data == null ? null : new LinkedHashMap<>(data);
    }

    private static List<Map<String, Object>> mutableCopies(List<Map<String, Object>> dataList) {
        if (dataList == null) {
            return null;
        }
        return dataList.stream().map(DynamicDataAccessorImpl::mutableCopy).toList();
    }
}
