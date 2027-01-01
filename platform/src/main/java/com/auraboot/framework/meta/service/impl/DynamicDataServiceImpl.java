package com.auraboot.framework.meta.service.impl;
import com.auraboot.framework.application.security.MachineDataAccessContext;

import com.auraboot.framework.meta.service.*;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.permission.service.impl.RecordSharePresenceCache;
import com.auraboot.framework.event.config.TenantAwareTaskDecorator;
import com.auraboot.framework.event.context.ThreadContextScopes;
import com.auraboot.framework.common.util.LogSanitizer;
import com.auraboot.framework.meta.security.CsvSafetyUtils;
import com.auraboot.framework.meta.service.DataDomainService;
import com.auraboot.framework.meta.service.FieldMaskService;
import com.auraboot.framework.meta.service.MetaModelService;
import com.auraboot.framework.meta.service.base.BaseMetaService;
import com.auraboot.framework.meta.dto.*;
import com.auraboot.framework.meta.dto.FieldMaskRule;
import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import com.auraboot.framework.meta.mapper.MetaModelMapper;
import com.auraboot.framework.meta.service.executor.ExecutorRegistry;
import com.auraboot.framework.meta.service.executor.ModelDataExecutor;
import com.auraboot.framework.meta.ddl.TableMetadataService;
import com.auraboot.framework.meta.exception.MetaServiceException;
import com.auraboot.framework.meta.exception.RecordVersionConflictException;
import com.auraboot.framework.meta.util.JsonbFieldHelper;
import com.auraboot.framework.meta.security.SqlSafetyUtils;
import com.auraboot.framework.common.constant.ResponseCode;
import com.auraboot.framework.exception.BusinessException;
import com.auraboot.framework.file.service.FileService;
import com.auraboot.framework.permission.engine.model.FieldPermissionSet;
import com.auraboot.framework.permission.engine.model.PermissionResult;
import com.auraboot.framework.permission.service.FieldPermissionService;
import com.auraboot.framework.permission.service.PermissionAuditService;
import com.auraboot.framework.permission.service.PermissionFacade;
import com.auraboot.framework.tenant.dao.entity.TenantMember;
import com.auraboot.framework.tenant.service.TenantMemberService;
import com.auraboot.framework.user.dao.entity.User;
import com.auraboot.framework.user.mapper.UserMapper;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.auraboot.framework.automation.trigger.AutomationTriggerService;
import com.auraboot.framework.automation.trigger.RecordAutomationPublisher;
import com.auraboot.framework.plugin.extension.WorkflowCapability;
import com.auraboot.framework.plugin.pf4j.WorkflowCapabilityRegistry;
import com.auraboot.framework.meta.constant.SystemFieldConstants;
import io.micrometer.observation.annotation.Observed;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.ApplicationContext;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.*;
import java.time.Instant;
import java.util.*;
import java.util.stream.Collectors;

/**
 * 动态数据服务实现.
 *
 * <h3>Exception strategy: security-strict, enrichment-tolerant</h3>
 *
 * Two distinct catch(Exception) patterns appear throughout this class. They
 * are intentional and complementary:
 *
 * <ul>
 *   <li><b>§P4 wrap-and-rethrow</b> (security paths): Any failure in
 *       row-level data permission, data domain filter, or field masking
 *       is caught, logged with stack trace, and re-thrown as
 *       {@link MetaServiceException}. <i>The system fails closed</i> —
 *       a permission engine error must never silently degrade access.
 *       Same applies to wrap-as-result for export / import / custom
 *       action which return {@code success=false} carrying the message.</li>
 *
 *   <li><b>§P2 best-effort enrichment</b> (display paths): Avatar URL
 *       resolution, REFERENCE display enrichment, change-log recording,
 *       automation triggers, and field-permission filtering catch + log
 *       but do not throw. The underlying CRUD operation succeeded; the
 *       enrichment is decoration that must never block a write.</li>
 *
 *   <li><b>§P1 per-row tolerance</b> (batch paths): Batch create/update,
 *       sub-table joint save, and relation create/remove iterate N items
 *       and aggregate per-item errors into a result; one bad row must
 *       not abort the rest.</li>
 * </ul>
 *
 * Per {@code docs/standards/core/catch-exception-pattern.md}, all
 * {@code log.warn/error} calls must trail the exception as the final
 * argument so SLF4J emits the stack trace; all {@code throw new
 * MetaServiceException(msg)} must include {@code e} as cause.
 *
 * @author AuraBoot Team
 * @since 2.0.0
 */
@Slf4j
@Service
@RequiredArgsConstructor
@SuppressWarnings("java/log-injection")
public class DynamicDataServiceImpl extends BaseMetaService implements DynamicDataService {
    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private com.auraboot.framework.permission.service.DomainCommandAuthorization domainAuthorization;

    private void requireDomainAction(String model, String action) {
        if (domainAuthorization != null) domainAuthorization.requireResource(model, action);
    }

    private static final String DEFAULT_LIST_SORT_COLUMN = "updated_at";
    private static final String DEFAULT_LIST_SORT_DIRECTION = "DESC";

    private final MetaModelService metadataService;
    private final QueryBuilderService queryBuilderService;
    private final ValidationService validationService;
    private final NamedQueryService namedQueryService;
    private final SecureSqlRewriter secureSqlRewriter;
    private final TypeSystemManager typeSystemManager;
    private final DynamicDataMapper dynamicDataMapper;
    private final SchemaManagementService schemaManagementService;
    private final TableMetadataService tableMetadataService;
    private final ObjectMapper objectMapper;
    private final VirtualFieldEngine virtualFieldEngine;
    private final ChangeTracker changeTracker;
    private final UserMapper userMapper;
    private final FileService fileService;
    private final DataPermissionEngine dataPermissionEngine;
    private final FieldMaskService fieldMaskService;
    private final DataDomainService dataDomainService;
    private final MetaModelMapper metaModelMapper;
    private final ApplicationContext applicationContext;
    private final PayloadTemporalNormalizer payloadTemporalNormalizer;
    private final FieldPermissionService fieldPermissionService;
    private final NativeReadFieldProjection nativeReadFields;

    private final ExecutorRegistry executorRegistry;
    private final ThreadContextScopes threadContexts;
    private static final Set<String> SYSTEM_COLUMNS = SystemFieldConstants.QUERY_TRANSPARENT;

    private static String logSafe(Object value) {
        return LogSanitizer.safe(value);
    }

    /**
     * Build a map from field code to display label.
     * Falls back to field code if displayName is null/blank.
     */
    static Map<String, String> buildFieldLabelMap(List<FieldDefinition> fieldDefs) {
        Map<String, String> map = new LinkedHashMap<>();
        if (fieldDefs == null) {
            return map;
        }
        for (FieldDefinition fd : fieldDefs) {
            String label = (fd.getDisplayName() != null && !fd.getDisplayName().isBlank())
                    ? fd.getDisplayName() : fd.getCode();
            map.put(fd.getCode(), label);
        }
        return map;
    }

    /**
     * Replace reference identifiers with the already-authorized display values prepared by
     * {@link #enrichReferenceDisplayFields(String, List)} before writing a user-facing export.
     *
     * <p>A missing display value deliberately becomes {@code null}. Falling back to the raw value
     * would expose an opaque pid when the target record is outside the caller's row scope, its
     * display field is masked, or display enrichment fails closed.
     */
    static List<Map<String, Object>> materializeReferenceDisplayValues(
            List<Map<String, Object>> rows, Set<String> referenceFieldCodes) {
        if (rows == null || rows.isEmpty() || referenceFieldCodes == null
                || referenceFieldCodes.isEmpty()) {
            return rows;
        }
        List<Map<String, Object>> materialized = new ArrayList<>(rows.size());
        for (Map<String, Object> row : rows) {
            Map<String, Object> copy = new LinkedHashMap<>(row);
            for (String fieldCode : referenceFieldCodes) {
                copy.put(fieldCode, row.get(fieldCode + "_display"));
            }
            materialized.add(copy);
        }
        return materialized;
    }

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private RecordAutomationPublisher recordPublisher;

    private void publishRecordAutomation(RecordAutomationPublisher.Operation operation,
                                         String model, String pid, Map<String,Object> before, Map<String,Object> after) {
        if (recordPublisher != null) {
            if (!org.springframework.transaction.support.TransactionSynchronizationManager.isActualTransactionActive()
                    || org.springframework.transaction.support.TransactionSynchronizationManager.isCurrentTransactionReadOnly())
                throw new IllegalStateException("Record event requires a writable business transaction");
            recordPublisher.append(operation,model,pid,before,after);
            return;
        }
        String description="automations for " + operation.name().toLowerCase(java.util.Locale.ROOT)
                + ": model=" + logSafe(model) + ", id=" + logSafe(pid);
        triggerAutomationAfterCommit(description, () -> {
            switch (operation) {
                case CREATE -> getAutomationTriggerService().onRecordCreate(model,pid,after);
                case UPDATE -> getAutomationTriggerService().onRecordUpdate(model,pid,before,after);
            }
        });
    }

    // Lazy lookup to break circular dependency: DynamicDataService → AutomationTriggerService → CreateRecordExecutor → DynamicDataService
    private AutomationTriggerService getAutomationTriggerService() {
        return applicationContext.getBean(AutomationTriggerService.class);
    }

    /**
     * Automation handlers execute asynchronously and may immediately re-read the record. Submitting
     * them before the surrounding CRUD transaction commits creates a race where a valid record is
     * reported as missing. Register against the transaction boundary when one exists; direct
     * non-transactional callers retain immediate dispatch.
     */
    private void triggerAutomationAfterCommit(String description, Runnable trigger) {
        // Capture before the request scope ends; AFTER_COMMIT can run after identity cleanup.
        Runnable scopedTrigger = new TenantAwareTaskDecorator(threadContexts).decorate(trigger);
        Runnable safeTrigger = () -> {
            try {
                scopedTrigger.run();
            } catch (Exception e) {
                log.error("Failed to trigger {}: {}", description, logSafe(e.getMessage()), e);
            }
        };
        AfterCommitDispatchSupport.afterCommitOrNow(safeTrigger);
    }

    private PermissionFacade getPermissionFacade() {
        return applicationContext.getBean(PermissionFacade.class);
    }

    private WorkflowCapabilityRegistry getWorkflowCapabilityRegistry() {
        return applicationContext.getBean(WorkflowCapabilityRegistry.class);
    }

    private PermissionAuditService getPermissionAuditService() {
        return applicationContext.getBean(PermissionAuditService.class);
    }

    private TenantMemberService getTenantMemberService() {
        return applicationContext.getBean(TenantMemberService.class);
    }

    @Override
    @Observed(name = "dynamic_data.list", contextualName = "dynamic-data-list")
    public PaginationResult<Map<String, Object>> list(String modelCode, DynamicQueryRequest request) {
        try (DynamicDataQueryScope __readScope = DynamicDataQueryScope.open()) {
            requireDomainAction(modelCode, "read");
            BusinessResourceDataScope.query(modelCode, request);
            if (request.getPhysicalWindow() != null) {
                var hidden = fieldPermissionService.getFieldPermissions(
                        currentMemberIdForFieldPermissions(), modelCode).hiddenFields();
                if (!Collections.disjoint(hidden, request.getPhysicalWindow().fields()))
                    throw new org.springframework.security.access.AccessDeniedException("Field unavailable");
            }
            return dynamicDataListingSupport().list(modelCode,request);
        }
    }

    /**
     * Apply field-level permission filtering to a list of records.
     * Removes keys that are in the hiddenFields set.
     */
    private DynamicDataReadSupport readSupport() {
        return new DynamicDataReadSupport(metadataService, dynamicDataMapper, userMapper, fileService,
                dataPermissionEngine, fieldPermissionService, this::getPermissionAuditService,
                this::getPermissionFacade, this::resolveCurrentTenantMemberId);
    }

    private List<Map<String, Object>> applyFieldPermissionFilter(String modelCode, List<Map<String, Object>> records) {
        return readSupport().applyFieldPermissionFilter(modelCode, records);
    }

    private List<Map<String, Object>> enrichAuditUsersBeforeFieldPermissionFilter(
            String modelCode,
            List<Map<String, Object>> records,
            List<String> auditUserDisplayFields) {
        return readSupport().enrichAuditUsersBeforeFieldPermissionFilter(modelCode, records, auditUserDisplayFields);
    }

    private Map<String, Object> applyFieldPermissionFilterSingle(String modelCode, Map<String, Object> record) {
        return readSupport().applyFieldPermissionFilterSingle(modelCode, record);
    }

    private Long currentMemberIdForFieldPermissions() {
        return readSupport().currentMemberIdForFieldPermissions();
    }

    private List<Map<String, Object>> enrichListRecords(
            ModelDefinition model,
            List<Map<String, Object>> records) {
        return readSupport().enrichListRecords(model, records);
    }

    private void enrichAuditUserDisplayFields(
            List<Map<String, Object>> records,
            List<String> requestedFields) {
        readSupport().enrichAuditUserDisplayFields(records, requestedFields);
    }

    private String[] resolveEnrichmentTarget(FieldDefinition field) {
        return readSupport().resolveEnrichmentTarget(field);
    }

    private DynamicDataReadSupport.ReferenceReadAccess evaluateReferenceReadAccess(
            Long tenantId, Long userId, String targetModelCode) {
        return readSupport().evaluateReferenceReadAccess(tenantId, userId, targetModelCode);
    }

    private void enrichReferenceDisplayFields(String modelCode, List<Map<String, Object>> records) {
        readSupport().enrichReferenceDisplayFields(modelCode, records);
    }

    private String resolveSystemTable(String modelCode) {
        return readSupport().resolveSystemTable(modelCode);
    }

    private String buildSoftDeleteClause(ModelDefinition modelDefinition) {
        return readSupport().buildSoftDeleteClause(modelDefinition);
    }

    private String[] resolveDisplayColumnExpression(
            Optional<ModelDefinition> targetModelOpt, String targetModelCode, String displayField) {
        return readSupport().resolveDisplayColumnExpression(targetModelOpt, targetModelCode, displayField);
    }

    private static final Set<String> NUMERIC_DATA_TYPES = Set.of(
            "integer", "int", "long", "bigint", "decimal", "numeric", "float", "double");

    @Override
    @Transactional(isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public boolean compareAndSet(String modelCode,
                                 String recordId,
                                 String fieldCode,
                                 Object expectedValue,
                                 Object nextValue) {
        requireDomainAction(modelCode, "update");
        BusinessResourceDataScope.unsupported();
        Map<String, Object> nextValues = new LinkedHashMap<>();
        nextValues.put(fieldCode, nextValue);
        return compareAndSet(modelCode, recordId, fieldCode, expectedValue, nextValues);
    }

    @Override
    @Transactional(isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public boolean compareAndSet(String modelCode,
                                 String recordId,
                                 String fieldCode,
                                 Object expectedValue,
                                 Map<String, Object> nextValues) {
        requireDomainAction(modelCode, "update");
        BusinessResourceDataScope.unsupported();
        validateModelCode(modelCode);
        assertWritable(modelCode);
        if (recordId == null || recordId.isBlank()) {
            throw new MetaServiceException("Record ID cannot be null or empty");
        }
        if (fieldCode == null || fieldCode.isBlank()) {
            throw new MetaServiceException("Field code cannot be null or empty");
        }

        ModelDefinition model = getModelDefinition(modelCode);
        ModelMutationGuard.assertMutable(model, "updated");
        boolean implicitVersion = "row_version".equals(fieldCode)
                && model.getFields().stream().noneMatch(field -> fieldCode.equals(field.getCode()));
        String compareColumn;
        Object compareValue = expectedValue;
        if (implicitVersion) {
            if (model.getTableName() == null
                    || !model.getTableName().startsWith(SystemFieldConstants.DYNAMIC_TABLE_PREFIX)
                    || (model.getSourceType() != null && !"physical".equals(model.getSourceType()))) {
                throw new MetaServiceException("Implicit row_version comparison requires a physical dynamic model");
            }
            compareColumn = "row_version";
            compareValue = requireExpectedRowVersion(expectedValue);
        } else {
            FieldDefinition compareField = DynamicDataValueMapper.findFieldDefinition(model, fieldCode);
            if (compareField.isPrimaryKey() || compareField.isJsonbVirtual() || compareField.isVirtual()) {
                throw new MetaServiceException(
                        "compareAndSet requires a writable stored field: " + fieldCode);
            }
            if (compareField.isImmutable() || compareField.getImmutableWhen() != null) {
                throw new MetaServiceException(
                        "compareAndSet cannot bypass immutable field rules: " + fieldCode);
            }
            fieldPredicateAuthorizationSupport().requireReadable(model, Set.of(compareField.getCode()));
            compareColumn = compareField.getColumnName() != null
                    ? compareField.getColumnName() : compareField.getCode();
        }
        if (nextValues == null || nextValues.isEmpty()) {
            throw new MetaServiceException("compareAndSet next values cannot be empty");
        }
        Map<String, Object> data = new LinkedHashMap<>(nextValues);
        stripNonWritableFields(modelCode, data);
        if (data.size() != nextValues.size()) {
            throw new AccessDeniedException("FIELD_WRITE_DENIED: compareAndSet contains a non-writable field");
        }
        for (String nextFieldCode : data.keySet()) {
            if ("row_version".equals(nextFieldCode)) {
                throw new MetaServiceException("compareAndSet cannot write infrastructure row_version");
            }
            FieldDefinition nextField = DynamicDataValueMapper.findFieldDefinition(model, nextFieldCode);
            if (nextField.isPrimaryKey() || nextField.isJsonbVirtual() || nextField.isVirtual()
                    || nextField.isImmutable() || nextField.getImmutableWhen() != null) {
                throw new MetaServiceException(
                        "compareAndSet requires writable mutable stored fields: " + nextFieldCode);
            }
        }
        // The SQL keeps the compare predicate atomic. Ordinary actors additionally authorize
        // the locked record and comparison visibility in this same write snapshot.
        applicationContext.getBean(NativeRecordFieldAuthorization.class).requireConditionalUpdate(
                modelCode, recordId, nextValues, implicitVersion ? Set.of() : Set.of(fieldCode));
        FieldWriterGuard.assertFieldsAllowed(model, new ArrayList<>(data.keySet()));

        payloadTemporalNormalizer.normalize(data, model);
        validationService.validateAndThrow(model, data, ValidationContext.UPDATE);
        data = convertDataTypes(model, data);

        Map<String, Object> expectedData = new LinkedHashMap<>();
        expectedData.put(fieldCode, compareValue);
        payloadTemporalNormalizer.normalize(expectedData, model);
        expectedData = convertDataTypes(model, expectedData);

        Map<String, Object> enriched = new HashMap<>(data);
        enriched.put("updated_at", java.sql.Timestamp.from(java.time.Instant.now()));
        enriched.put("updated_by", getCurrentUserId());
        filterVirtualFields(model, enriched);
        Map<String, Object> columnData = toColumnData(model, enriched);

        FieldDefinition primaryKey = metadataService.getPrimaryKeyField(modelCode);
        String primaryKeyColumn = primaryKey.getColumnName() != null
                ? primaryKey.getColumnName()
                : primaryKey.getCode();
        Long planExpectedVersion = expectedWriteVersion(modelCode, recordId);
        int updated = executeScopedUpdate(
                model,
                modelCode,
                primaryKeyColumn,
                recordId,
                columnData,
                JsonbFieldHelper.getJsonbHostColumns(model),
                planExpectedVersion,
                compareColumn,
                expectedData.get(fieldCode));
        if (updated > 1) {
            throw new MetaServiceException("compareAndSet updated more than one record");
        }
        if (updated == 1) {
            notifyModelMutation(model, recordId, ModelMutationObserver.Operation.UPDATED);
            MetaContext.advanceCommandExpectedVersion(modelCode, recordId);
        }
        return updated == 1;
    }

    private static long requireExpectedRowVersion(Object value) {
        if (!(value instanceof Number)) {
            throw new MetaServiceException("Expected row_version must be a non-negative exact integer");
        }
        try {
            long version = new java.math.BigDecimal(value.toString()).longValueExact();
            if (version < 0) {
                throw new MetaServiceException("Expected row_version must be a non-negative exact integer");
            }
            return version;
        } catch (NumberFormatException | ArithmeticException invalid) {
            throw new MetaServiceException("Expected row_version must be a non-negative exact integer", invalid);
        }
    }

    @Override
    @Transactional(isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public void compareAndSetBatch(String modelCode, String fieldCode,
            List<com.auraboot.framework.plugin.extension.CompareAndSetUpdate> updates) {
        requireDomainAction(modelCode, "update");
        BusinessResourceDataScope.unsupported();
        validateModelCode(modelCode);
        assertWritable(modelCode);
        if (updates == null || updates.isEmpty() || fieldCode == null || fieldCode.isBlank()) {
            throw new MetaServiceException("CAS batch and compare field cannot be empty");
        }
        ModelDefinition model = getModelDefinition(modelCode);
        ModelMutationGuard.assertMutable(model, "updated");
        FieldDefinition compareField = DynamicDataValueMapper.findFieldDefinition(model, fieldCode);
        assertBatchCasField(compareField, fieldCode);
        fieldPredicateAuthorizationSupport().requireReadable(model, Set.of(compareField.getCode()));
        Set<String> ids = new HashSet<>();
        List<Map<String, Object>> rows = new ArrayList<>();
        List<Object> expectedValues = new ArrayList<>();
        List<Long> versions = new ArrayList<>();
        boolean identityLock = true;
        Set<String> columns = null;
        java.sql.Timestamp now = java.sql.Timestamp.from(Instant.now());
        for (var update : updates) {
            if (update == null || !ids.add(update.recordId())) {
                throw new MetaServiceException("CAS batch contains a null or duplicate record");
            }
            RecordCommandWriterGuard.assertInputAllowed(model, update.nextValues(), "update");
            RecordCommandWriterGuard.guardParentInput(dynamicDataMapper, model, code -> metadataService.getModelDefinition(code).orElse(null), update.nextValues());
            Map<String, Object> data = new LinkedHashMap<>(update.nextValues());
            stripNonWritableFields(modelCode, data);
            if (data.size() != update.nextValues().size()) {
                throw new AccessDeniedException("FIELD_WRITE_DENIED: CAS batch contains a non-writable field");
            }
            for (String code : data.keySet()) {
                assertBatchCasField(DynamicDataValueMapper.findFieldDefinition(model, code), code);
            }
            applicationContext.getBean(NativeRecordFieldAuthorization.class).requireConditionalUpdate(
                    modelCode, update.recordId(), update.nextValues(), Set.of(fieldCode));
            FieldWriterGuard.assertFieldsAllowed(model, new ArrayList<>(data.keySet()));
            payloadTemporalNormalizer.normalize(data, model);
            validationService.validateAndThrow(model, data, ValidationContext.UPDATE);
            data = convertDataTypes(model, data);
            boolean compareFieldOnly = data.size() == 1 && data.containsKey(fieldCode);
            Object proposedCompareValue = data.get(fieldCode);
            data.put("updated_at", now);
            data.put("updated_by", getCurrentUserId());
            filterVirtualFields(model, data);
            Map<String, Object> physical = toColumnData(model, data);
            if (columns == null) columns = new LinkedHashSet<>(physical.keySet());
            else if (!columns.equals(physical.keySet())) {
                throw new MetaServiceException("CAS batch requires identical stored field sets");
            }
            rows.add(physical);
            Map<String, Object> expected = new LinkedHashMap<>();
            expected.put(fieldCode, update.expectedValue());
            payloadTemporalNormalizer.normalize(expected, model);
            Object normalizedExpected = convertDataTypes(model, expected).get(fieldCode);
            expectedValues.add(normalizedExpected);
            identityLock &= compareFieldOnly && sameControlValue(proposedCompareValue, normalizedExpected);
            versions.add(MetaContext.getCommandExpectedVersion(modelCode, update.recordId()));
        }
        FieldDefinition primaryKey = metadataService.getPrimaryKeyField(modelCode);
        String pk = SqlSafetyUtils.requireIdentifier(primaryKey.getColumnName() != null
                ? primaryKey.getColumnName() : primaryKey.getCode(), "primary key column");
        String compare = SqlSafetyUtils.requireIdentifier(compareField.getColumnName() != null
                ? compareField.getColumnName() : compareField.getCode(), "compare column");
        String table = SqlSafetyUtils.requireIdentifier(model.getTableName(), "table name");
        Set<String> jsonbColumns = JsonbFieldHelper.getJsonbHostColumns(model);
        Map<String, Object> params = new LinkedHashMap<>();
        StringBuilder sql = new StringBuilder("UPDATE ").append(table).append(" SET ");
        int columnIndex = 0;
        for (String rawColumn : columns) {
            String column = SqlSafetyUtils.requireIdentifier(rawColumn, "column name");
            if (columnIndex > 0) sql.append(", ");
            // Audit values are identical across the batch. Bind them as ordinary assignments:
            // configured Release tables may store actor IDs as VARCHAR while legacy tables use
            // BIGINT; PostgreSQL assignment coercion handles both, CASE type unification does not.
            if ("updated_at".equals(column) || "updated_by".equals(column)) {
                String sharedKey = "shared" + columnIndex;
                sql.append(column).append(" = #{params.").append(sharedKey).append("}");
                params.put(sharedKey, rows.get(0).get(column));
                columnIndex++;
                continue;
            }
            sql.append(column).append(" = CASE ").append(pk);
            for (int i = 0; i < updates.size(); i++) {
                String valueKey = "value" + columnIndex + "_" + i;
                sql.append(" WHEN #{params.id").append(i).append("} THEN #{params.").append(valueKey);
                Object value = rows.get(i).get(column);
                if (jsonbColumns.contains(column)) {
                    sql.append(",jdbcType=OTHER,typeHandler=com.auraboot.framework.application.database.mybatis.JsonbStringTypeHandler}::jsonb");
                    if (value != null && !(value instanceof String)) value = JsonbFieldHelper.toJsonString(value);
                } else sql.append("}");
                params.put(valueKey, value);
            }
            sql.append(" ELSE ").append(column).append(" END");
            columnIndex++;
        }
        if (table.startsWith(SystemFieldConstants.DYNAMIC_TABLE_PREFIX)) {
            sql.append(", row_version = row_version + 1");
        }
        Long tenantId = getCurrentTenantId();
        params.put("tenantId", tenantId);
        int predicateStart = sql.length();
        sql.append(" WHERE tenant_id = #{params.tenantId} AND (");
        for (int i = 0; i < updates.size(); i++) {
            if (i > 0) sql.append(" OR ");
            params.put("id" + i, updates.get(i).recordId());
            params.put("expected" + i, expectedValues.get(i));
            sql.append("(").append(pk).append(" = #{params.id").append(i).append("} AND ")
                    .append(compare).append(" IS NOT DISTINCT FROM #{params.expected").append(i).append("}");
            if (versions.get(i) != null) {
                params.put("version" + i, versions.get(i));
                sql.append(" AND row_version = #{params.version").append(i).append("}");
            }
            sql.append(")");
        }
        sql.append(")");
        if (identityLock && !org.springframework.transaction.support.TransactionSynchronizationManager.isActualTransactionActive()) {
            throw new MetaServiceException("Identity CAS lock requires an active transaction");
        }
        for (int i = 0; i < updates.size(); i++) {
            RecordMutationLockGuard.guardTargets(dynamicDataMapper, model,
                    code -> metadataService.getModelDefinition(code).orElse(null), "update",
                    RecordMutationLockGuard.targetConditions(pk, updates.get(i).recordId(), tenantId), rows.get(i));
        }
        appendAggregateBindingGuard(sql, params, model);
        RecordCommandWriterGuard.appendStoredPredicate(sql, model, "update", code -> metadataService.getModelDefinition(code).orElse(null));
        dynamicScopedWriteSupport().appendScopedWriteGuards(sql, tenantId, modelCode, getCurrentUserId(), "update", params);
        if (identityLock) {
            String lockSql = "SELECT " + pk + " FROM " + table + sql.substring(predicateStart)
                    + " ORDER BY " + pk + " FOR UPDATE";
            List<Map<String,Object>> locked = dynamicDataMapper.selectCompareAndSetLocks(lockSql, params);
            Set<String> lockedIds = new HashSet<>();
            if (locked != null) for (var row : locked) lockedIds.add(String.valueOf(row.get(pk)));
            if (locked == null || locked.size() != updates.size() || !lockedIds.equals(ids)) {
                throw new MetaServiceException("CAS batch conflict: no partial batch may commit");
            }
            // The transaction retains the row locks; no business state, audit or version was changed.
            return;
        }
        int affected = dynamicDataMapper.updateByQuery(sql.toString(), params);
        if (affected != updates.size()) {
            throw new MetaServiceException("CAS batch conflict: no partial batch may commit");
        }
        for (var update : updates) {
            notifyModelMutation(model, update.recordId(), ModelMutationObserver.Operation.UPDATED);
        }
        for (int i = 0; i < updates.size(); i++) {
            if (versions.get(i) != null) MetaContext.advanceCommandExpectedVersion(modelCode, updates.get(i).recordId());
        }
    }

    private static void assertBatchCasField(FieldDefinition field, String code) {
        if (field.isPrimaryKey() || field.isJsonbVirtual() || field.isVirtual()
                || field.isImmutable() || field.getImmutableWhen() != null) {
            throw new MetaServiceException("CAS batch requires writable mutable stored fields: " + code);
        }
    }

    private static boolean sameControlValue(Object proposed, Object expected) {
        if (proposed instanceof Number && expected instanceof Number) {
            return new java.math.BigDecimal(proposed.toString()).compareTo(new java.math.BigDecimal(expected.toString())) == 0;
        }
        return java.util.Objects.equals(proposed, expected);
    }

    private FieldPredicateAuthorizationSupport fieldPredicateAuthorizationSupport() {
        return new FieldPredicateAuthorizationSupport(fieldPermissionService, dataPermissionEngine, fieldMaskService);
    }

    /**
     * Resolve a field code to its physical column name, asserting it is numeric.
     * Throws {@link IllegalArgumentException} (NOT {@link MetaServiceException}) so the
     * caller can distinguish a programming error (bad field code) from a runtime model error.
     */
    private String resolveNumericColumn(ModelDefinition model, String fieldCode) {
        if (model.getFields() == null) {
            throw new IllegalArgumentException(
                    "Model " + model.getCode() + " has no fields defined");
        }
        FieldDefinition fd = model.getFields().stream()
                .filter(f -> fieldCode.equals(f.getCode()))
                .findFirst()
                .orElseThrow(() -> new IllegalArgumentException(
                        "Unknown field '" + fieldCode + "' on model " + model.getCode()));
        String dataType = fd.getDataType();
        if (dataType == null || !NUMERIC_DATA_TYPES.contains(dataType.toLowerCase(java.util.Locale.ROOT))) {
            throw new IllegalArgumentException(
                    "Field '" + fieldCode + "' on model " + model.getCode()
                            + " is not numeric (dataType=" + dataType + ")");
        }
        String col = fd.getColumnName() != null ? fd.getColumnName() : fd.getCode();
        SqlSafetyUtils.validateIdentifier(col, "counter column");
        return col;
    }

    @Override
    public Optional<Long> incrementWithinCap(String modelCode, String recordId,
                                              String counterCode, long delta, String capCode) {
        return applicationContext.getBean(AtomicMutationTransaction.class).execute(() ->
                incrementWithinCapInTransaction(modelCode, recordId, counterCode, delta, capCode));
    }

    private Optional<Long> incrementWithinCapInTransaction(String modelCode, String recordId,
                                                          String counterCode, long delta, String capCode) {
        requireDomainAction(modelCode, "update");
        BusinessResourceDataScope.unsupported();
        assertWritable(modelCode);
        ModelDefinition model = getModelDefinition(modelCode);
        ModelMutationGuard.assertMutable(model, "incremented");
        FieldWriterGuard.assertFieldWriteAllowed(model, counterCode);
        if (MachineDataAccessContext.isActive()) {
            var decision = MachineDataAccessContext.requireDecision(modelCode);
            decision.requireAction("update");
            MachineDataAccessGuards.requireWritable(modelCode, Map.of(counterCode, delta));
            if (!decision.readableFields().contains(counterCode)
                    || (capCode != null && !decision.readableFields().contains(capCode))) {
                throw new AccessDeniedException("Machine counter and cap fields must be readable");
            }
        }
        String counterCol = resolveNumericColumn(model, counterCode);
        if (!stripNonWritableFields(modelCode, new LinkedHashMap<>(Map.of(counterCode, delta))).isEmpty()) {
            throw new AccessDeniedException("FIELD_WRITE_DENIED: counter contains a non-writable field");
        }
        String capCol = null;
        if (capCode != null) {
            capCol = resolveNumericColumn(model, capCode);
        }
        Set<String> observedFields = new LinkedHashSet<>();
        observedFields.add(counterCode);
        if (capCode != null) observedFields.add(capCode);
        fieldPredicateAuthorizationSupport().requireReadable(model, observedFields);
        applicationContext.getBean(NativeRecordFieldAuthorization.class).requireConditionalUpdate(
                modelCode, recordId, Map.of(counterCode, delta), observedFields);
        StringBuilder guardedClause = new StringBuilder(buildSoftDeleteClause(model));
        RecordCommandWriterGuard.appendStoredPredicate(guardedClause, model, "update", code -> metadataService.getModelDefinition(code).orElse(null));
        String softDeleteClause = guardedClause.toString();
        FieldDefinition pkField = metadataService.getPrimaryKeyField(modelCode);
        String pkColumn = SqlSafetyUtils.requireIdentifier(
                pkField.getColumnName(), "primary key column");
        long tenantId = getCurrentTenantId();
        RecordMutationLockGuard.guardTargets(dynamicDataMapper, model,
                code -> metadataService.getModelDefinition(code).orElse(null), "update",
                RecordMutationLockGuard.targetConditions(pkColumn, recordId, tenantId), Map.of());
        Long currentUserId = getCurrentUserId();
        var scopeParameters = new LinkedHashMap<String, Object>();
        var scopePredicate = new StringBuilder("1 = 1");
        appendAggregateBindingGuard(scopePredicate, scopeParameters, model);
        dynamicScopedWriteSupport().appendScopedWriteGuards(scopePredicate, tenantId, modelCode,
                currentUserId, "update", scopeParameters);
        if (MachineDataAccessContext.isActive()) {
            var decision = MachineDataAccessContext.requireDecision(modelCode);
            // An increment cannot move the row outside its current installation authority.
            int constraintIndex = 0;
            for (var constraint : decision.constraints()) {
                int guardIndex = constraintIndex++;
                if (!counterCode.equals(constraint.field())) continue;
                scopePredicate.append(" AND COALESCE(").append(counterCol).append(", 0) + #{delta} IN (");
                for (int index = 0; index < constraint.values().size(); index++) {
                    if (index > 0) scopePredicate.append(", ");
                    String key = "atomic_future_" + guardIndex + "_" + index;
                    scopeParameters.put(key, constraint.values().get(index));
                    scopePredicate.append("#{params.").append(key).append("}");
                }
                scopePredicate.append(")");
            }
            Long expected = MachineDataAccessContext.expectedVersion(modelCode, recordId);
            if (expected != null) {
                scopeParameters.put("atomic_expected_version", expected);
                scopePredicate.append(" AND row_version = #{params.atomic_expected_version}");
            }
        }
        List<Map<String, Object>> rows = dynamicDataMapper.atomicIncrementReturning(
                model.getTableName(), counterCol, capCol, pkColumn,
                softDeleteClause, delta, recordId, tenantId, currentUserId,
                PhysicalRowVersionSupport.isVersioned(model, dynamicDataMapper),
                scopePredicate.toString().replace("#{params.", "#{scopeParameters."), scopeParameters);
        if (rows == null || rows.isEmpty()) {
            return Optional.empty();
        }
        if (rows.size() != 1) throw new MetaServiceException("Atomic increment affected more than one record");
        notifyModelMutation(model, recordId, ModelMutationObserver.Operation.UPDATED);
        Object val = rows.get(0).get("new_value");
        if (val instanceof Number n) {
            return Optional.of(n.longValue());
        }
        return Optional.empty();
    }

    @Override
    public PaginationResult<Map<String, Object>> listByQueryCode(String queryCode, DynamicQueryRequest request) {
        BusinessResourceDataScope.unsupported();
        return dynamicDataListingSupport().listByQueryCode(queryCode,request);
    }

    private String resolveViewNamedQueryCode(String modelCode) {
        return dynamicDataListingSupport().resolveViewNamedQueryCode(modelCode);
    }

    /**
     * List data by delegating to NamedQuery with the given code.
     * Passes through filter conditions and sort fields from the dynamic query request.
     */
    private PaginationResult<Map<String, Object>> listFromNamedQuery(String queryCode, DynamicQueryRequest request) {
        return dynamicDataListingSupport().listFromNamedQuery(queryCode,request);
    }

    @Override
    @Observed(name = "dynamic_data.get_by_id", contextualName = "dynamic-data-get-by-id")
    public Map<String, Object> getById(String modelCode, String recordId) {
        requireDomainAction(modelCode, "read");
        return getByIdInternal(modelCode, recordId, true);
    }

    @Override
    public Map<String,Object> getByIdForProcessing(String modelCode, String recordId) {
        requireDomainAction(modelCode,"read");
        return getByIdInternal(modelCode,recordId,false);
    }

    @Override
    @Observed(name = "dynamic_data.get_by_id", contextualName = "dynamic-data-get-for-authorization")
    public Map<String, Object> getByIdForAuthorization(String modelCode, String recordId) {
        return getByIdInternal(modelCode, recordId, false);
    }

    @Override
    @Observed(name = "dynamic_data.get_by_id", contextualName = "dynamic-data-authorize-record-read")
    public void withCanonicalRecordRead(String modelCode, String recordId,
            java.util.function.Consumer<Map<String,Object>> finalAuthorizer) {
        BusinessResourceDataScope.unsupported();
        java.util.Objects.requireNonNull(finalAuthorizer,"finalAuthorizer");
        RequiredRecordReadGuard.withCanonicalRead(modelCode,recordId,() ->
                DynamicDataService.super.withCanonicalRecordRead(modelCode,recordId,record ->
                        RequiredRecordReadGuard.finalizeCanonicalRead(modelCode,recordId,() -> finalAuthorizer.accept(record))));
    }

    private Map<String, Object> getByIdInternal(String modelCode, String recordId, boolean enrichDisplay) {
        return nativeReadFields.readWithinSnapshot(modelCode, () -> getByIdInSnapshot(modelCode, recordId, enrichDisplay));
    }

    private Map<String, Object> getByIdInSnapshot(String modelCode, String recordId, boolean enrichDisplay) {
        try (DynamicDataQueryScope __readScope = DynamicDataQueryScope.openDetail()) {
            BusinessResourceDataScope.read(modelCode, recordId);
            RequiredRecordReadGuard.beforeIndependentRecordLoad();
            validateModelCode(modelCode);
            if (com.auraboot.framework.application.security.MachineDataAccessContext.isActive()) {
                com.auraboot.framework.application.security.MachineDataAccessContext.requireDecision(modelCode).requireAction("read");
            }
            if (recordId == null || recordId.trim().isEmpty()) {
                throw new MetaServiceException("Record ID cannot be null or empty");
            }

            logOperation("getById", modelCode, recordId);

            ModelDefinition model = getModelDefinition(modelCode);

            // Phase 1 virtual-model dispatch: delegate to executor if non-physical sourceType
            // has a registered executor; otherwise fall through to inline physical path.
            Optional<ModelDataExecutor> executorOpt = executorRegistry.resolve(model.getSourceType());
            if (executorOpt.isPresent()) {
                Map<String, Object> record = executorOpt.get().get(modelCode, recordId);
                if (record == null) {
                    throw new com.auraboot.framework.meta.exception.MetaRecordNotFoundException(modelCode, recordId);
                }
                dataPermissionEngine.requireRecordReads(modelCode, record);
                return record;
            }

            FieldDefinition primaryKey = metadataService.getPrimaryKeyField(modelCode);
            Long tenantId = getCurrentTenantId();

            // 构建查询条件
            List<QueryCondition> conditions = new ArrayList<>();
            conditions.add(QueryCondition.builder()
                    .fieldName(primaryKey.getCode())
                    .operator(QueryCondition.Operator.EQ)
                    .value(recordId)
                    .build());
            conditions.add(QueryCondition.builder()
                    .fieldName("tenant_id")
                    .operator(QueryCondition.Operator.EQ)
                    .value(tenantId)
                    .build());

            QueryBuilderService.QueryBuilder queryBuilder = queryBuilderService.buildConditionQuery(model, conditions);
            MachineDataAccessGuards.constrain(modelCode, queryBuilder);

            NativeReadFieldProjection.prepareQuery(model, queryBuilder);
            String sql = queryBuilder.getSql();
            Map<String, Object> paramMap = queryBuilder.getParameterMap();
            List<Map<String, Object>> records = dynamicDataMapper.selectByQuery(sql, paramMap);

            if (records.isEmpty()) {
                throw new com.auraboot.framework.meta.exception.MetaRecordNotFoundException(modelCode, recordId);
            }

            Map<String, Object> record = records.get(0);

            boolean permitted = MetaContext.hasCommandPermitScopeFor(modelCode) || MachineDataAccessContext.isActive();
            record = projectPhysicalRead(model, modelCode, recordId, tenantId, record, permitted);
            return finishPhysicalRead(model, modelCode, recordId, record, enrichDisplay, permitted);
        }
    }

    @Override
    public Optional<Map<String, Map<String, Object>>> getByPidsForProcessing(String modelCode, List<String> pids) {
        if (pids == null || pids.size() > 100) throw new IllegalArgumentException("Expected at most 100 PIDs");
        var keys = new LinkedHashSet<>(pids);
        if (keys.size() < 2 || MachineDataAccessContext.isActive() || MetaContext.hasCommandPermitScopeFor(modelCode)
                || com.auraboot.framework.openplatform.service.InstalledIntegrationExecution.active()) return Optional.empty();
        BusinessResourceDataScope.unsupported();
        RequiredRecordReadGuard.beforeIndependentRecordLoad();
        requireDomainAction(modelCode, "read");
        return nativeReadFields.readWithinSnapshot(modelCode, () -> {
            try (var ignored = DynamicDataQueryScope.open()) {
                validateModelCode(modelCode);
                var model = getModelDefinition(modelCode);
                if ((model.getSourceType() != null && !"physical".equals(model.getSourceType()))
                        || "view".equals(model.getModelType()) || executorRegistry.resolve(model.getSourceType()).isPresent()
                        || !"pid".equals(metadataService.getPrimaryKeyField(modelCode).getCode())) return Optional.empty();
                Long tenant = getCurrentTenantId();
                var conditions = List.of(
                        QueryCondition.builder().fieldName("pid").operator(QueryCondition.Operator.IN)
                                .values(new ArrayList<>(keys)).build(),
                        QueryCondition.builder().fieldName("tenant_id").operator(QueryCondition.Operator.EQ).value(tenant).build());
                var query = queryBuilderService.buildConditionQuery(model, conditions);
                MachineDataAccessGuards.constrain(modelCode, query);
                NativeReadFieldProjection.prepareQuery(model, query);
                var raw = new HashMap<String, Map<String, Object>>();
                for (var row : dynamicDataMapper.selectByQuery(query.getSql(), query.getParameterMap())) {
                    if (!(row.get("pid") instanceof String pid) || !keys.contains(pid)
                            || !(row.get("tenant_id") instanceof Number id) || !Objects.equals(tenant, id.longValue())
                            || Boolean.TRUE.equals(row.get("deleted_flag"))) continue;
                    if (raw.put(pid, row) != null) throw new MetaServiceException("Ambiguous physical PID");
                }
                return applicationContext.getBean(NativeRecordFieldAuthorization.class)
                        .withConfigurationSnapshot(modelCode, () -> Optional.of(projectPhysicalBatch(model, tenant, keys, raw)));
            }
        });
    }

    private Map<String, Map<String, Object>> projectPhysicalBatch(ModelDefinition model, Long tenant,
            Set<String> keys, Map<String, Map<String, Object>> raw) {
        String code = model.getCode();
        // Projection itself evaluates share rules. Warm existence only for exact,
        // live rows in this tenant before the first per-record permission check.
        if (!raw.isEmpty()) {
            applicationContext.getBean(RecordSharePresenceCache.class).prefetch(tenant, code, raw.keySet());
        }
        var visible = new LinkedHashMap<String, Map<String, Object>>();
        for (var pid : keys) {
            var row = raw.get(pid);
            if (row == null) continue;
            try {
                var projected = projectPhysicalRead(model, code, pid, tenant, row, false);
                if (projected != null && pid.equals(projected.get("pid"))) visible.put(pid, projected);
            } catch (AccessDeniedException | com.auraboot.framework.meta.exception.MetaRecordNotFoundException denied) {
                // A denial belongs only to this record. Infrastructure errors fail the entire batch.
            }
        }
        if (visible.isEmpty()) return Map.of();
        List<Map<String,Object>> masked;
        try {
            masked = fieldMaskService.applyMaskingForDetails(code, List.copyOf(visible.values()), getCurrentUserId());
        } catch (Exception error) {
            throw new MetaServiceException("Detail-view field masking failed for model: " + code, error);
        }
        if (masked == null || masked.size() != visible.size()) throw new MetaServiceException("Invalid masked batch size");
        int index = 0;
        var result = new LinkedHashMap<String, Map<String, Object>>();
        for (var pid : visible.keySet()) {
            var row = masked.get(index++);
            if (row == null || !pid.equals(row.get("pid"))) throw new MetaServiceException("Masked PID changed");
            var filtered = applyFieldPermissionFilterSingle(code, row);
            if (filtered != null && pid.equals(filtered.get("pid"))) result.put(pid, filtered);
        }
        return result;
    }

    private Map<String, Object> projectPhysicalRead(ModelDefinition model, String modelCode, String recordId,
            Long tenantId, Map<String, Object> record, boolean commandPermitInForce) {
        // Read-shape contract: json/jsonb fields leave as JSON strings, never PGobject.
        JsonbFieldHelper.normalizeJsonReadValues(model, record);

        if (commandPermitInForce
                && !CommandPermitDataAccess.permitsRecord(modelCode, record, getCurrentUserId())) {
            throw new AccessDeniedException("Access denied: command permit scope does not include this record");
        }
        if (commandPermitInForce) dataPermissionEngine.requireRecordReads(modelCode, record);

        if (!commandPermitInForce) {
            // Apply the Rule Center-backed permission pipeline before the
            // legacy row-level gate. A Rule Center DENY is responsible for
            // producing the permission audit/trace row; if the legacy row ACL
            // runs first, the request can fail with no explainability trail.
            // Field-level masking still happens afterwards so the evaluator
            // sees the original record shape.
            try {
                enforceRuleCenterRecordPermission(modelCode, recordId, record);
            } catch (AccessDeniedException denied) {
                throw denied;
            } catch (MetaServiceException e) {
                throw e;
            } catch (Exception e) {
                log.error("Failed to evaluate Rule Center permission for model {} record {} — failing closed for security",
                        logSafe(modelCode), logSafe(recordId), e);
                throw new MetaServiceException(
                        "Rule Center permission evaluation failed for model: " + modelCode, e);
            }
        }

        if (!commandPermitInForce) {
            // Apply row-level access check for single record — fail-secure: any
            // non-MetaServiceException must surface as a 5xx, not be swallowed.
            // Mirrors the list() pattern at lines 173 and 185. This remains an
            // additional legacy guard after the Rule Center permission pipeline
            // has either allowed the record or produced a DENY trace.
            try {
                Long userId = getCurrentUserId();
                if (!dataPermissionEngine.canAccessRecord(tenantId, modelCode, userId, record)) {
                    throw new AccessDeniedException("Access denied: you do not have permission to view this record");
                }
            } catch (AccessDeniedException denied) {
                throw denied;
            } catch (MetaServiceException e) {
                throw e;
            } catch (Exception e) {
                log.error("Failed to evaluate row-level access for model {} record {} — failing closed for security",
                        logSafe(modelCode), logSafe(recordId), e);
                throw new MetaServiceException(
                        "Data permission evaluation failed for model: " + modelCode, e);
            }
        }

        if (!commandPermitInForce && !com.auraboot.framework.openplatform.service.InstalledIntegrationExecution.active()) {
            record = nativeReadFields.project(model, List.of(record)).get(0);
        }

        if (!commandPermitInForce) {
            // Apply column-level field masking (policy-based) — fail-secure.
            // Returning the unmasked record on internal error would leak the
            // very fields the policy is configured to hide.
            try {
                Long userId = getCurrentUserId();
                List<FieldMaskRule> maskRules = dataPermissionEngine.getFieldMaskRules(tenantId, modelCode, userId);
                if (maskRules != null && !maskRules.isEmpty()) {
                    List<Map<String, Object>> masked = dataPermissionEngine.applyFieldMasking(List.of(record), maskRules);
                    if (masked != null && !masked.isEmpty()) {
                        record = masked.get(0);
                    }
                }
            } catch (Exception e) {
                log.error("Failed to apply field masking for model {} record {} — failing closed for security",
                        logSafe(modelCode), logSafe(recordId), e);
                throw new MetaServiceException(
                        "Field masking evaluation failed for model: " + modelCode, e);
            }
        }

        return record;
    }

    private Map<String, Object> finishPhysicalRead(ModelDefinition model, String modelCode, String recordId,
            Map<String, Object> record, boolean enrichDisplay, boolean commandPermitInForce) {
        if (!commandPermitInForce) {
            // Apply configurable field masking for detail view (A9) — fail-secure.
            try {
                Long userId = getCurrentUserId();
                record = fieldMaskService.applyMaskingForDetail(modelCode, record, userId);
            } catch (Exception e) {
                log.error("Failed to apply configurable field masking for model {} record {} — failing closed for security",
                        logSafe(modelCode), logSafe(recordId), e);
                throw new MetaServiceException(
                        "Detail-view field masking failed for model: " + modelCode, e);
            }
        }

        if (!commandPermitInForce || MachineDataAccessContext.isActive()) {
            // Human and machine field policies are independent of command permit grades.
            record = applyFieldPermissionFilterSingle(modelCode, record);
        }

        if (!enrichDisplay && !commandPermitInForce && !MachineDataAccessContext.isActive()
                && (model.getSourceType()==null || "physical".equals(model.getSourceType()))
                && !"view".equals(model.getModelType())) {
            RequiredRecordReadGuard.completePhysicalCanonicalRead(modelCode,recordId);
        }

        if (enrichDisplay && !commandPermitInForce && !RequiredRecordReadGuard.isResolvingReference()) {
            // Authorization dependencies retain every gate above, without presentation-only back-links.
            // Resolve reference display names (same as list) so the detail page shows names, not pids.
            // Internal command reads intentionally retain the canonical stored shape.
            List<Map<String, Object>> single = new java.util.ArrayList<>(1);
            single.add(record);
            enrichReferenceDisplayFields(modelCode, single);
            record = single.get(0);
        }

        return record;
    }

    private void enforceRuleCenterRecordPermission(String modelCode, String recordId, Map<String, Object> record) {
        RuleCenterRecordReadAuthorization.requireReadable(modelCode, record,
                this::currentMemberIdForRuleCenterPermission, this::getPermissionFacade);
    }

    private Long currentMemberIdForRuleCenterPermission() {
        Long memberId = MetaContext.getCurrentMemberId();
        return memberId != null ? memberId : resolveCurrentTenantMemberId();
    }

    private Long resolveCurrentTenantMemberId() {
        if (!MetaContext.exists()) {
            return null;
        }
        Long tenantId = MetaContext.getCurrentTenantId();
        Long userId = MetaContext.getCurrentUserId();
        if (tenantId == null || userId == null) {
            return null;
        }
        TenantMember member = getTenantMemberService().findByTenantIdAndUserId(tenantId, userId);
        return member == null ? null : member.getId();
    }

    @Override
    @Transactional(isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public Map<String, Object> create(String modelCode, Map<String, Object> data) {
        return createInternal(modelCode, data, true);
    }

    @Override
    @Transactional(isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public void createWithoutResult(String modelCode, Map<String, Object> data) {
        createInternal(modelCode, data, false);
    }

    private Map<String, Object> createInternal(String modelCode, Map<String, Object> data,
                                               boolean returnPublicRecord) {
        requireDomainAction(modelCode, "create");
        BusinessResourceDataScope.create(modelCode, data);
        if (MachineDataAccessContext.isActive()) MachineDataAccessContext.requireDecision(modelCode).requireAction("create");
        validateModelCode(modelCode);
        assertWritable(modelCode);
        if (data == null || data.isEmpty()) {
            throw new MetaServiceException("Data cannot be null or empty");
        }
        Map<String, Object> submittedInput = new LinkedHashMap<>(data);
        ModelDefinition model = getModelDefinition(modelCode);
        ModelMutationGuard.assertCreateAllowed(model);
        FieldWriterGuard.assertCreateAllowed(model, data);

        // A create cannot silently discard an explicitly forbidden initial value.
        if (!stripNonWritableFields(modelCode, data).isEmpty()) {
            throw new AccessDeniedException("FIELD_WRITE_DENIED: create contains a non-writable field");
        }

        logOperation("create", modelCode, data.keySet());

        // 检查表是否存在，如果不存在则自动创建
        ensureTableExists(modelCode);

        // Match the host schema's initial lock version before required-field validation.
        // submittedInput remains the caller's original payload for immutable-field authorization.
        if (model.getFields().stream().anyMatch(field -> "row_version".equals(field.getCode()))) {
            data = new HashMap<>(data);
            data.putIfAbsent("row_version", 1);
        }

        // Normalize temporal string values to typed objects (LocalDate/Instant) before validation
        payloadTemporalNormalizer.normalize(data, model);
        // 使用验证服务的严格模式进行验证
        // 验证失败会抛出异常并触发事务回滚
        validationService.validateAndThrow(model, data, ValidationContext.CREATE);

        // 设置系统字段
        Map<String, Object> enrichedData = new HashMap<>(data);
        enrichedData.put("created_at", java.time.Instant.now());
        enrichedData.put("created_by", getCurrentUserId());
        enrichedData.put("updated_at", java.time.Instant.now());
        enrichedData.put("updated_by", getCurrentUserId());
        enrichedData.put("tenant_id", getCurrentTenantId());
        // Same reason as the fields above: a derived row created under a command authorized for one
        // aggregate belongs to that aggregate, not to whichever one the payload names.
        injectAggregateBinding(model, enrichedData);
        RecordCommandWriterGuard.guardParentInput(dynamicDataMapper, model, code -> metadataService.getModelDefinition(code).orElse(null), enrichedData);

        // 生成主键（如果需要）
        FieldDefinition primaryKey = metadataService.getPrimaryKeyField(modelCode);
        if (!enrichedData.containsKey(primaryKey.getCode())) {
            // 使用TypeSystemManager根据字段类型生成主键
            Object generatedPk = typeSystemManager.generatePrimaryKey(primaryKey);
            enrichedData.put(primaryKey.getCode(), generatedPk);
            log.debug("Generated primary key for model {}: {} = {}",
                     logSafe(modelCode), logSafe(primaryKey.getCode()), logSafe(generatedPk));
        }

        // 数据类型转换
        enrichedData = convertDataTypes(model, enrichedData);
        if (MachineDataAccessContext.isActive() && !MachineDataAccessContext.requireDecision(modelCode).permits(enrichedData)) {
            throw new AccessDeniedException("Machine creation exceeds the installation row policy");
        }

        // Filter out non-writable virtual fields (COMPUTED_READONLY, TRANSIENT)
        List<String> changedFields = new ArrayList<>(enrichedData.keySet());
        filterVirtualFields(model, enrichedData);

        Map<String, Object> columnData = toColumnData(model, enrichedData);

        // Identify JSONB host columns for SQL generation
        Set<String> jsonbColumns = JsonbFieldHelper.getJsonbHostColumns(model);

        // 执行插入
        int result = jsonbColumns.isEmpty()
                ? dynamicDataMapper.insert(model.getTableName(), columnData)
                : dynamicDataMapper.insertWithJsonb(model.getTableName(), columnData, jsonbColumns);
        if (result <= 0) {
            throw new MetaServiceException("Failed to create record");
        }

        // Materialize computed fields after insert
        String recordIdValue = enrichedData.get(primaryKey.getCode()).toString();
        applicationContext.getBean(NativeRecordFieldAuthorization.class).requireCreated(modelCode, recordIdValue, submittedInput);
        BusinessResourceDataScope.created(modelCode, recordIdValue);
        virtualFieldEngine.materialize(modelCode, recordIdValue, changedFields);
        notifyModelMutation(model, recordIdValue, ModelMutationObserver.Operation.CREATED);

        // Record change log.
        //
        // This read-back is the platform reading the row it just wrote, not the
        // caller reading data: the record feeds the change-log snapshot, the
        // automation trigger payload and the SLA activation payload. Projecting
        // it through the caller's read permissions would (a) fail the whole
        // create for a caller that may create but not read the model, and
        // (b) hand automations and SLA a field-masked, incomplete record.
        // The create itself is already authorized by the caller-facing layer.
        Map<String, Object> createdRecord =
                BusinessResourceDataScope.readback(modelCode, recordIdValue, () -> getById(modelCode, recordIdValue));
        try {
            List<FieldChange> changes = changeTracker.diff(null, createdRecord, modelCode);
            changeTracker.recordChange(ChangeRecord.builder()
                    .modelCode(modelCode)
                    .recordId(recordIdValue)
                    .operation("create")
                    .changedBy(getCurrentUserId())
                    .changes(changes)
                    .snapshotAfter(createdRecord)
                    .build());
        } catch (org.springframework.dao.CannotSerializeTransactionException conflict) {
            // PostgreSQL has aborted the enclosing transaction. Propagate the original conflict.
            throw conflict;
        } catch (Exception e) {
            log.error("Failed to record change log for create: model={}, id={}: {}",
                    logSafe(modelCode), logSafe(recordIdValue), logSafe(e.getMessage()), e);
        }

        // Trigger automations for record creation
        Map<String, Object> automationRecord = new LinkedHashMap<>(createdRecord);
        publishRecordAutomation(RecordAutomationPublisher.Operation.CREATE,
                modelCode,recordIdValue,Map.of(),automationRecord);

        // Optional product lifecycle hook. The platform remains valid without a workflow provider.
        WorkflowCapabilityRegistry workflowCapabilities = getWorkflowCapabilityRegistry();
        if (workflowCapabilities.available("record.created")) {
            try {
                workflowCapabilities.execute("record.created", new WorkflowCapability.WorkflowRequest(
                        MetaContext.getCurrentTenantId(), MetaContext.getCurrentUserId(), Map.of(
                        "modelCode", modelCode,
                        "recordPid", recordIdValue,
                        "record", automationRecord)));
            } catch (Exception e) {
                log.error("Failed to dispatch optional record lifecycle capability: model={}, id={}: {}",
                        logSafe(modelCode), logSafe(recordIdValue), logSafe(e.getMessage()), e);
            }
        }

        if (!returnPublicRecord) return null;
        return nativeReadFields.publicWriteResult(model, createdRecord,
                () -> getById(modelCode, recordIdValue));
    }

    /**
     * 数据类型转换
     */
    private Map<String, Object> convertDataTypes(ModelDefinition model, Map<String, Object> data) {
        Map<String, Object> convertedData = new HashMap<>(data);

        for (FieldDefinition field : model.getFields()) {
            // Skip JSONB virtual fields — they are merged and serialized separately
            if (field.isJsonbVirtual()) continue;

            String fieldCode = field.getCode();
            Object value = convertedData.get(fieldCode);

            if (value == null) {
                continue;
            }

            try {
                Object convertedValue = convertFieldValue(field, value);
                convertedData.put(fieldCode, convertedValue);
            } catch (Exception e) {
                log.warn("Failed to convert field {} value {}: {}",
                        logSafe(fieldCode), logSafe(value), logSafe(e.getMessage()), e);
                // 保持原值，让数据库处理类型转换
            }
        }

        return convertedData;
    }

    /**
     * Filter out non-writable virtual fields (COMPUTED_READONLY, TRANSIENT) from data map
     */
    private void filterVirtualFields(ModelDefinition model, Map<String, Object> data) {
        if (model.getFields() == null) {
            return;
        }
        Set<String> virtualFieldCodes = model.getFields().stream()
                .filter(f -> f.isComputedReadonly() || f.isTransientField())
                .map(FieldDefinition::getCode)
                .collect(Collectors.toSet());

        data.keySet().removeAll(virtualFieldCodes);
    }

    /**
     * Remove fields the caller may not write.
     *
     * @return the field codes actually removed, so a caller holding the stored row can tell an
     *         apologetic full-row round-trip from a real attempt to change a forbidden field.
     */
    private Set<String> stripNonWritableFields(String modelCode, Map<String, Object> data) {
        return stripNonWritableFields(modelCode, data, false);
    }

    private Set<String> stripNonWritableFields(String modelCode, Map<String,Object> data, boolean completeBusinessFields) {
        if (data == null || data.isEmpty()) {
            return Collections.emptySet();
        }
        if (MachineDataAccessContext.isActive()) {
            MachineDataAccessGuards.requireWritable(modelCode, data);
            return Collections.emptySet();
        }
        if (MetaContext.hasCommandPermitScopeFor(modelCode) && !AsyncTaskExecutionContext.isActive()) {
            return Collections.emptySet();
        }
        Long userId = getCurrentUserId();
        var fieldAuthorization = new FieldWriteAuthorizationSupport(metadataService, fieldPermissionService, dataPermissionEngine);
        Set<String> nonWritable = completeBusinessFields
                ? fieldAuthorization.nonWritablePolicyInputKeys(modelCode, data.keySet())
                : fieldAuthorization.nonWritableInputKeys(modelCode, data.keySet());
        if (nonWritable.isEmpty()) {
            return Collections.emptySet();
        }
        Set<String> stripped = new LinkedHashSet<>();
        for (String fieldCode : nonWritable) {
            if (data.containsKey(fieldCode)) {
                data.remove(fieldCode);
                stripped.add(fieldCode);
                log.warn("Field-write permission: stripped non-writable field '{}' from {} write by user {}",
                        logSafe(fieldCode), logSafe(modelCode), logSafe(userId));
            }
        }
        return stripped;
    }

    /**
     * Turn a silently-dropped write into a visible refusal when the caller actually tried to
     * change something they may not change.
     *
     * <p>Silently stripping is the friendly behaviour for the common "read a row, edit two
     * fields, send the whole thing back" client: it submitted the forbidden field, but it
     * submitted the value that is already stored, so nothing was denied and nothing should be
     * reported. A submitted value that <em>differs</em> from the stored one is a different
     * event — the caller asked for a change and did not get it — and letting that pass in
     * silence is how a permission problem becomes an invisible one.</p>
     */
    // package-private + static: the visibility property (a real refusal is never silent, an
    // unchanged round-trip never complains) is directly tested; no instance state is involved.
    static void assertNoDeniedFieldWrites(String modelCode, Map<String, Object> submitted,
                                          Set<String> strippedFields, Map<String, Object> existingRecord) {
        if (strippedFields == null || strippedFields.isEmpty() || submitted == null || existingRecord == null) {
            return;
        }
        List<String> denied = new ArrayList<>();
        for (String fieldCode : strippedFields) {
            if (!submitted.containsKey(fieldCode)) {
                continue;
            }
            if (!existingRecord.containsKey(fieldCode)
                    || ValidationServiceImpl.valueChanges(existingRecord.get(fieldCode), submitted.get(fieldCode))) {
                denied.add(fieldCode);
            }
        }
        if (!denied.isEmpty()) {
            throw new AccessDeniedException("FIELD_WRITE_DENIED: not permitted to change "
                    + String.join(", ", denied) + " on " + modelCode);
        }
    }

    /**
     * 转换单个字段值
     */
    private Object convertFieldValue(FieldDefinition field, Object value) {
        return DynamicDataValueMapper.convertFieldValue(field, value);
    }

    /**
     * 确保模型对应的表存在，如果不存在则自动创建
     */
    private void ensureTableExists(String modelCode) {

            ModelDefinition model = getModelDefinition(modelCode);
            String tableName = model.getTableName();

            // 检查表是否存在
            if (!tableMetadataService.tableExists(tableName)) {
                log.info("Table {} does not exist, creating it automatically for model: {}",
                        logSafe(tableName), logSafe(modelCode));

                // 使用SchemaManagementService创建表
                SchemaOperationResult result = schemaManagementService.createTableByModel(modelCode);
                if (!result.isSuccess()) {
                    throw new MetaServiceException("Failed to create table for model " + modelCode + ": " + result.getMessage());
                }

                log.info("Successfully created table {} for model: {}", logSafe(tableName), logSafe(modelCode));
            }

    }

    @Override
    @Transactional(isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public Map<String, Object> update(String modelCode, String recordId, Map<String, Object> inputData) {
        requireDomainAction(modelCode, "update");
        BusinessResourceDataScope.update(modelCode, recordId, inputData);
        validateModelCode(modelCode);
        assertWritable(modelCode);
        if (recordId == null || recordId.trim().isEmpty()) {
            throw new MetaServiceException("Record ID cannot be null or empty");
        }
        if (inputData == null || inputData.isEmpty()) {
            throw new MetaServiceException("Data cannot be null or empty");
        }
        // Work on a copy. payloadTemporalNormalizer.normalize() rewrites temporal values in
        // place, so an immutable argument — Map.of(...), which is the natural thing to write
        // for a small update — throws a message-less UnsupportedOperationException from deep
        // inside, and only when the payload happens to carry a date/time field. Copying also
        // means we no longer mutate a caller's map behind its back.
        Map<String, Object> data = new LinkedHashMap<>(inputData);

        // Field-level write permission (gap #1): strip fields the current user may not write
        Set<String> strippedNonWritable;
        var nativeFields = applicationContext.getBean(NativeRecordFieldAuthorization.class);
        if (AsyncTaskExecutionContext.isActive()) {
            boolean businessFields = nativeFields.requireDeferredUpdate(modelCode, recordId, data);
            strippedNonWritable = stripNonWritableFields(modelCode, data, businessFields);
        } else {
            strippedNonWritable = stripNonWritableFields(modelCode, data);
            nativeFields.requireUpdate(modelCode, recordId, data);
        }

        logOperation("update", modelCode, recordId, data.keySet());

        try {
            ModelDefinition model = getModelDefinition(modelCode);
            ModelMutationGuard.assertMutable(model, "updated");

            // Check if record exists
            Map<String, Object> existingRecord = getById(modelCode, recordId);
            if (existingRecord == null) {
                throw new MetaServiceException("Record not found with ID: " + recordId);
            }
            FieldWriterGuard.assertUpdateAllowed(model, inputData, existingRecord);

            // A field the caller may not write was dropped above. Now that the stored row is in
            // hand we can tell whether that was harmless (they sent back the value already there)
            // or a real refusal that must not be delivered silently.
            assertNoDeniedFieldWrites(modelCode, inputData, strippedNonWritable, existingRecord);

            // Normalize temporal string values to typed objects (LocalDate/Instant) before validation
            payloadTemporalNormalizer.normalize(data, model);
            // 使用验证服务的严格模式进行验证
            // 验证失败会抛出异常并触发事务回滚
            // Uniqueness validation needs the current public identity so the existing row does
            // not conflict with itself when a handler resubmits an unchanged unique field.
            Map<String, Object> validationData = new LinkedHashMap<>(data);
            Object existingInternalId = existingRecord.get("id");
            Object existingPid = existingRecord.get("pid");
            if (existingInternalId != null) {
                validationData.put("id", existingInternalId);
            } else if (existingPid != null) {
                validationData.put("pid", existingPid);
            } else {
                validationData.put("pid", recordId);
            }
            validationService.validateAndThrow(model, validationData, ValidationContext.UPDATE);
            // Field-level domain invariants (immutable / immutableWhen). These are decided
            // against the row as it currently stands, which is why they need existingRecord
            // and cannot live in the payload-only validation above. They are invariants, not
            // permissions: admin and system handlers are bound by them, and a command that
            // inherited an aggregate's authority does not get to waive them.
            validationService.validateImmutabilityAndThrow(model, data, existingRecord);
            if (MachineDataAccessContext.isActive()) {
                Map<String, Object> prospective = new LinkedHashMap<>(existingRecord);
                prospective.putAll(data);
                if (!MachineDataAccessContext.requireDecision(modelCode).permits(prospective)) {
                    throw new AccessDeniedException("Machine update exceeds the installation row policy");
                }
            }
            // Validation intentionally works with java.time domain types. Convert
            // them to JDBC-native values only afterwards, matching the CREATE
            // path and preventing MyBatis from binding Instant as an untyped
            // Object for dynamic timestamp columns.
            data = convertDataTypes(model, data);

            // Set system fields
            Map<String, Object> enrichedData = new HashMap<>(data);
            enrichedData.put("updated_at", java.sql.Timestamp.from(java.time.Instant.now()));
            enrichedData.put("updated_by", getCurrentUserId());
            enrichedData.remove("tenant_id");
            enrichedData.remove("created_at");
            enrichedData.remove("created_by");

            // Remove primary key field (not allowed to update)
            try {
                FieldDefinition primaryKey = metadataService.getPrimaryKeyField(modelCode);
                if (primaryKey != null) {
                    enrichedData.remove(primaryKey.getCode());
                }
            } catch (Exception e) {
                log.warn("Could not get primary key field for model {}: {}", logSafe(modelCode), logSafe(e.getMessage()), e);
                // Try common primary key field names
                enrichedData.remove("id");
                enrichedData.remove(modelCode + "_id");
                enrichedData.remove("device_id"); // For device model specifically
            }

            // Filter out non-writable virtual fields (COMPUTED_READONLY, TRANSIENT)
            List<String> changedFields = new ArrayList<>(enrichedData.keySet());
            filterVirtualFields(model, enrichedData);

            // D5: a command write compares against the version the server loaded at the
            // authorization boundary. Direct non-command callers retain the legacy payload
            // contract for compatibility.
            Object clientExpectedVersion = enrichedData.remove("_expectedVersion");
            Long planExpectedVersion = expectedWriteVersion(modelCode, recordId);
            Object expectedVersion =
                    planExpectedVersion != null ? planExpectedVersion : clientExpectedVersion;

            // Use JSONB-merge-aware toColumnData for UPDATE to preserve unmodified JSONB keys
            Map<String, Object> columnData = toColumnDataForUpdate(model, enrichedData, existingRecord);
            FieldDefinition primaryKey = metadataService.getPrimaryKeyField(modelCode);
            String primaryKeyColumn = primaryKey.getColumnName() != null
                    ? primaryKey.getColumnName()
                    : primaryKey.getCode();

            // Execute update with tenant and DataScope guards in the write SQL itself.
            Set<String> jsonbColumns = JsonbFieldHelper.getJsonbHostColumns(model);
            int result = executeScopedUpdate(
                    model, modelCode, primaryKeyColumn, recordId, columnData, jsonbColumns, expectedVersion);
            if (result <= 0) {
                if (expectedVersion != null) {
                    throw new RecordVersionConflictException(
                            "Update failed: version conflict (expected version " + expectedVersion + ")");
                }
                throw new MetaServiceException("Failed to update record");
            }
            // Materialize computed fields after update
            virtualFieldEngine.materialize(modelCode, recordId, changedFields);
            notifyModelMutation(model, recordId, ModelMutationObserver.Operation.UPDATED);

            // Record change log. Same platform-internal read-back as create():
            // the caller's read permissions must not gate the row we just wrote.
            // The pre-update read of existingRecord above deliberately keeps the
            // permission projection — you may not modify a record you cannot see.
            Map<String, Object> updatedRecord =
                    BusinessResourceDataScope.readback(modelCode, recordId, () -> getById(modelCode, recordId));
            try {
                List<FieldChange> changes = changeTracker.diff(existingRecord, updatedRecord, modelCode);
                if (!changes.isEmpty()) {
                    changeTracker.recordChange(ChangeRecord.builder()
                            .modelCode(modelCode)
                            .recordId(recordId)
                            .operation("update")
                            .changedBy(getCurrentUserId())
                            .changes(changes)
                            .snapshotBefore(existingRecord)
                            .snapshotAfter(updatedRecord)
                            .build());
                }
            } catch (Exception e) {
                log.error("Failed to record change log for update: model={}, id={}: {}",
                        logSafe(modelCode), logSafe(recordId), logSafe(e.getMessage()), e);
            }

            // Trigger automations for record update
            Map<String, Object> automationBefore = new LinkedHashMap<>(existingRecord);
            Map<String, Object> automationAfter = new LinkedHashMap<>(updatedRecord);
            publishRecordAutomation(RecordAutomationPublisher.Operation.UPDATE,
                    modelCode,recordId,automationBefore,automationAfter);

            MetaContext.advanceCommandExpectedVersion(modelCode, recordId);
            return nativeReadFields.publicWriteResult(model, updatedRecord,
                    () -> getById(modelCode, recordId));

        } catch (AccessDeniedException e) {
            throw e;
        } catch (RecordVersionConflictException e) {
            // Pass the wire-stable 409/40900 contract through unwrapped: mobile
            // offline replay keys on this status to branch into conflict resolution.
            throw e;
        } catch (Exception e) {
            log.error("Update operation failed for model {} with ID {}: {}",
                    logSafe(modelCode), logSafe(recordId), logSafe(e.getMessage()), e);
            throw new MetaServiceException("Update failed: " + e.getMessage(), e);
        }
    }

    @Override
    @Transactional(isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public void delete(String modelCode, String recordId) {
        requireDomainAction(modelCode, "delete");
        BusinessResourceDataScope.delete(modelCode, recordId);
        validateModelCode(modelCode);
        assertWritable(modelCode);
        if (recordId == null || recordId.trim().isEmpty()) {
            throw new MetaServiceException("Record ID cannot be null or empty");
        }

        logOperation("delete", modelCode, recordId);

        ModelDefinition model = getModelDefinition(modelCode);
        ModelMutationGuard.assertDeleteAllowed(model);

        // Get record before deletion for change tracking
        Map<String, Object> existingRecord = getById(modelCode, recordId);
        RecordCommandWriterGuard.assertStoredAllowed(model, existingRecord, "delete");
        Long planExpectedVersion = expectedWriteVersion(modelCode, recordId);

        // 构建删除条件
        FieldDefinition primaryKey = metadataService.getPrimaryKeyField(modelCode);
        String primaryKeyColumn = primaryKey.getColumnName() != null
                ? primaryKey.getColumnName()
                : primaryKey.getCode();

        // Capture the delete snapshot while the source row still exists. The outbox
        // insert shares this transaction and rolls back if the guarded delete fails.
        notifyModelMutation(model, recordId, ModelMutationObserver.Operation.DELETED);
        int result;
        if (model.isSoftDelete()) {
            // Soft delete: UPDATE deleted_flag = true
            Map<String, Object> updateData = new java.util.HashMap<>();
            updateData.put("deleted_flag", true);
            updateData.put("updated_at", java.time.Instant.now());
            updateData.put("updated_by", getCurrentUserId());
            result = executeScopedUpdate(
                    model, modelCode, primaryKeyColumn, recordId, updateData, Set.of(), planExpectedVersion, "delete");
        } else {
            // Hard delete: DELETE FROM (default behavior)
            result = executeScopedDelete(
                    model, modelCode, primaryKeyColumn, recordId, planExpectedVersion);
        }
        if (result <= 0) {
            if (planExpectedVersion != null) {
                throw new com.auraboot.framework.exception.ConflictException(
                        "Delete refused: target changed after command authorization");
            }
            throw new MetaServiceException("Failed to delete record");
        }

        // Record change log
        try {
            List<FieldChange> changes = changeTracker.diff(existingRecord, null, modelCode);
            changeTracker.recordChange(ChangeRecord.builder()
                    .modelCode(modelCode)
                    .recordId(recordId)
                    .operation("delete")
                    .changedBy(getCurrentUserId())
                    .changes(changes)
                    .snapshotBefore(existingRecord)
                    .build());
        } catch (Exception e) {
            log.error("Failed to record change log for delete: model={}, id={}: {}",
                    logSafe(modelCode), logSafe(recordId), logSafe(e.getMessage()), e);
        }
    }

    private <T> T inRowTransaction(java.util.function.Supplier<T> operation) {
        var transaction = new org.springframework.transaction.support.TransactionTemplate(
                applicationContext.getBean(org.springframework.transaction.PlatformTransactionManager.class));
        // Outside a transaction this starts one; inside bulk/import it provides a per-row savepoint.
        // A caught row failure therefore cannot leave the source mutation without its event.
        transaction.setPropagationBehavior(org.springframework.transaction.TransactionDefinition.PROPAGATION_NESTED);
        transaction.setIsolationLevel(org.springframework.transaction.TransactionDefinition.ISOLATION_REPEATABLE_READ);
        return transaction.execute(status -> operation.get());
    }

    private void notifyModelMutation(ModelDefinition model, String pid, ModelMutationObserver.Operation operation) {
        // Lazy resolution prevents model services and publication validators from forming a cycle.
        // Observer failures deliberately propagate: a published event is part of the business fact.
        DynamicDataQueryScope.invalidateFiltersAfterMutation();
        try {
            applicationContext.getBeansOfType(ModelMutationObserver.class).values()
                    .forEach(observer -> observer.observe(model, pid, operation));
        } finally {
            // Observer reads must not leave intermediate data-derived guards in the outer command.
            DynamicDataQueryScope.invalidateFiltersAfterMutation();
        }
    }

    private int executeScopedUpdate(
            ModelDefinition model,
            String modelCode,
            String primaryKeyColumn,
            String recordId,
            Map<String, Object> columnData,
            Set<String> jsonbColumns,
            Object expectedVersion) {
        return dynamicScopedWriteSupport().executeScopedUpdate(model,modelCode,primaryKeyColumn,recordId,columnData,jsonbColumns,expectedVersion);
    }

    private Long expectedWriteVersion(String modelCode, String recordPid) {
        Long machineVersion = MachineDataAccessContext.expectedVersion(modelCode, recordPid);
        return machineVersion == null ? MetaContext.getCommandExpectedVersion(modelCode, recordPid) : machineVersion;
    }

    private int executeScopedUpdate(
            ModelDefinition model, String modelCode, String primaryKeyColumn, String recordId,
            Map<String, Object> columnData, Set<String> jsonbColumns, Object expectedVersion,
            String permissionOperation) {
        return executeScopedUpdate(model, modelCode, primaryKeyColumn, recordId, columnData,
                jsonbColumns, expectedVersion, null, null, permissionOperation);
    }

    private int executeScopedUpdate(
            ModelDefinition model,
            String modelCode,
            String primaryKeyColumn,
            String recordId,
            Map<String, Object> columnData,
            Set<String> jsonbColumns,
            Object expectedVersion,
            String compareColumn,
            Object compareValue) {
        return dynamicScopedWriteSupport().executeScopedUpdate(model,modelCode,primaryKeyColumn,recordId,columnData,jsonbColumns,expectedVersion,compareColumn,compareValue);
    }

    private int executeScopedUpdate(ModelDefinition model, String modelCode, String primaryKeyColumn, String recordId, Map<String,Object> columnData, Set<String> jsonbColumns, Object expectedVersion, String compareColumn, Object compareValue, String permissionOperation) {
        return dynamicScopedWriteSupport().executeScopedUpdate(model, modelCode, primaryKeyColumn, recordId, columnData, jsonbColumns, expectedVersion, compareColumn, compareValue, permissionOperation);
    }

    private int executeScopedDelete(
            ModelDefinition model,
            String modelCode,
            String primaryKeyColumn,
            String recordId,
            Long expectedVersion) {
        return dynamicScopedWriteSupport().executeScopedDelete(model,modelCode,primaryKeyColumn,recordId,expectedVersion);
    }

    /**
     * Pin a write to the aggregate root the command was authorized against.
     *
     * <p>This is not a policy decision: it executes the aggregate boundary the entry already fixed.
     * A command authorized for Q1001 must not reach Q2002's rows precisely on the paths that inherit
     * its permit plan.</p>
     *
     * <p>Inert unless both an aggregate scope is open and the model declares a binding, so models
     * opt in one at a time rather than the whole platform changing behaviour at once.</p>
     */
    // package-private + static: the safety property (an open aggregate scope pins every guarded
    // write, including under an authoritative command plan) is directly tested, and the guard depends on no
    // instance state.
    static void appendAggregateBindingGuard(StringBuilder sql, Map<String, Object> params, ModelDefinition model) {
        DynamicScopedWriteSupport.appendAggregateBindingGuard(sql,params,model);
    }

    /**
     * A binding names a <em>field code</em>; SQL needs the physical column. Falls back to the code
     * when the model declares no explicit column, which is the common case.
     */
    private static String resolveBindingColumn(ModelDefinition model, String fieldCode) {
        return DynamicScopedWriteSupport.resolveBindingColumn(model,fieldCode);
    }

    /**
     * Stamp a newly created row with the aggregate the entry authorized.
     *
     * <p>Injected for exactly the reason {@code tenant_id} and {@code created_by} are injected a
     * few lines above: the client does not get to choose. A derived row created while a command is
     * authorized for Q1001 belongs to Q1001, whatever the payload claims — otherwise a caller could
     * plant rows under another document and reach them later through a legitimate scope.</p>
     */
    // package-private + static: directly tested, no instance state involved.
    static void injectAggregateBinding(ModelDefinition model, Map<String, Object> data) {
        String aggregateId = MetaContext.getCommandAggregateId();
        if (aggregateId == null || model == null || data == null) {
            return;
        }
        ModelDefinition.AggregateBinding binding = model.getAggregateBinding();
        if (binding == null || binding.getLocalField() == null || binding.getLocalField().isBlank()) {
            return;
        }
        data.put(binding.getLocalField(), aggregateId);
    }

    private void appendScopedWriteGuards(
            StringBuilder sql,
            Long tenantId,
            String modelCode,
            Long userId,
            String operation) {
        dynamicScopedWriteSupport().appendScopedWriteGuards(sql,tenantId,modelCode,userId,operation);
    }

    /**
     * The row filter for a guarded write. A command plan executes its authoritative grade directly:
     * ALL contributes no predicate and SELF contributes the owner predicate. Without a command plan,
     * direct callers use the existing engine with the actual write action.
     */
    private String resolveWriteRowFilter(Long tenantId, String modelCode, Long userId) {
        return dynamicScopedWriteSupport().resolveWriteRowFilter(tenantId,modelCode,userId);
    }

    @Override
    public DynamicBatchResponse batchCreate(String modelCode, List<Map<String, Object>> dataList) {
        requireDomainAction(modelCode, "create");
        BusinessResourceDataScope.unsupported();
        return dynamicDataBatchSupport().batchCreate(modelCode,dataList);
    }

    /**
     * Bulk create fast path. Runs the same per-row validation/enrichment/PK/type-conversion as
     * {@link #create} but accumulates all rows into ONE multi-row INSERT inside a single
     * transaction, and skips the per-row post-insert business tail (change-log, automation
     * triggers, SLA activation, virtual-field materialization). Authorizes every inserted row
     * before observation and returns ordinary callers' read-projected rows in input order;
     * callers without read access receive only the created identity envelope.
     *
     * <p>Intended for mechanical bulk loads (BOM import). Per-row side effects that {@code create}
     * fires are intentionally NOT run here — do not use for models that rely on create-time
     * automations/SLA. Any downstream recompute (pricing, process-fee, rollup) materializes
     * computed fields afterward.
     */
    @Override
    @Transactional(isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public List<Map<String, Object>> bulkCreate(String modelCode, List<Map<String, Object>> dataList) {
        requireDomainAction(modelCode, "create");
        BusinessResourceDataScope.unsupported();
        return dynamicDataBatchSupport().bulkCreate(modelCode,dataList);
    }

    @Override
    @Transactional(isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public List<Map<String,Object>> bulkCreateForProcessing(String modelCode,List<Map<String,Object>> rows) {
        requireDomainAction(modelCode,"create");
        BusinessResourceDataScope.unsupported();
        return dynamicDataBatchSupport().bulkCreate(modelCode,rows,this::getByIdForProcessing);
    }

    private boolean isRecordNotFound(MetaServiceException e) {
        return dynamicDataBatchSupport().isRecordNotFound(e);
    }

    @Override
    @Transactional(isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public DynamicBatchResponse batchUpdate(String modelCode, List<Map<String, Object>> dataList) {
        requireDomainAction(modelCode, "update");
        BusinessResourceDataScope.unsupported();
        return dynamicDataBatchSupport().batchUpdate(modelCode,dataList);
    }

    @Override
    @Transactional(isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public void batchDelete(String modelCode, List<String> recordIds) {
        requireDomainAction(modelCode, "delete");
        BusinessResourceDataScope.unsupported();
        dynamicDataBatchSupport().batchDelete(modelCode,recordIds);
    }

    private void appendScopedBulkFilter(StringBuilder sql, String filter) {
        dynamicScopedWriteSupport().appendScopedBulkFilter(sql,filter);
    }

    private void rejectStatementInjectionMarkers(String filter) {
        dynamicScopedWriteSupport().rejectStatementInjectionMarkers(filter);
    }

    // ==================== Custom Query ====================

    @Override
    @Transactional(readOnly = true)
    public List<Map<String, Object>> executeCustomQuery(String modelCode, String queryName, Map<String, Object> queryParams) {
        requireDomainAction(modelCode, "read");
        BusinessResourceDataScope.unsupported();
        return dynamicDataListingSupport().executeCustomQuery(modelCode,queryName,queryParams);
    }

    // ==================== Aggregate ====================

    @Override
    @Transactional(readOnly = true)
    public Map<String, Object> aggregate(String modelCode, AggregateRequest aggregateRequest) {
        requireDomainAction(modelCode, "read");
        BusinessResourceDataScope.unsupported();
        return dynamicDataListingSupport().aggregate(modelCode,aggregateRequest);
    }

    // ==================== Stats ====================

    @Override
    @Transactional(readOnly = true)
    public Map<String, Object> getStats(String modelCode, Map<String, Object> statsParams) {
        requireDomainAction(modelCode, "read");
        BusinessResourceDataScope.unsupported();
        return dynamicDataListingSupport().getStats(modelCode,statsParams);
    }

    private DynamicDataRelationSupport relationSupport() {
        return new DynamicDataRelationSupport(dynamicDataMapper, dataPermissionEngine,
                dataDomainService, this::getModelDefinition);
    }

    @Override
    @Transactional(readOnly = true)
    public List<Map<String, Object>> getRelationData(String modelCode, String recordId,
                                                    String relationName, Map<String, Object> queryParams) {
        requireDomainAction(modelCode, "read");
        BusinessResourceDataScope.unsupported();
        validateModelCode(modelCode);
        logOperation("getRelationData", modelCode, relationName);
        RelationDefinition relation = DynamicDataValueMapper.findRelation(getModelDefinition(modelCode), relationName);
        Long tenantId = getCurrentTenantId();
        // Source visibility must be checked before any relation query.
        getById(modelCode, recordId);
        return relationSupport().getRelationData(relation, recordId, queryParams, tenantId, getCurrentUserId());
    }

    @Override
    @Transactional
    public RelationOperationResult createRelations(String modelCode, String recordId,
                                                    String relationName, List<String> targetRecordIds) {
        requireDomainAction(modelCode, "update");
        BusinessResourceDataScope.unsupported();
        validateModelCode(modelCode);
        logOperation("createRelations", modelCode, relationName);
        RelationDefinition relation = DynamicDataValueMapper.findRelation(getModelDefinition(modelCode), relationName);
        ModelDefinition sourceModel = getModelDefinition(modelCode);
        RecordCommandWriterGuard.guardLegacyConditions(dynamicDataMapper, sourceModel,
                sourceModel.getTableName(), Map.of("id", recordId), "update", null,
                code -> metadataService.getModelDefinition(code).orElse(null));
        return relationSupport().createRelations(relation, recordId, targetRecordIds, getCurrentTenantId());
    }

    @Override
    @Transactional
    public RelationOperationResult removeRelations(String modelCode, String recordId,
                                                    String relationName, List<String> targetRecordIds) {
        requireDomainAction(modelCode, "update");
        BusinessResourceDataScope.unsupported();
        validateModelCode(modelCode);
        logOperation("removeRelations", modelCode, relationName);
        RelationDefinition relation = DynamicDataValueMapper.findRelation(getModelDefinition(modelCode), relationName);
        ModelDefinition sourceModel = getModelDefinition(modelCode);
        RecordCommandWriterGuard.guardLegacyConditions(dynamicDataMapper, sourceModel,
                sourceModel.getTableName(), Map.of("id", recordId), "update", null,
                code -> metadataService.getModelDefinition(code).orElse(null));
        return relationSupport().removeRelations(relation, recordId, targetRecordIds, getCurrentTenantId());
    }

    // ==================== Validation ====================

    @Override
    public ValidationResult validate(String modelCode, Map<String, Object> data, ValidationContext validationContext) {
        requireDomainAction(modelCode, "read");
        BusinessResourceDataScope.unsupported();
        validateModelCode(modelCode);

        ModelDefinition model = getModelDefinition(modelCode);
        return validationService.validateData(model, data, validationContext);
    }

    // ==================== Field Options ====================







    @Override
    @Transactional(readOnly = true)
    public List<FieldOption> getFieldOptions(String modelCode, String fieldCode, FieldOptionRequest optionRequest) {
        requireDomainAction(modelCode, "read");
        BusinessResourceDataScope.unsupported();
        return referenceOptionsQuery().getFieldOptions(modelCode,fieldCode,optionRequest);
    }

    // ==================== Export ====================

    @Override
    @Transactional(readOnly = true)
    public ExportResult exportData(String modelCode, DataExportRequest exportRequest) {
        requireDomainAction(modelCode, "read");
        BusinessResourceDataScope.unsupported();
        return dynamicDataTransferSupport().exportData(modelCode,exportRequest);
    }

    // ==================== Import ====================

    @Override
    @Transactional(isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public ImportResult importData(String modelCode, DataImportRequest importRequest) {
        requireDomainAction(modelCode, "create");
        BusinessResourceDataScope.unsupported();
        return dynamicDataTransferSupport().importData(modelCode,importRequest);
    }

    // ==================== Custom Action ====================

    @Override
    @Transactional
    public ActionExecutionResult executeCustomAction(String modelCode, String actionName, Map<String, Object> actionParams) {
        requireDomainAction(modelCode, "update");
        BusinessResourceDataScope.unsupported();
        return dynamicDataTransferSupport().executeCustomAction(modelCode,actionName,actionParams);
    }

    // 私有辅助方法
    private ModelDefinition getModelDefinition(String modelCode) {
        return metadataService.getModelDefinition(modelCode)
                .orElseThrow(() -> new MetaServiceException("Model not found: " + modelCode));
    }

    /**
     * Phase 1 guard: reject write operations against virtual models.
     *
     * <p>Virtual models (sourceType != "physical", i.e. namedQuery/endpoint/sqlView)
     * are read-only in phase 1 per design §6.4. Phase 2 will introduce a Virtual
     * Writable Model abstraction with command binding + field mapping.
     *
     * <p>Null-safe: if the model definition is not yet registered (first create
     * with auto table provisioning) or sourceType is null, treats as physical
     * and allows the write — the downstream code paths will still validate
     * existence.
     */
    private void assertWritable(String modelCode) {
        // Metadata mutations already evict modelDefinitions. Bypassing that cache here used to
        // evict and rebuild the complete model definition before every business-row write. A
        // multi-step command therefore reloaded fields and relations for each mutation.
        ModelDefinition def = metadataService.getModelDefinition(modelCode).orElse(null);
        if (def == null) {
            return;
        }
        String sourceType = def.getSourceType();
        if (sourceType != null && !"physical".equals(sourceType)) {
            throw new MetaServiceException(
                "virtual model is read-only in phase 1: " + modelCode
                + " (sourceType=" + sourceType + ")");
        }
    }

    private Map<String, Object> toColumnData(ModelDefinition model, Map<String, Object> data) {
        return DynamicDataValueMapper.toColumnData(model, data);
    }

    private Map<String, Object> toColumnDataForUpdate(ModelDefinition model, Map<String, Object> data, Map<String, Object> existingRecord) {
        return DynamicDataValueMapper.toColumnDataForUpdate(model, data, existingRecord);
    }

    private DynamicDataFileCodec fileCodec() {
        return dynamicDataTransferSupport().fileCodec();
    }

    private Path exportAsExcel(List<Map<String, Object>> data, List<String> fields,
                              Map<String, String> labels, String name, Boolean header) throws IOException {
        return dynamicDataTransferSupport().exportAsExcel(data,fields,labels,name,header);
    }

    private Path exportAsCsv(List<Map<String, Object>> data, List<String> fields,
                            Map<String, String> labels, String name, Boolean header) throws IOException {
        return dynamicDataTransferSupport().exportAsCsv(data,fields,labels,name,header);
    }

    private Path exportAsJson(List<Map<String, Object>> data, List<String> fields,
                             Map<String, String> labels, String name) throws IOException {
        return dynamicDataTransferSupport().exportAsJson(data,fields,labels,name);
    }

    private List<Map<String, Object>> parseJsonImport(Path path) throws IOException {
        return dynamicDataTransferSupport().parseJsonImport(path);
    }

    private List<Map<String, Object>> parseCsvImport(Path path, Boolean skipFirstRow) throws IOException {
        return dynamicDataTransferSupport().parseCsvImport(path,skipFirstRow);
    }

    private Map<String, Object> applyFieldMapping(Map<String, Object> row, Map<String, String> mapping) {
        return dynamicDataTransferSupport().applyFieldMapping(row,mapping);
    }

    private List<SortField> mapSortFields(ModelDefinition model, List<SortField> sortFields) {
        return dynamicDataListingSupport().mapSortFields(model,sortFields);
    }

    // ==================== Joint Sub-Table Save ====================

    @Override
    @Transactional(isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ)
    public JointSubTableSaveResponse saveWithRelations(String modelCode, JointSubTableSaveRequest request) {
        requireDomainAction(modelCode, "update");
        BusinessResourceDataScope.unsupported();
        return dynamicJointSaveSupport().saveWithRelations(modelCode,request);
    }

    /**
     * Find relation by name (supports both relation name and target model code)
     */
    private RelationDefinition findRelationByName(ModelDefinition model, String relationName) {
        return dynamicJointSaveSupport().findRelationByName(model,relationName);
    }

    /**
     * Delete existing child records for a relation
     */
    private void deleteExistingChildRecords(RelationDefinition relation, String masterId) {
        dynamicJointSaveSupport().deleteExistingChildRecords(relation,masterId);
    }

    private DynamicReferenceOptionsQuery referenceOptionsQuery() {
        return new DynamicReferenceOptionsQuery(dynamicDataMapper, metadataService, readSupport(), this::getModelDefinition);
    }

    private DynamicScopedWriteSupport dynamicScopedWriteSupport() {
        return new DynamicScopedWriteSupport(dynamicDataMapper, dataPermissionEngine, dataDomainService, metadataService);
    }

    private DynamicDataTransferSupport dynamicDataTransferSupport() {
        return new DynamicDataTransferSupport(queryBuilderService, dynamicDataMapper, objectMapper, dataPermissionEngine, fieldMaskService, dataDomainService, fieldPermissionService, DynamicDataServiceImpl::buildFieldLabelMap, DynamicDataServiceImpl::materializeReferenceDisplayValues, this::applyFieldPermissionFilter, this::currentMemberIdForFieldPermissions, this::resolveEnrichmentTarget, this::enrichReferenceDisplayFields, this::appendScopedBulkFilter, this::getModelDefinition, this::assertWritable, this::toColumnData, this::mapSortFields, (code, input) -> inRowTransaction(() -> create(code, input)));
    }

    private DynamicJointSaveSupport dynamicJointSaveSupport() {
        return new DynamicJointSaveSupport(metadataService, dynamicDataMapper,
                (code, input) -> inRowTransaction(() -> create(code, input)),
                (code, pid, input) -> inRowTransaction(() -> update(code, pid, input)),
                this::getModelDefinition, this::assertWritable, this::deleteJointChildren);
    }

    private void deleteJointChildren(RelationDefinition relation, String masterId) {
        inRowTransaction(() -> {
            String code = relation.getTargetModel();
            ModelDefinition model = getModelDefinition(code);
            ModelMutationGuard.assertDeleteAllowed(model);
            FieldDefinition field = model.getFields().stream()
                    .filter(candidate -> relation.getTargetField().equals(candidate.getCode()))
                    .findFirst().orElseThrow(() -> new MetaServiceException("Unknown joint replacement field"));
            if (field.isVirtual() || field.isJsonbVirtual()) {
                throw new MetaServiceException("Joint replacement requires a stored relation field");
            }
            String column = field.getColumnName() != null ? field.getColumnName() : field.getCode();
            String table = metadataService.getTableName(code);
            SqlSafetyUtils.validateIdentifier(table, "joint replacement table");
            SqlSafetyUtils.validateIdentifier(column, "joint replacement column");
            var rows = dynamicDataMapper.selectRelationChildrenForUpdate(
                    table, column, getCurrentTenantId(), masterId, model.isSoftDelete());
            for (var row : rows) {
                if (row.get("pid") == null) throw new MetaServiceException("Joint replacement row has no PID");
                delete(code, row.get("pid").toString());
            }
            return null;
        });
    }

    private DynamicDataBatchSupport dynamicDataBatchSupport() {
        return new DynamicDataBatchSupport(metadataService, validationService, typeSystemManager, dynamicDataMapper, dataPermissionEngine, dataDomainService, payloadTemporalNormalizer, this::getById, (code, input) -> inRowTransaction(() -> create(code, input)), this::convertDataTypes, this::filterVirtualFields, this::stripNonWritableFields, this::ensureTableExists, (code, inputId, input) -> inRowTransaction(() -> update(code, inputId, input)), this::appendScopedBulkFilter, this::getModelDefinition, this::assertWritable, this::toColumnData, this::notifyModelMutation, this::delete, applicationContext.getBean(NativeRecordFieldAuthorization.class), nativeReadFields);
    }

    private DynamicDataListingSupport dynamicDataListingSupport() {
        return new DynamicDataListingSupport(queryBuilderService, namedQueryService, secureSqlRewriter, dynamicDataMapper, dataPermissionEngine, fieldMaskService, dataDomainService, metaModelMapper, executorRegistry, nativeReadFields, this::enrichAuditUsersBeforeFieldPermissionFilter, this::enrichListRecords, this::enrichAuditUserDisplayFields, this::getModelDefinition);
    }
}
