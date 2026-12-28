package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.common.constant.ResponseCode;
import com.auraboot.framework.exception.BusinessException;
import com.auraboot.framework.meta.dto.CommandExecuteRequest;
import com.auraboot.framework.meta.dto.ModelDefinition;
import com.auraboot.framework.meta.entity.CommandDefinition;
import com.auraboot.framework.meta.entity.payload.DocumentFlowConfig;
import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import com.auraboot.framework.meta.service.DataDomainService;
import com.auraboot.framework.meta.service.DataPermissionEngine;
import com.auraboot.framework.meta.service.DocumentFlowService;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.meta.service.MetaModelService;
import com.auraboot.framework.meta.util.JsonbFieldHelper;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.extern.slf4j.Slf4j;
import org.springframework.expression.EvaluationContext;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;
import org.springframework.util.StringUtils;

import java.math.BigDecimal;
import java.math.RoundingMode;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * Handles side effect operations for the command execution pipeline.
 * Side effects create/update related records based on conditions in executionConfig.
 *
 * @author AuraBoot Team
 * @since 2.4.0
 */
@Slf4j
@Component
public class CommandSideEffectExecutor {

    private static final String LEGACY_RECORD_ID_PLACEHOLDER = "record" + "Id";

    private final DynamicDataMapper dynamicDataMapper;
    private final DynamicDataService dynamicDataService;
    private final MetaModelService metaModelService;
    private final CommandSpelEvaluator spelEvaluator;
    private final DocumentFlowService documentFlowService;
    private final ObjectMapper objectMapper;
    private final DataPermissionEngine dataPermissionEngine;
    private final DataDomainService dataDomainService;
    private final CommandModelMutationSupport modelMutations;

    @Autowired
    public CommandSideEffectExecutor(
            DynamicDataMapper dynamicDataMapper,
            DynamicDataService dynamicDataService,
            MetaModelService metaModelService,
            CommandSpelEvaluator spelEvaluator,
            DocumentFlowService documentFlowService,
            ObjectMapper objectMapper,
            DataPermissionEngine dataPermissionEngine,
            DataDomainService dataDomainService, CommandModelMutationSupport modelMutations) {
        this.dynamicDataMapper = dynamicDataMapper;
        this.dynamicDataService = dynamicDataService;
        this.metaModelService = metaModelService;
        this.spelEvaluator = spelEvaluator;
        this.documentFlowService = documentFlowService;
        this.objectMapper = objectMapper;
        this.dataPermissionEngine = dataPermissionEngine;
        this.dataDomainService = dataDomainService;
        this.modelMutations = modelMutations;
    }

    CommandSideEffectExecutor(
            DynamicDataMapper dynamicDataMapper,
            DynamicDataService dynamicDataService,
            MetaModelService metaModelService,
            CommandSpelEvaluator spelEvaluator,
            DocumentFlowService documentFlowService,
            ObjectMapper objectMapper, CommandModelMutationSupport modelMutations) {
        this(dynamicDataMapper, dynamicDataService, metaModelService, spelEvaluator,
                documentFlowService, objectMapper, null, null, modelMutations);
    }

    /**
     * Execute side effect phase based on executionConfig.sideEffects configuration.
     */
    @SuppressWarnings("unchecked")
    public void executeSideEffectPhase(Map<String, Object> execConfig, Map<String, Object> payload,
            Long tenantId, Long userId, CommandDefinition command, CommandExecuteRequest request,
            Map<String, Object> fieldMapResults, Map<String, Object> beforeSnapshot) {
        boolean deleting = request != null && "delete".equalsIgnoreCase(request.getOperationType());
        deleting = deleting || (execConfig != null && "delete".equalsIgnoreCase(String.valueOf(execConfig.get("type"))));
        boolean hasEffects = execConfig != null && execConfig.get("sideEffects") instanceof List<?> effects && !effects.isEmpty();
        if (!deleting || !hasEffects) {
            executeSideEffectPhase(execConfig, payload, tenantId, userId, command, request, fieldMapResults);
            return;
        }
        // The row is already deleted. Only its host-captured preimage may identify
        // an aggregate parent; caller payload fields must not redirect the rollup.
        if (request == null || !StringUtils.hasText(request.getTargetRecordId()) || beforeSnapshot == null
                || tenantId == null || !(beforeSnapshot.get("tenant_id") instanceof Number actualTenant)
                || new BigDecimal(actualTenant.toString()).compareTo(BigDecimal.valueOf(tenantId)) != 0) {
            throw new IllegalStateException("Delete side-effect snapshot is unavailable or mismatched");
        }
        var target = CommandExecutorUtils.resolveRecordIdColumn(request.getTargetRecordId());
        Object snapshotId = beforeSnapshot.get(target.getKey());
        if (snapshotId == null || !String.valueOf(target.getValue()).equals(String.valueOf(snapshotId)))
            throw new IllegalStateException("Delete side-effect snapshot is unavailable or mismatched");
        Map<String,Object> trusted = new HashMap<>(payload);
        trusted.putAll(beforeSnapshot);
        executeSideEffectPhase(execConfig, trusted, tenantId, userId, command, request, fieldMapResults);
    }

    public void executeSideEffectPhase(Map<String, Object> execConfig, Map<String, Object> payload,
                                Long tenantId, Long userId, CommandDefinition command,
                                CommandExecuteRequest request,
                                Map<String, Object> fieldMapResults) {
        if (execConfig == null || !execConfig.containsKey("sideEffects")) {
            return;
        }

        List<Map<String, Object>> sideEffects = (List<Map<String, Object>>) execConfig.get("sideEffects");
        if (sideEffects == null || sideEffects.isEmpty()) {
            return;
        }

        // Build context for variable resolution (merge fieldMapResults so ${recordPid} works for CREATE)
        Map<String, Object> currentRecord = buildCurrentRecordContext(payload, tenantId, command, request, fieldMapResults);

        for (Map<String, Object> effect : sideEffects) {
            String condition = (String) effect.get("condition");

            // Evaluate condition (if present)
            if (condition != null && !condition.isEmpty()) {
                EvaluationContext spelContext = spelEvaluator.buildSpelContext(payload);
                try {
                    Boolean result = spelEvaluator.evaluate(condition, spelContext, Boolean.class);
                    if (result == null || !result) {
                        continue; // Skip this side effect
                    }
                } catch (Exception e) {
                    log.warn("Failed to evaluate sideEffect condition '{}': {}", condition, e.getMessage());
                    continue;
                }
            }

            // Support both flat format (action/targetModel/fieldMapping) and nested format (actions[])
            String flatAction = (String) effect.get("action");
            if (flatAction == null) {
                flatAction = (String) effect.get("type");
            }
            if (flatAction != null) {
                // Flat format: single action per effect
                String targetModel = (String) effect.get("targetModel");
                if (targetModel == null) targetModel = (String) effect.get("modelCode");
                Map<String, Object> fieldMapping = (Map<String, Object>) effect.get("fieldMapping");
                if (fieldMapping == null) fieldMapping = (Map<String, Object>) effect.get("updateFields");
                if (fieldMapping == null) fieldMapping = (Map<String, Object>) effect.get("fields");
                // A document_flow names its target inside documentFlow, not on the effect itself.
                if (targetModel == null && !"document_flow".equals(flatAction)) continue;
                switch (flatAction) {
                    case "create_record" -> executeSideEffectCreate(targetModel, fieldMapping,
                            currentRecord, tenantId, userId);
                    case "update_record" -> {
                        String targetIdField = (String) effect.get("targetIdField");
                        if (targetIdField == null) targetIdField = (String) effect.get("targetRecordField");
                        executeSideEffectUpdate(targetModel, targetIdField, fieldMapping,
                                currentRecord, tenantId);
                    }
                    case "batch_create_record", "batch_create_records" -> {
                        String sourceField = (String) effect.get("sourceField");
                        executeBatchCreate(targetModel, sourceField, fieldMapping,
                                currentRecord, tenantId, userId);
                    }
                    case "batch_update_record", "batch_update_records" -> {
                        String sourceField = (String) effect.get("sourceField");
                        String targetIdField = (String) effect.get("targetIdField");
                        if (targetIdField == null) targetIdField = (String) effect.get("targetRecordField");
                        executeBatchUpdate(targetModel, sourceField, targetIdField, fieldMapping,
                                currentRecord, tenantId);
                    }
                    case "aggregate" -> executeSideEffectAggregate(targetModel, fieldMapping,
                            currentRecord, tenantId, effect);
                    case "document_flow" -> {
                        String sourceRecordId = (String) currentRecord.get("id");
                        String modelCode = command.getModelCode();
                        executeDocumentFlow(modelCode, sourceRecordId, tenantId, effect);
                    }
                    default -> log.warn("Unknown sideEffect action: {}", flatAction);
                }
            } else {
                // Nested format: actions[] array per effect
                List<Map<String, Object>> actions = (List<Map<String, Object>>) effect.get("actions");
                if (actions == null) continue;
                for (Map<String, Object> actionDef : actions) {
                    String actionType = (String) actionDef.get("type");
                    if (actionType == null) actionType = (String) actionDef.get("action");
                    String targetModel = (String) actionDef.get("modelCode");
                    if (targetModel == null) targetModel = (String) actionDef.get("targetModel");
                    Map<String, Object> fieldMapping = (Map<String, Object>) actionDef.get("fields");
                    if (fieldMapping == null) fieldMapping = (Map<String, Object>) actionDef.get("fieldMapping");
                    if (actionType == null || targetModel == null && !"document_flow".equals(actionType)) continue;
                    switch (actionType) {
                        case "create_record" -> executeSideEffectCreate(targetModel, fieldMapping,
                                currentRecord, tenantId, userId);
                        case "update_record" -> {
                            String targetIdField = (String) actionDef.get("targetIdField");
                            if (targetIdField == null) targetIdField = (String) actionDef.get("targetRecordField");
                            executeSideEffectUpdate(targetModel, targetIdField, fieldMapping,
                                    currentRecord, tenantId);
                        }
                        case "batch_create_record", "batch_create_records" -> {
                            String sourceField = (String) actionDef.get("sourceField");
                            executeBatchCreate(targetModel, sourceField, fieldMapping,
                                    currentRecord, tenantId, userId);
                        }
                        case "batch_update_record", "batch_update_records" -> {
                            String sourceField = (String) actionDef.get("sourceField");
                            String targetIdField = (String) actionDef.get("targetIdField");
                            if (targetIdField == null) targetIdField = (String) actionDef.get("targetRecordField");
                            executeBatchUpdate(targetModel, sourceField, targetIdField, fieldMapping,
                                    currentRecord, tenantId);
                        }
                        case "aggregate" -> executeSideEffectAggregate(targetModel, fieldMapping,
                                currentRecord, tenantId, actionDef);
                        case "document_flow" -> {
                            String sourceRecordId = (String) currentRecord.get("id");
                            String modelCode = command.getModelCode();
                            executeDocumentFlow(modelCode, sourceRecordId, tenantId, actionDef);
                        }
                        default -> log.warn("Unknown sideEffect action: {}", actionType);
                    }
                }
            }
        }
    }

    /**
     * Create a new record as a side effect.
     * Also used by PostActionExecutor for CREATE_RECORD post actions.
     */
    public void executeSideEffectCreate(String targetModel, Map<String, Object> fieldMapping,
                                  Map<String, Object> currentRecord,
                                  Long tenantId, Long userId) {
        if (fieldMapping == null) return;

        Map<String, Object> data = resolveFieldMapping(fieldMapping, currentRecord);
        // The data service sets tenant_id from the authenticated tenant. A payload that carries
        // it is a caller-submitted system field, which the native field authorization refuses
        // for a write outside the command's permit scope.

        try {
            dynamicDataService.create(targetModel, data);
            log.info("SIDE_EFFECT CREATE_RECORD: created record in {}", targetModel);
        } catch (Exception e) {
            log.error("SIDE_EFFECT CREATE_RECORD failed for {}: {}", targetModel, e.getMessage());
            throw new BusinessException(ResponseCode.BadParam,
                    "Side effect failed: create " + targetModel + ": " + e.getMessage());
        }
    }

    /**
     * Execute a DOCUMENT_FLOW side effect: create downstream document(s) from the source record.
     * The effect config must contain a "documentFlow" object that maps to {@link DocumentFlowConfig}.
     *
     * <p>Example sideEffect config:</p>
     * <pre>{@code
     * {
     *   "action": "document_flow",
     *   "documentFlow": {
     *     "targetModelCode": "inv_outbound_order",
     *     "fieldMapping": {
     *       "ioo_source_order": "${recordPid}",
     *       "ioo_status": "'pending'"
     *     },
     *     "lineMapping": {
     *       "sourceLineModel": "sales_order_line",
     *       "sourceForeignKey": "sol_order_id",
     *       "targetLineModel": "inv_outbound_order_line",
     *       "targetForeignKey": "iool_order_id",
     *       "fieldMapping": {
     *         "iool_product": "${line.sol_product}",
     *         "iool_qty": "${line.sol_qty}"
     *       }
     *     }
     *   }
     * }
     * }</pre>
     */
    @SuppressWarnings("unchecked")
    private void executeDocumentFlow(String sourceModelCode, String sourceRecordId,
                                      Long tenantId, Map<String, Object> effectConfig) {
        Object flowConfigObj = effectConfig.get("documentFlow");
        if (flowConfigObj == null) {
            log.warn("DOCUMENT_FLOW sideEffect missing 'documentFlow' config");
            return;
        }

        DocumentFlowConfig flowConfig;
        try {
            flowConfig = objectMapper.convertValue(flowConfigObj, DocumentFlowConfig.class);
        } catch (Exception e) {
            log.error("DOCUMENT_FLOW: failed to parse documentFlow config: {}", e.getMessage());
            throw new BusinessException(ResponseCode.BadParam,
                    "Document flow config parse error: " + e.getMessage());
        }

        String createdId = documentFlowService.executeFlow(sourceModelCode, sourceRecordId, tenantId, flowConfig);
        log.info("DOCUMENT_FLOW: created {} #{} from {} #{}",
                flowConfig.getTargetModelCode(), createdId, sourceModelCode, sourceRecordId);
    }

    private void executeSideEffectUpdate(String targetModel, String targetIdField,
                                          Map<String, Object> fieldMapping,
                                          Map<String, Object> currentRecord,
                                          Long tenantId) {
        if (fieldMapping == null) return;

        // Resolve target record ID from current record
        Object targetRecordIdObj = null;
        if (targetIdField != null && currentRecord != null) {
            targetRecordIdObj = currentRecord.get(targetIdField);
        }

        if (targetRecordIdObj == null) {
            log.warn("SIDE_EFFECT UPDATE_RECORD: cannot resolve target record ID from field '{}'", targetIdField);
            return;
        }

        try {
            assertMutableTarget(targetModel, "updated by a side effect");
            String tableName = metaModelService.getTableName(targetModel);
            String recordIdVal = targetRecordIdObj.toString();
            var idEntry = CommandExecutorUtils.resolveRecordIdColumn(recordIdVal);
            Map<String, Object> targetRecord = loadTargetRecord(targetModel, tableName, idEntry.getKey(), idEntry.getValue(), tenantId);
            Map<String, Object> evaluationContext = new HashMap<>();
            if (targetRecord != null) {
                evaluationContext.putAll(targetRecord);
            }
            if (currentRecord != null) {
                evaluationContext.putAll(currentRecord);
            }
            Map<String, Object> data = resolveFieldMapping(fieldMapping, evaluationContext);
            assertFieldWriters(targetModel, data.keySet());
            Map<String, Object> conditions = Map.of("tenant_id", tenantId, idEntry.getKey(), idEntry.getValue());
            // Route through jsonb-aware update to prevent PSQLException when any updated
            // column is of PostgreSQL type jsonb (BUG-2: side-effect path was the only
            // command-pipeline path that still called plain update without ::jsonb cast).
            Set<String> jsonbCols = resolveJsonbColumns(targetModel, tableName);
            int updated = executeScopedUpdate(
                    tableName, targetModel, idEntry, data, tenantId, jsonbCols, conditions);
            if (updated == 0) {
                log.warn("SIDE_EFFECT UPDATE_RECORD: no record found to update in {} with {}={}", targetModel, idEntry.getKey(), recordIdVal);
            }
            log.info("SIDE_EFFECT UPDATE_RECORD: updated {} record(s) in {} ({}={})", updated, targetModel, idEntry.getKey(), recordIdVal);
        } catch (org.springframework.security.access.AccessDeniedException | com.auraboot.framework.exception.ConflictException e) {
            throw e;
        } catch (Exception e) {
            log.error("SIDE_EFFECT UPDATE_RECORD failed for {}: {}",
                    targetModel, e.getMessage());
            throw new BusinessException(ResponseCode.BadParam,
                    "Side effect failed: update " + targetModel + ": " + e.getMessage());
        }
    }

    private Map<String, Object> loadTargetRecord(String modelCode, String tableName, String idColumn, Object recordId, Long tenantId) {
        if (com.auraboot.framework.application.security.MachineDataAccessContext.isActive()) {
            return dynamicDataService.getById(modelCode, String.valueOf(recordId));
        }
        CommandExecutorUtils.validateSqlIdentifier(tableName, "SIDE_EFFECT UPDATE_RECORD table");
        CommandExecutorUtils.validateSqlIdentifier(idColumn, "SIDE_EFFECT UPDATE_RECORD id column");
        String sql = "SELECT * FROM " + tableName
                + " WHERE tenant_id = #{params.tenantId} AND " + idColumn + " = #{params.recordId} LIMIT 1";
        List<Map<String, Object>> rows = dynamicDataMapper.selectByQuery(sql, Map.of(
                "tenantId", tenantId,
                "recordId", recordId
        ));
        if (rows == null || rows.isEmpty()) {
            return null;
        }
        return rows.get(0);
    }

    private int executeScopedUpdate(
            String tableName,
            String modelCode,
            Map.Entry<String, Object> idEntry,
            Map<String, Object> data,
            Long tenantId,
            Set<String> jsonbColumns,
            Map<String, Object> legacyConditions) {
        if (data == null || data.isEmpty()) return 0;
        ModelDefinition writerModel = metaModelService.getModelDefinition(modelCode).orElse(null);
        RecordCommandWriterGuard.assertInputAllowed(writerModel, data, "update");
        RecordCommandWriterGuard.guardParentInput(dynamicDataMapper, writerModel, code -> metaModelService.getModelDefinition(code).orElse(null), data);

        if (com.auraboot.framework.application.security.MachineDataAccessContext.isActive()) {
            // Reuse the complete machine boundary, including field grants and prospective row policy.
            dynamicDataService.update(modelCode, String.valueOf(idEntry.getValue()), new LinkedHashMap<>(data));
            return 1;
        }
        ModelDefinition model = metaModelService.getModelDefinition(modelCode).orElse(null);
        if (model != null) {
            Long expectedVersion = com.auraboot.framework.application.security.MachineDataAccessContext
                    .expectedVersion(modelCode, String.valueOf(idEntry.getValue()));
            if (expectedVersion == null) expectedVersion = MetaContext.getCommandExpectedVersion(modelCode, String.valueOf(idEntry.getValue()));
            Map<String, Object> updateData = new LinkedHashMap<>(data);
            updateData.remove("row_version");
            updateData.put("updated_at", java.time.Instant.now());
            int affected = new DynamicScopedWriteSupport(dynamicDataMapper, dataPermissionEngine, dataDomainService, metaModelService)
                    .executeScopedUpdate(model, modelCode, idEntry.getKey(), idEntry.getValue(), updateData, jsonbColumns, expectedVersion);
            if (affected == 0 && expectedVersion != null) {
                throw new com.auraboot.framework.exception.ConflictException("Side effect target changed after authorization");
            }
            if (affected > 1) throw new IllegalStateException("Side effect identity affected more than one row");
            if (affected == 1) {
                modelMutations.observe(modelCode, idEntry, tenantId,
                        com.auraboot.framework.meta.service.ModelMutationObserver.Operation.UPDATED);
                MetaContext.advanceCommandExpectedVersion(modelCode, String.valueOf(idEntry.getValue()));
            }
            return affected;
        }
        if (!shouldUseScopedWrite()) {
            return jsonbColumns == null || jsonbColumns.isEmpty()
                    ? dynamicDataMapper.update(tableName, data, legacyConditions)
                    : dynamicDataMapper.updateWithJsonb(tableName, data, legacyConditions, jsonbColumns);
        }
        if (data == null || data.isEmpty()) {
            return 0;
        }
        CommandExecutorUtils.validateSqlIdentifier(tableName, "SIDE_EFFECT update table");
        CommandExecutorUtils.validateSqlIdentifier(idEntry.getKey(), "SIDE_EFFECT update id column");

        Map<String, Object> params = new LinkedHashMap<>();
        StringBuilder sql = new StringBuilder("UPDATE ")
                .append(tableName)
                .append(" SET ");
        int index = 0;
        for (Map.Entry<String, Object> entry : data.entrySet()) {
            CommandExecutorUtils.validateSqlIdentifier(entry.getKey(), "SIDE_EFFECT update column");
            if (index > 0) {
                sql.append(", ");
            }
            String paramName = "set" + index;
            if (jsonbColumns != null && jsonbColumns.contains(entry.getKey())) {
                sql.append(entry.getKey()).append(" = #{params.").append(paramName)
                        .append(",jdbcType=OTHER,typeHandler=com.auraboot.framework.application.database.mybatis.JsonbStringTypeHandler}::jsonb");
            } else {
                sql.append(entry.getKey()).append(" = #{params.").append(paramName).append("}");
            }
            Object parameterValue = entry.getValue();
            if (jsonbColumns != null && jsonbColumns.contains(entry.getKey())
                    && parameterValue != null && !(parameterValue instanceof String)) {
                parameterValue = com.auraboot.framework.meta.util.JsonbFieldHelper.toJsonString(parameterValue);
            }
            params.put(paramName, parameterValue);
            index++;
        }

        params.put("recordId", idEntry.getValue());
        params.put("tenantId", tenantId);
        sql.append(" WHERE ")
                .append(idEntry.getKey())
                .append(" = #{params.recordId}")
                .append(" AND tenant_id = #{params.tenantId}");
        RecordMutationLockGuard.guardTargets(dynamicDataMapper, writerModel,
                code -> metaModelService.getModelDefinition(code).orElse(null),
                Boolean.TRUE.equals(data.get("deleted_flag")) ? "delete" : "update",
                RecordMutationLockGuard.targetConditions(idEntry.getKey(), idEntry.getValue(), tenantId), data);
        RecordCommandWriterGuard.appendStoredPredicate(sql, writerModel,
                Boolean.TRUE.equals(data.get("deleted_flag")) ? "delete" : "update", code -> metaModelService.getModelDefinition(code).orElse(null));
        RecordCommandWriterGuard.appendMarkerInvariant(sql, writerModel, data);
        appendScopedWriteGuards(sql, tenantId, modelCode, "update");

        int updated = dynamicDataMapper.updateByQuery(sql.toString(), params);
        if (updated == 0 && RecordCommandWriterGuard.hasPolicy(writerModel))
            throw new com.auraboot.framework.exception.ConflictException("SIDE_EFFECT update refused: ownership or target scope changed");
        return updated;
    }

    private boolean shouldUseScopedWrite() {
        if (MetaContext.hasCommandPermitScope()) {
            return true;
        }
        return dataPermissionEngine != null
                && dataDomainService != null
                && MetaContext.exists()
                && MetaContext.getCurrentUserId() != null;
    }

    private void appendScopedWriteGuards(StringBuilder sql, Long tenantId, String modelCode, String operation) {
        Long userId = MetaContext.getCurrentUserId();
        String permitFilter = CommandPermitDataAccess.rowFilter(modelCode, userId);
        if (permitFilter != null) {
            appendScopedFilter(sql, permitFilter);
            return;
        }
        try {
            String rowFilter = DynamicDataQueryScope.rowFilter(tenantId, modelCode, userId,
                    () -> dataPermissionEngine.buildRowFilter(tenantId, modelCode, userId));
            appendScopedFilter(sql, rowFilter);
        } catch (Exception e) {
            log.error("Failed to apply row-level data permission for SIDE_EFFECT {} on model {}",
                    operation, modelCode, e);
            throw new BusinessException(ResponseCode.FORBIDDEN,
                    "Data permission evaluation failed for model: " + modelCode);
        }

        try {
            String domainFilter = DynamicDataQueryScope.domainFilter(tenantId, modelCode, userId,
                    () -> dataDomainService.buildDomainFilter(modelCode, userId));
            appendScopedFilter(sql, domainFilter);
        } catch (Exception e) {
            log.error("Failed to apply domain filter for SIDE_EFFECT {} on model {}",
                    operation, modelCode, e);
            throw new BusinessException(ResponseCode.FORBIDDEN,
                    "Data domain filter evaluation failed for model: " + modelCode);
        }
    }

    private void appendScopedFilter(StringBuilder sql, String filter) {
        if (filter == null || filter.isBlank()) {
            return;
        }
        String normalized = filter.trim();
        if (normalized.regionMatches(true, 0, "AND ", 0, 4)) {
            normalized = normalized.substring(4).trim();
        } else if (normalized.regionMatches(true, 0, "WHERE ", 0, 6)) {
            normalized = normalized.substring(6).trim();
        }
        if (normalized.isBlank()) {
            return;
        }
        rejectStatementInjectionMarkers(normalized);
        sql.append(" AND ").append(normalized);
    }

    private void rejectStatementInjectionMarkers(String filter) {
        if (filter.contains(";") || filter.contains("--") || filter.contains("/*") || filter.contains("*/")) {
            throw new BusinessException(ResponseCode.BadParam, "Unsafe DataScope filter for SIDE_EFFECT write");
        }
    }

    /**
     * Resolve field mapping values. Supports:
     * - "$current.fieldName" -> resolve from current record
     * - "${recordPid}" -> current public record pid
     * - "${fieldName}" -> template format resolution
     * - Plain values -> use as-is
     */
    Map<String, Object> resolveFieldMapping(Map<String, Object> fieldMapping,
                                              Map<String, Object> currentRecord) {
        Map<String, Object> resolved = new HashMap<>();
        for (Map.Entry<String, Object> entry : fieldMapping.entrySet()) {
            Object value = entry.getValue();
            if (value instanceof String strValue) {
                if (strValue.startsWith("$current.")) {
                    // Legacy format: $current.fieldName
                    String fieldName = strValue.substring("$current.".length());
                    value = currentRecord != null ? currentRecord.get(fieldName) : null;
                } else if (strValue.startsWith("${") && strValue.endsWith("}")) {
                    // Template format: ${fieldName}, ${recordPid}, or ${SpEL expression}
                    String inner = strValue.substring(2, strValue.length() - 1).trim();
                    if ("recordPid".equals(inner) || "pid".equals(inner)) {
                        value = resolveCurrentRecordPid(currentRecord);
                    } else if (LEGACY_RECORD_ID_PLACEHOLDER.equals(inner)) {
                        value = null;
                    } else if (inner.matches("^[a-zA-Z_][a-zA-Z0-9_]*$")) {
                        // Simple field reference
                        value = currentRecord != null ? currentRecord.get(inner) : null;
                    } else {
                        // SpEL expression (arithmetic, function calls, etc.)
                        value = evaluateSpelExpression(inner, currentRecord);
                    }
                }
            }
            resolved.put(entry.getKey(), value);
        }
        return resolved;
    }

    /**
     * Evaluate a SpEL expression against the current record context.
     * Used for arithmetic expressions in field mappings like ${cc_contract_amount + cc_change_amount}.
     */
    private Object evaluateSpelExpression(String expression, Map<String, Object> context) {
        if (context == null) return null;
        try {
            EvaluationContext ctx = spelEvaluator.buildSpelContext(context);
            return spelEvaluator.evaluate(expression, ctx);
        } catch (Exception e) {
            log.warn("SpEL evaluation failed for sideEffect field mapping '{}': {}", expression, e.getMessage());
            return null;
        }
    }

    private static final Set<String> SUPPORTED_AGGREGATE_FUNCTIONS = Set.of("sum", "count", "avg", "max", "min");

    /**
     * Execute an AGGREGATE side effect: aggregate a child model's field and write the result to the parent.
     * Config keys: childModel, childField, parentField, parentFk, function (default SUM).
     * Supported functions: SUM, COUNT, AVG, MAX, MIN.
     */
    @SuppressWarnings("unchecked")
    void executeSideEffectAggregate(String targetModel, Map<String, Object> fieldMapping,
                                     Map<String, Object> currentRecord, Long tenantId,
                                     Map<String, Object> effectConfig) {
        String childModel = (String) effectConfig.get("childModel");
        String childField = (String) effectConfig.get("childField");
        String parentField = (String) effectConfig.get("parentField");
        String parentFk = (String) effectConfig.get("parentFk");
        String function = (String) effectConfig.getOrDefault("function", "sum");

        if (childModel == null || childField == null || parentField == null || parentFk == null) {
            log.warn("AGGREGATE sideEffect missing required config fields (childModel, childField, parentField, parentFk)");
            return;
        }

        if (!SUPPORTED_AGGREGATE_FUNCTIONS.contains(function)) {
            log.warn("AGGREGATE sideEffect: unsupported function '{}', supported: {}", function, SUPPORTED_AGGREGATE_FUNCTIONS);
            return;
        }

        // Get parent ID from current record via the foreign key field
        Object parentIdObj = currentRecord != null ? currentRecord.get(parentFk) : null;
        if (parentIdObj == null) {
            log.warn("AGGREGATE sideEffect: parentFk '{}' not found in current record", parentFk);
            return;
        }
        String parentId = parentIdObj.toString();

        // Query all child records matching the parent FK
        String childTable = metaModelService.getTableName(childModel);
        CommandExecutorUtils.validateSqlIdentifier(childField, "AGGREGATE childField");
        CommandExecutorUtils.validateSqlIdentifier(parentFk, "AGGREGATE parentFk");
        CommandExecutorUtils.validateSqlIdentifier(parentField, "AGGREGATE parentField");

        String sql = "SELECT " + childField + " FROM " + childTable
                + " WHERE " + parentFk + " = #{params.parentId} AND tenant_id = #{params.tenantId}";

        // Deleted children remain physically present until retention cleanup.
        if (metaModelService.getModelDefinition(childModel).map(ModelDefinition::isSoftDelete).orElse(false)) {
            sql += " AND deleted_flag = FALSE";
        }

        // Optional childFilter: static SQL condition appended to the WHERE clause
        String childFilter = (String) effectConfig.get("childFilter");
        if (childFilter != null && !childFilter.isBlank()) {
            CommandExecutorUtils.validateSqlFragment(childFilter, "AGGREGATE childFilter");
            sql += " AND (" + childFilter + ")";
        }

        List<Map<String, Object>> children = dynamicDataMapper.selectByQuery(
                sql, Map.of("parentId", parentId, "tenantId", tenantId));

        // Collect non-null numeric values from child rows
        List<BigDecimal> values = new ArrayList<>();
        if (children == null) {
            children = List.of();
        }
        for (Map<String, Object> child : children) {
            if (child == null) continue;
            Object val = child.get(childField);
            if (val instanceof BigDecimal bd) {
                values.add(bd);
            } else if (val instanceof Number n) {
                values.add(BigDecimal.valueOf(n.doubleValue()));
            } else if (val instanceof String s) {
                try {
                    values.add(new BigDecimal(s));
                } catch (NumberFormatException ignored) {
                    // skip non-numeric strings
                }
            }
            // null values are silently skipped
        }

        // Compute aggregate result based on function
        BigDecimal result = computeAggregate(function, values);

        // Update parent record
        assertMutableTarget(targetModel, "updated by an aggregate side effect");
        assertFieldWriters(targetModel, Set.of(parentField));
        String parentTable = metaModelService.getTableName(targetModel);
        var idEntry = CommandExecutorUtils.resolveRecordIdColumn(parentId);
        executeScopedUpdate(parentTable, targetModel, idEntry, Map.of(parentField, result),
                tenantId, Set.of(), Map.of("tenant_id", tenantId, idEntry.getKey(), idEntry.getValue()));

        log.info("AGGREGATE {}({}.{}) where {}={} = {} -> {}.{}",
                function, childModel, childField, parentFk, parentId, result, targetModel, parentField);
    }

    /**
     * Compute the aggregate result for the given function over a list of BigDecimal values.
     */
    static BigDecimal computeAggregate(String function, List<BigDecimal> values) {
        if (values.isEmpty()) {
            return BigDecimal.ZERO;
        }

        return switch (function) {
            case "sum" -> values.stream().reduce(BigDecimal.ZERO, BigDecimal::add);
            case "count" -> new BigDecimal(values.size());
            case "avg" -> {
                BigDecimal sum = values.stream().reduce(BigDecimal.ZERO, BigDecimal::add);
                yield sum.divide(new BigDecimal(values.size()), 4, RoundingMode.HALF_UP);
            }
            case "max" -> values.stream().reduce(BigDecimal::max).orElse(BigDecimal.ZERO);
            case "min" -> values.stream().reduce(BigDecimal::min).orElse(BigDecimal.ZERO);
            default -> BigDecimal.ZERO; // unreachable due to earlier validation
        };
    }

    /**
     * Create multiple records from an array field in the payload.
     * Iterates over the array in sourceField, creating one record per item.
     * fieldMapping supports ${item.xxx} to reference fields from each array item,
     * plus ${recordPid} and ${fieldName} for current record context.
     */
    @SuppressWarnings("unchecked")
    void executeBatchCreate(String targetModel, String sourceField,
                             Map<String, Object> fieldMapping,
                             Map<String, Object> currentRecord,
                             Long tenantId, Long userId) {
        if (fieldMapping == null || sourceField == null) {
            log.warn("BATCH_CREATE_RECORD: missing sourceField or fieldMapping");
            return;
        }

        List<Map<String, Object>> items = resolveSourceArray(sourceField, currentRecord);
        if (items == null || items.isEmpty()) {
            log.info("BATCH_CREATE_RECORD: sourceField '{}' is empty or not an array, skipping", sourceField);
            return;
        }

        int created = 0;
        for (int i = 0; i < items.size(); i++) {
            Map<String, Object> item = items.get(i);
            Map<String, Object> data = resolveItemFieldMapping(fieldMapping, currentRecord, item);
            // No tenant_id here either: see executeSideEffectCreate.

            try {
                dynamicDataService.create(targetModel, data);
                created++;
            } catch (Exception e) {
                log.error("BATCH_CREATE_RECORD failed for {} at index {}: {}", targetModel, i, e.getMessage());
                throw new BusinessException(ResponseCode.BadParam,
                        "Batch create failed for " + targetModel + " at index " + i + ": " + e.getMessage());
            }
        }

        log.info("BATCH_CREATE_RECORD: created {} record(s) in {} from sourceField '{}'",
                created, targetModel, sourceField);
    }

    /**
     * Update multiple records matching criteria from an array field in the payload.
     * Iterates over the array in sourceField; for each item, finds the target record
     * by item[targetIdField] and applies fieldMapping.
     */
    @SuppressWarnings("unchecked")
    void executeBatchUpdate(String targetModel, String sourceField, String targetIdField,
                             Map<String, Object> fieldMapping,
                             Map<String, Object> currentRecord, Long tenantId) {
        if (fieldMapping == null || sourceField == null) {
            log.warn("BATCH_UPDATE_RECORD: missing sourceField or fieldMapping");
            return;
        }
        if (targetIdField == null) {
            log.warn("BATCH_UPDATE_RECORD: missing targetIdField");
            return;
        }

        List<Map<String, Object>> items = resolveSourceArray(sourceField, currentRecord);
        if (items == null || items.isEmpty()) {
            log.info("BATCH_UPDATE_RECORD: sourceField '{}' is empty or not an array, skipping", sourceField);
            return;
        }

        assertMutableTarget(targetModel, "batch updated by a side effect");
        String tableName = metaModelService.getTableName(targetModel);
        // Resolve jsonb columns once per batch — same model/table for every row.
        Set<String> jsonbCols = resolveJsonbColumns(targetModel, tableName);
        int totalUpdated = 0;

        for (int i = 0; i < items.size(); i++) {
            Map<String, Object> item = items.get(i);

            // Resolve target record ID from the item
            Object targetRecordIdObj = item.get(targetIdField);
            if (targetRecordIdObj == null) {
                log.warn("BATCH_UPDATE_RECORD: item at index {} has no value for targetIdField '{}'", i, targetIdField);
                continue;
            }

            Map<String, Object> data = resolveItemFieldMapping(fieldMapping, currentRecord, item);
            assertFieldWriters(targetModel, data.keySet());

            try {
                String recordIdVal = targetRecordIdObj.toString();
                var idEntry = CommandExecutorUtils.resolveRecordIdColumn(recordIdVal);
                Map<String, Object> conditions = Map.of("tenant_id", tenantId, idEntry.getKey(), idEntry.getValue());
                int count = executeScopedUpdate(
                        tableName, targetModel, idEntry, data, tenantId, jsonbCols, conditions);
                if (count == 0) {
                    log.warn("BATCH_UPDATE_RECORD: no record found in {} with {}={} at index {}",
                            targetModel, idEntry.getKey(), recordIdVal, i);
                }
                totalUpdated += count;
            } catch (org.springframework.security.access.AccessDeniedException | com.auraboot.framework.exception.ConflictException e) {
                throw e;
            } catch (Exception e) {
                log.error("BATCH_UPDATE_RECORD failed for {} at index {}: {}", targetModel, i, e.getMessage());
                throw new BusinessException(ResponseCode.BadParam,
                        "Batch update failed for " + targetModel + " at index " + i + ": " + e.getMessage());
            }
        }

        log.info("BATCH_UPDATE_RECORD: updated {} record(s) in {} from sourceField '{}'",
                totalUpdated, targetModel, sourceField);
    }

    private void assertMutableTarget(String modelCode, String operation) {
        ModelDefinition model = metaModelService.getModelDefinition(modelCode).orElse(null);
        ModelMutationGuard.assertMutable(model, operation);
    }

    private void assertFieldWriters(String modelCode, Set<String> fieldCodes) {
        ModelDefinition model = metaModelService.getModelDefinition(modelCode).orElse(null);
        FieldWriterGuard.assertFieldsAllowed(model, fieldCodes);
    }

    /**
     * Extract the source array from the current record by sourceField name.
     */
    @SuppressWarnings("unchecked")
    List<Map<String, Object>> resolveSourceArray(String sourceField, Map<String, Object> currentRecord) {
        if (currentRecord == null) return null;

        Object sourceObj = currentRecord.get(sourceField);
        if (sourceObj instanceof List<?> list) {
            List<Map<String, Object>> result = new ArrayList<>();
            for (Object element : list) {
                if (element instanceof Map<?, ?> map) {
                    result.add((Map<String, Object>) map);
                } else {
                    log.warn("BATCH sideEffect: sourceField '{}' contains non-map element: {}",
                            sourceField, element);
                }
            }
            return result;
        }
        return null;
    }

    /**
     * Resolve field mapping with support for ${item.xxx} references.
     * Supports:
     * - "${item.fieldName}" -> resolve from the current array item
     * - "${recordPid}" -> current record's public pid
     * - "${fieldName}" / "$current.fieldName" -> resolve from current record
     * - Plain values -> use as-is
     */
    Map<String, Object> resolveItemFieldMapping(Map<String, Object> fieldMapping,
                                                  Map<String, Object> currentRecord,
                                                  Map<String, Object> item) {
        Map<String, Object> resolved = new HashMap<>();
        for (Map.Entry<String, Object> entry : fieldMapping.entrySet()) {
            Object value = entry.getValue();
            if (value instanceof String strValue) {
                if (strValue.startsWith("${item.") && strValue.endsWith("}")) {
                    // Item reference: ${item.fieldName}
                    String fieldName = strValue.substring("${item.".length(), strValue.length() - 1);
                    value = item != null ? item.get(fieldName) : null;
                } else if (strValue.startsWith("$current.")) {
                    // Legacy format: $current.fieldName
                    String fieldName = strValue.substring("$current.".length());
                    value = currentRecord != null ? currentRecord.get(fieldName) : null;
                } else if (strValue.startsWith("${") && strValue.endsWith("}")) {
                    // Template format: ${fieldName} or ${recordPid}
                    String fieldName = strValue.substring(2, strValue.length() - 1);
                    if ("recordPid".equals(fieldName) || "pid".equals(fieldName)) {
                        value = resolveCurrentRecordPid(currentRecord);
                    } else if (LEGACY_RECORD_ID_PLACEHOLDER.equals(fieldName)) {
                        value = null;
                    } else {
                        value = currentRecord != null ? currentRecord.get(fieldName) : null;
                    }
                }
            }
            resolved.put(entry.getKey(), value);
        }
        return resolved;
    }

    /**
     * Build a context map representing the current record.
     * Combines payload with existing record data from DB.
     * For CREATE commands, merges fieldMapResults so ${recordPid} resolves to the newly created record's pid.
     */
    public Map<String, Object> buildCurrentRecordContext(Map<String, Object> payload,
                                                    Long tenantId, CommandDefinition command,
                                                    CommandExecuteRequest request) {
        return buildCurrentRecordContext(payload, tenantId, command, request, null);
    }

    Map<String, Object> buildCurrentRecordContext(Map<String, Object> payload,
                                                    Long tenantId, CommandDefinition command,
                                                    CommandExecuteRequest request,
                                                    Map<String, Object> fieldMapResults) {
        Map<String, Object> context = new HashMap<>(payload);

        // Merge fieldMapResults (contains recordPid from FIELD_MAP INSERT for CREATE commands)
        if (fieldMapResults != null) {
            // Only merge recordPid and other metadata, not _inserted/_updated counters
            Object fmRecordPid = fieldMapResults.get("recordPid");
            if (fmRecordPid != null && !context.containsKey("id")) {
                context.put("id", coerceRecordId(fmRecordPid));
            }
            if (fmRecordPid != null && !context.containsKey("pid")) {
                context.put("pid", fmRecordPid);
            }
            if (fmRecordPid != null && !context.containsKey("recordPid")) {
                context.put("recordPid", fmRecordPid);
            }
        }

        // Merge with existing record data
        if (request != null && StringUtils.hasText(request.getTargetRecordId())) {
            Map<String, Object> existingRecord = readRecordSnapshot(tenantId, command.getModelCode(),
                    request.getTargetRecordId());
            if (existingRecord != null) {
                // Existing record values as base, payload overrides
                Map<String, Object> merged = new HashMap<>(existingRecord);
                merged.putAll(payload);
                context = merged;
            }
            // Always set id from target record
            context.put("id", coerceRecordId(request.getTargetRecordId()));
            Object pid = context.get("pid");
            if (pid == null) {
                pid = request.getTargetRecordId();
                context.put("pid", pid);
            }
            context.putIfAbsent("recordPid", pid);
        }

        return context;
    }

    private Object resolveCurrentRecordPid(Map<String, Object> currentRecord) {
        if (currentRecord == null) return null;
        Object recordPid = currentRecord.get("recordPid");
        if (recordPid != null) return recordPid;
        Object pid = currentRecord.get("pid");
        if (pid != null) return pid;
        Object id = currentRecord.get("id");
        return id;
    }

    private Object coerceRecordId(Object recordId) {
        if (recordId instanceof String recordIdStr) {
            try {
                return Long.parseLong(recordIdStr);
            } catch (NumberFormatException ignored) {
                return recordIdStr;
            }
        }
        return recordId;
    }

    /**
     * Read a full record snapshot from a dynamic table.
     */
    private Map<String, Object> readRecordSnapshot(Long tenantId, String modelCode, String recordId) {
        try {
            String tableName = metaModelService.getTableName(modelCode);
            var idEntry = CommandExecutorUtils.resolveRecordIdColumn(recordId);
            String sql = "SELECT * FROM " + tableName
                    + " WHERE tenant_id = #{params.tenantId} AND " + idEntry.getKey() + " = #{params.recordId}";
            Map<String, Object> params = Map.of("tenantId", tenantId, "recordId", idEntry.getValue());
            List<Map<String, Object>> result = dynamicDataMapper.selectByQuery(sql, params);
            if (result != null && !result.isEmpty()) {
                return result.get(0);
            }
        } catch (Exception e) {
            log.debug("Failed to read record snapshot: {}", e.getMessage());
        }
        return null;
    }

    /**
     * Resolve the set of JSONB host column names for a given model/table.
     *
     * <p>Combines two sources of truth — the registered {@link ModelDefinition} (which
     * knows field {@code dataType = "jsonb"}) and the physical PostgreSQL schema
     * (defensive fallback via {@code information_schema.columns}) — mirroring the
     * approach used by {@link CommandFieldMapExecutor#resolveJsonbColumns}.
     *
     * @param modelCode logical model code (for metadata lookup)
     * @param tableName physical table name (for information_schema fallback)
     * @return set of column names whose DB type is {@code jsonb}; empty if none
     */
    private Set<String> resolveJsonbColumns(String modelCode, String tableName) {
        Set<String> cols = new LinkedHashSet<>();
        try {
            ModelDefinition modelDef = metaModelService.getModelDefinition(modelCode).orElse(null);
            if (modelDef != null) {
                cols.addAll(JsonbFieldHelper.getJsonbHostColumns(modelDef));
            }
        } catch (Exception e) {
            log.debug("[side-effect] model metadata unavailable for {} ({}): using physical schema only", modelCode, e.getMessage());
        }
        if (StringUtils.hasText(tableName)) {
            try {
                Set<String> physical = dynamicDataMapper.findJsonbColumns(tableName);
                if (physical != null) {
                    cols.addAll(physical);
                }
            } catch (Exception e) {
                log.debug("[side-effect] physical jsonb column query failed for {}: {}", tableName, e.getMessage());
            }
        }
        return cols;
    }

}
