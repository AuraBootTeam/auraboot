package com.auraboot.framework.meta.service.impl.pipeline.phases;

import com.auraboot.framework.meta.service.impl.AsyncTaskExecutionContext;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.service.impl.pipeline.CommandAuthorizationVerdict;
import com.auraboot.framework.common.constant.ResponseCode;
import com.auraboot.framework.exception.BusinessException;
import com.auraboot.framework.plugin.extension.DataAccessorException;
import com.auraboot.framework.plugin.extension.DataAccessErrorCode;
import com.auraboot.framework.plugin.extension.AiProviderAccessorFactory;
import com.auraboot.framework.file.service.FileService;
import com.auraboot.framework.infrastructure.storage.StorageProvider;
import com.auraboot.framework.meta.dto.CommandExecuteRequest;
import com.auraboot.framework.meta.dto.FieldDefinition;
import com.auraboot.framework.meta.dto.ModelDefinition;
import com.auraboot.framework.meta.dto.PaginationResult;
import com.auraboot.framework.meta.entity.BindingRule;
import com.auraboot.framework.meta.entity.CommandDefinition;
import com.auraboot.framework.meta.exception.MetaRecordNotFoundException;
import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import com.auraboot.framework.meta.service.CommandHandler;
import com.auraboot.framework.meta.service.CommandHandlerContext;
import com.auraboot.framework.meta.service.DryRunSafe;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.meta.service.MetaModelService;
import com.auraboot.framework.meta.service.QueryCommandParams;
import com.auraboot.framework.meta.dto.AsyncTaskDTO;
import com.auraboot.framework.meta.service.CommandTaskSubmission;
import com.auraboot.framework.runtime.RuntimeIdentity;
import com.auraboot.framework.runtime.RuntimeAdmission;
import com.auraboot.framework.runtime.LocalRuntime;
import com.auraboot.framework.meta.dto.AsyncTaskSubmitRequest;
import com.auraboot.framework.meta.service.DataDomainService;
import com.auraboot.framework.meta.service.DataPermissionEngine;
import com.auraboot.framework.meta.service.impl.AsyncTaskServiceImpl;
import com.auraboot.framework.meta.service.impl.CommandHandlerAsyncTaskExecutor;
import com.auraboot.framework.meta.service.impl.CommandExecutorUtils;
import com.auraboot.framework.meta.service.impl.ExecutorReadQuery;
import com.auraboot.framework.meta.service.impl.ModelMutationGuard;
import com.auraboot.framework.meta.service.impl.FieldWriterGuard;
import com.auraboot.framework.meta.service.impl.RecordCommandWriterGuard;
import com.auraboot.framework.meta.service.impl.RecordMutationLockGuard;
import com.auraboot.framework.plugin.extension.WorkflowCapability;
import com.auraboot.framework.plugin.pf4j.WorkflowCapabilityRegistry;
import com.auraboot.framework.meta.service.impl.DynamicDataQueryScope;
import com.auraboot.framework.meta.service.impl.pipeline.CommandPhase;
import com.auraboot.framework.meta.service.impl.pipeline.CommandPermitPlan;
import com.auraboot.framework.meta.service.impl.pipeline.CommandPipelineContext;
import com.auraboot.framework.meta.service.impl.pipeline.RecordSnapshotReader;
import com.auraboot.framework.plugin.extension.CommandHandlerExtension;
import com.auraboot.framework.plugin.extension.PluginCommandRejectionException;
import com.auraboot.framework.plugin.pf4j.BiTemporalAccessorImpl;
import com.auraboot.framework.plugin.pf4j.ExtensionRegistry;
import com.auraboot.framework.plugin.pf4j.AsyncTaskAccessorImpl;
import com.auraboot.framework.plugin.pf4j.IndependentTransactionAccessorImpl;
import com.auraboot.framework.plugin.pf4j.FileAccessorImpl;
import com.auraboot.framework.plugin.pf4j.BackgroundDataAccessorImpl;
import com.auraboot.framework.plugin.pf4j.TenantProjectionAccessorImpl;
import com.auraboot.framework.plugin.extension.RecordShareAccessor;
import com.auraboot.framework.plugin.extension.TenantRoleAssignmentAccessor;
import com.auraboot.framework.plugin.extension.TenantProjectionAccessor;
import com.auraboot.framework.plugin.pf4j.TenantRoleAssignmentAccessorImpl;
import com.auraboot.framework.plugin.pf4j.IdentityDirectoryAccessorImpl;
import com.auraboot.framework.rbac.mapper.RoleMapper;
import com.auraboot.framework.rbac.service.UserRoleService;
import com.auraboot.framework.tenant.service.TenantMemberService;
import com.auraboot.framework.user.service.UserService;
import com.auraboot.module.bitemporal.service.BiTemporalService;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.NoSuchBeanDefinitionException;
import org.springframework.context.ApplicationContext;
import org.springframework.core.annotation.Order;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Component;
import org.springframework.util.StringUtils;

import java.util.*;

@Slf4j
@Component
@Order(1200)
@RequiredArgsConstructor
public class HandlerPhase implements CommandPhase {

    @Autowired(required = false)
    private com.auraboot.framework.integration.InventoryReceiptEnqueueProvenance inventoryReceiptProvenance;

    @Autowired(required = false)
    private com.auraboot.framework.plugin.pf4j.BusinessCommandDataAccessorFactory businessResources;

    @Autowired(required = false)
    private com.auraboot.framework.plugin.pf4j.CommandHandlerTransactionGuard handlerTransactions;

    @Autowired(required = false)
    private com.auraboot.framework.meta.mapper.DataChangeLogMapper transitionHistory;

    private final ApplicationContext applicationContext;
    private final ExtensionRegistry extensionRegistry;
    private final ObjectMapper objectMapper;
    private final DynamicDataService dynamicDataService;
    private final DynamicDataMapper dynamicDataMapper;
    private final MetaModelService metaModelService;
    @Autowired(required=false) private com.auraboot.framework.meta.service.CommandService nativeCodeCommands;
    @Autowired(required=false) private com.auraboot.framework.meta.service.impl.CommandAutoSetExecutor nativeCodeGenerator;
    private final RecordSnapshotReader snapshotReader;
    private final DataPermissionEngine dataPermissionEngine;
    private final DataDomainService dataDomainService;

    @Autowired(required = false)
    private com.auraboot.framework.cloudconfig.service.CloudConfigService cloudConfigService;

    @Autowired(required = false)
    private com.auraboot.framework.currency.spi.CurrencyConversionSpi currencyConversionService;

    @Autowired(required = false)
    private com.auraboot.framework.auth.wechat.WechatMiniIdentityService wechatMiniIdentityService;

    @Autowired(required = false)
    private BiTemporalService biTemporalService;

    @Autowired
    private WorkflowCapabilityRegistry workflowCapabilities;

    @Autowired(required = false)
    private AiProviderAccessorFactory aiProviderAccessorFactory;
    @Autowired(required = false)
    private com.auraboot.framework.plugin.extension.KnowledgeBaseAccessor knowledgeBaseAccessor;


    @Autowired(required = false)
    private FileService fileService;

    @Autowired(required = false)
    private com.auraboot.framework.meta.service.impl.DocumentArtifactProjectionService documentArtifacts;

    @Autowired(required = false)
    private com.auraboot.framework.plugin.pf4j.CommandTargetFileAccessorFactory commandTargetFiles;

    @Autowired(required = false)
    private com.auraboot.framework.plugin.pf4j.AnnouncementSealedContentAccessorFactory sealedContentFactory;
    @Autowired
    private com.auraboot.framework.plugin.pf4j.AnnouncementSubjectAcknowledgementAccessorFactory subjectAcknowledgements;

    @Autowired(required = false)
    private AsyncTaskServiceImpl asyncTaskService;

    @Autowired
    private RuntimeAdmission runtime = new LocalRuntime();

    @Autowired(required = false)
    private CommandTaskSubmission commandSubmission;

    @Autowired
    private com.auraboot.framework.i18n.util.I18nLocaleResolver i18nLocaleResolver;

    @Autowired(required = false)
    private StorageProvider storageProvider;

    @Autowired(required = false)
    private org.springframework.transaction.PlatformTransactionManager platformTransactionManager;

    @Autowired(required = false)
    private RecordShareAccessor recordShareAccessor;

    @Autowired(required = false)
    private com.auraboot.framework.plugin.extension.AnnouncementAcknowledgementAccessor announcementAcknowledgementAccessor;

    /** Lazy so the phase → executor → (lazy) pipeline edge never cycles at startup. */
    @org.springframework.beans.factory.annotation.Autowired
    @org.springframework.context.annotation.Lazy
    private com.auraboot.framework.meta.service.CommandExecutor commandExecutor;

    @Autowired private com.auraboot.framework.plugin.extension.CommandRecordReadLockAccessor commandRecordReadLockAccessor;
    @Autowired private com.auraboot.framework.plugin.extension.CommandMembershipLockAccessor commandMembershipLockAccessor;
    @Autowired(required = false)
    private com.auraboot.framework.plugin.pf4j.CommandRecordActionScopeAccessorFactory recordScopeFactory;
    @Autowired(required=false)
    private com.auraboot.framework.permission.service.BusinessCommandRecordAuthorization documentAuthorization;
    @Autowired private IdentityDirectoryAccessorImpl identityDirectoryAccessor;
    @Autowired private RoleMapper roleMapper;
    @Autowired private UserRoleService userRoleService;
    @Autowired private TenantMemberService tenantMemberService;
    @Autowired private UserService userService;

    @Override public String name() { return "handler"; }

    @Override
    public void execute(CommandPipelineContext ctx) {
        var handlerRules = ctx.getRulesByType().getOrDefault("handler", Collections.emptyList());
        boolean clusterAsync = runtime.identity().topology() == RuntimeIdentity.Topology.CLUSTER
                && isAsyncHandler(resolveHandlerParams(ctx.getExecConfig()));
        if (clusterAsync) {
            // Validate before any inline binding runs. A worker-only handler must never
            // run synchronously on the API host, even for a rollback-only preview.
            var request = ctx.getRequest();
            var intent = ctx.getIdempotencyIntent();
            if (request.isDryRun() || !handlerRules.isEmpty() || extensionRegistry == null
                    || ctx.getExecConfig().containsKey("bpmTrigger")
                    || List.of("effect", "api_call", "webhook").stream()
                            .anyMatch(type -> !ctx.getRulesByType().getOrDefault(type, List.of()).isEmpty())
                    || !StringUtils.hasText(ctx.getClaimedRequestId())
                    || !ctx.getClaimedRequestId().equals(request.getClientRequestId())
                    || intent == null || !Objects.equals(ctx.getUserId(), intent.get("actorUserId"))
                    || !Objects.equals(ctx.getCommand().getCode(), intent.get("commandCode"))
                    || !Objects.equals(request.getTargetRecordId(), intent.get("targetRecordPid"))
                    || !Boolean.FALSE.equals(intent.get("dryRun"))
                    || !com.auraboot.framework.meta.constant.CommandResultCachePolicy.enabled(ctx.getExecConfig())) {
                throw new IllegalStateException("Cluster async command requires a new direct request claim");
            }
        }
        Map<String, Object> handlerResults = withHandlerReadProjection(ctx, () -> withCommandAggregate(ctx, () ->
                withCommandAuthority(ctx, () -> executeHandlerPhase(
                        handlerRules, ctx.getCommand(), ctx.getPayload(), ctx.getFieldMapResults(),
                        ctx.getTenantId(), ctx.getUserId(), ctx.getRequest(), ctx.getExecConfig(),
                        Boolean.TRUE.equals(ctx.getTargetRecordReadable())
                            && ctx.getPermitPlan() != null && ctx.getPermitPlan().isPermitted()
                            && ctx.getAuthorizationVerdict() != null && ctx.getAuthorizationVerdict().isAuthorized(), ctx))));
        ctx.setHandlerResults(handlerResults);
        // An enqueue receipt is never a mutation of the target model.
        if (clusterAsync) return;
        // A query read by the executor answers with records. They are the response, never
        // field values to copy onto the record the request named.
        if (!ctx.isHandlerOwnedMutation() && !ExecutorReadQuery.isReadByExecutor(ctx, extensionRegistry)) {
            persistHandlerResults(ctx.getCommand().getModelCode(), ctx.getPayload(),
                    handlerResults, ctx.getTenantId(), ctx.getRequest(), ctx.getFieldMapResults());
        }
    }

    <T> T withHandlerReadProjection(CommandPipelineContext context, java.util.function.Supplier<T> execution) {
        if(documentAuthorization!=null && context.getBusinessTargetAuthorization()!=null && context.getCommand()!=null
                && com.auraboot.framework.meta.security.DocumentArtifactContract.from(
                        context.getExecConfig(),context.getCommand().getModelCode())!=null)
            return documentAuthorization.withReadProjectionSnapshot(execution);
        return execution.get();
    }

    // ==================== Inlined delegate methods ====================

    private Map<String, Object> executeHandlerPhase(List<BindingRule> handlerRules,
                                                     CommandDefinition command,
                                                     Map<String, Object> payload,
                                                     Map<String, Object> fieldMapResults,
                                                     Long tenantId, Long userId,
                                                     CommandExecuteRequest request,
                                                     Map<String, Object> execConfig, boolean relatedUpdateBoundaryAuthorized,
                                                     CommandPipelineContext pipelineContext) {
        Map<String, Object> handlerResults = new HashMap<>();
        boolean dryRun = request.isDryRun();
        boolean springHandlerExecuted = false;

        // 1. Execute Spring Bean handlers from binding rules.
        //    Under dry-run (PR-56) we SKIP every handler whose implementation
        //    class is NOT annotated with @DryRunSafe. The CommandPipeline
        //    transaction rollback only undoes JDBC writes; external side
        //    effects (HTTP / email / MQ / S3 / Redis / files) escape the
        //    envelope, so honour-system logging is not enough.
        for (BindingRule rule : handlerRules) {
            if (!StringUtils.hasText(rule.getHandlerClass())) {
                continue;
            }

            try {
                CommandHandler handler = resolveCommandHandler(rule.getHandlerClass());
                if (dryRun && !handler.getClass().isAnnotationPresent(DryRunSafe.class)) {
                    log.info("Dry-run: skipping handler {} (class not marked @DryRunSafe)",
                            handler.getClass().getName());
                    continue;
                }
                CommandHandlerContext context = CommandHandlerContext.builder()
                        .commandCode(command.getCode())
                        .modelCode(command.getModelCode())
                        .payload(payload)
                        .operationType(request.getOperationType())
                        .clientRequestId(request.getClientRequestId())
                        .expectedVersion(request.getExpectedVersion())
                        .targetRecordId(request.getTargetRecordId())
                        .tenantId(tenantId)
                        .userId(userId)
                        .fieldMapResults(fieldMapResults)
                        .ruleConfig(rule.getConfig())
                        .dryRun(request.isDryRun())
                        .build();

                Map<String, Object> result = handler.execute(context);
                springHandlerExecuted = true;
                if (result != null) {
                    handlerResults.putAll(result);
                }
            } catch (org.springframework.security.access.AccessDeniedException | com.auraboot.framework.exception.ConflictException e) {
                throw e;
            } catch (BusinessException e) {
                log.warn("Handler {} rejected command: {}", rule.getHandlerClass(), e.getMessage());
                throw e;
            } catch (Exception e) {
                log.error("Handler {} execution failed: {}", rule.getHandlerClass(), e.getMessage(), e);
                throw new BusinessException(ResponseCode.BadParam,
                        "Command handler failed");
            }
        }

        // 2. A query that declares no handler of its own is read here. A binding-rule handler
        //    that ran defines the command's own reading; a plugin handler excludes the read.
        if (!springHandlerExecuted && ExecutorReadQuery.isReadByExecutor(pipelineContext, extensionRegistry)) {
            handlerResults.putAll(readQuery(command.getModelCode(), request, payload));
        }

        // 3. Execute plugin command handlers from ExtensionRegistry
        executePluginCommandHandler(command.getCode(), command.getModelCode(), payload, tenantId, userId, request,
                fieldMapResults, handlerResults, execConfig, relatedUpdateBoundaryAuthorized, pipelineContext);

        // 4. Declarative BPM trigger — skipped under dry-run since BPM
        // process state lives outside the command's transaction envelope.
        if (!request.isDryRun()) {
            executeBpmTrigger(execConfig, command, payload, request, handlerResults);
        }

        return handlerResults;
    }

    /**
     * The executor's own read for a query command: the record the request names, or a page.
     * The data service holds every returned record to the caller's READ authority. The
     * request's parameters are taken strictly: one that is not part of the query contract is
     * refused, because it was never a filter.
     */
    private Map<String, Object> readQuery(String modelCode, CommandExecuteRequest request,
                                         Map<String, Object> payload) {
        String recordId = StringUtils.hasText(request.getTargetRecordId()) ? request.getTargetRecordId()
                : QueryCommandParams.recordPid(payload);
        Map<String, Object> result = new HashMap<>();
        if (StringUtils.hasText(recordId)) {
            Map<String, Object> record = dynamicDataService.getById(modelCode, recordId);
            if (record == null) {
                throw new MetaRecordNotFoundException(modelCode, recordId);
            }
            result.put("record", record);
            return result;
        }
        PaginationResult<Map<String, Object>> page = dynamicDataService.list(modelCode,
                QueryCommandParams.toRequest(objectMapper, payload, true));
        if (page == null) {
            throw new IllegalStateException("The data service returned no page for a query command on " + modelCode);
        }
        result.put("total", page.getTotal());
        result.put("records", page.getRecords() != null ? page.getRecords() : List.of());
        return result;
    }

    private CommandHandler resolveCommandHandler(String handlerClass) {
        try {
            return applicationContext.getBean(handlerClass, CommandHandler.class);
        } catch (NoSuchBeanDefinitionException missingByBeanName) {
            return applicationContext.getBeansOfType(CommandHandler.class).values().stream()
                    .filter(handler -> handlerClass.equals(handler.getHandlerName()))
                    .findFirst()
                    .orElseThrow(() -> missingByBeanName);
        }
    }

    private void persistHandlerResults(String modelCode,
                                        Map<String, Object> payload,
                                        Map<String, Object> handlerResults,
                                        Long tenantId,
                                        CommandExecuteRequest request,
                                        Map<String, Object> fieldMapResults) {
        if (handlerResults == null || handlerResults.isEmpty() || !StringUtils.hasText(modelCode)) {
            return;
        }

        ModelDefinition modelDef = metaModelService.getModelDefinition(modelCode).orElse(null);
        if (modelDef == null || modelDef.getFields() == null || modelDef.getFields().isEmpty()) {
            return;
        }

        Set<String> modelFieldCodes = new HashSet<>();
        Map<String, String> fieldDataTypes = new HashMap<>();
        for (FieldDefinition fieldDefinition : modelDef.getFields()) {
            if (fieldDefinition != null && StringUtils.hasText(fieldDefinition.getCode())) {
                modelFieldCodes.add(fieldDefinition.getCode());
                fieldDataTypes.put(fieldDefinition.getCode(),
                        StringUtils.hasText(fieldDefinition.getDataType()) ? fieldDefinition.getDataType() : "text");
            }
        }

        Map<String, Object> persistable = new HashMap<>();
        for (Map.Entry<String, Object> entry : handlerResults.entrySet()) {
            String key = entry.getKey();
            // A handler result's pid/id identify the record the handler created or returned to
            // the caller. They are response metadata, never fields to copy onto the command's
            // target record. Persisting a successor fact's pid onto its predecessor corrupts the
            // aggregate identity and normally trips the table's unique pid constraint.
            if (!StringUtils.hasText(key) || Set.of("id", "pid").contains(key)
                    || !modelFieldCodes.contains(key)) {
                continue;
            }
            Object value = entry.getValue();
            if (value == null) {
                continue;
            }
            String dataType = fieldDataTypes.getOrDefault(key, "text");
            if (!CommandExecutorUtils.isTypeCompatible(value, dataType)) {
                log.warn("HANDLER: skipping field '{}' — Java type {} is not compatible with dataType '{}'. "
                        + "Handler should return correct types or exclude this field from result map.",
                        key, value.getClass().getSimpleName(), dataType);
                continue;
            }
            persistable.put(key, value);
        }

        if (persistable.isEmpty()) {
            return;
        }

        String recordIdStr = (request != null && StringUtils.hasText(request.getTargetRecordId()))
                ? request.getTargetRecordId()
                : fieldMapResults != null ? (String) fieldMapResults.get("recordPid") : null;
        if (!StringUtils.hasText(recordIdStr)) {
            return;
        }

        ModelMutationGuard.assertMutableOrInsertedInThisCommand(
                modelDef, "updated by handler result persistence", fieldMapResults, recordIdStr);
        FieldWriterGuard.assertFieldsAllowed(modelDef, persistable.keySet());
        RecordCommandWriterGuard.assertInputAllowed(modelDef, persistable, "update");
        RecordCommandWriterGuard.guardParentInput(dynamicDataMapper, modelDef,
                code -> metaModelService.getModelDefinition(code).orElse(null), persistable);

        String tableName = metaModelService.getTableName(modelCode);
        CommandExecutorUtils.validateSqlIdentifier(tableName, "handler field tableName");

        Map<String, Object> conditions;
        Map.Entry<String, Object> idEntry;
        String sql = "SELECT id FROM " + tableName
                + " WHERE tenant_id = #{params.tenantId} AND pid = #{params.pid}";
        Map<String, Object> lookupParams = Map.of("tenantId", tenantId, "pid", recordIdStr);
        List<Map<String, Object>> rows = dynamicDataMapper.selectByQuery(sql, lookupParams);
        if (rows != null && !rows.isEmpty()) {
            Long dbId = ((Number) rows.get(0).get("id")).longValue();
            idEntry = Map.entry("id", dbId);
            conditions = Map.of("tenant_id", tenantId, "id", dbId);
        } else {
            var fallbackEntry = CommandExecutorUtils.resolveRecordIdColumn(recordIdStr);
            idEntry = fallbackEntry;
            conditions = Map.of("tenant_id", tenantId, fallbackEntry.getKey(), fallbackEntry.getValue());
        }

        // JSONB-awareness: a handler may return a full record map (e.g. lifecycle
        // status-transition handlers return the whole updated row via getById), so
        // `persistable` can include jsonb host columns (e.g. cr_cj_seed_urls). The
        // plain update provider binds those as varchar → "column is of type jsonb but
        // expression is of type character varying". Mirror DynamicDataServiceImpl /
        // CommandFieldMapExecutor and add the ::jsonb cast for jsonb columns present
        // in the data map. (Distinct from OSS #398, which only covered the
        // CommandSideEffectExecutor UPDATE_RECORD + partial-CRUD paths.)
        Set<String> jsonbColumns = resolveJsonbColumns(modelDef, tableName);
        if (shouldUseScopedWrite() || RecordCommandWriterGuard.hasPolicy(modelDef)) {
            executeScopedUpdate(
                    tableName, modelCode, recordIdStr, idEntry, persistable, tenantId, jsonbColumns);
        } else if (jsonbColumns.isEmpty()) {
            dynamicDataMapper.update(tableName, persistable, conditions);
        } else {
            dynamicDataMapper.updateWithJsonb(tableName, persistable, conditions, jsonbColumns);
        }
        log.debug("HANDLER: wrote {} fields to {}", persistable.size(), tableName);
    }

    /**
     * Resolve the set of JSONB host columns for a model, combining the model
     * definition's declared jsonb fields with the physical jsonb columns reported
     * by the database. Same approach as
     * {@code CommandFieldMapExecutor#resolveJsonbColumns}.
     */
    private Set<String> resolveJsonbColumns(ModelDefinition modelDef, String tableName) {
        Set<String> jsonbColumns = new LinkedHashSet<>();
        if (modelDef != null) {
            jsonbColumns.addAll(com.auraboot.framework.meta.util.JsonbFieldHelper.getJsonbHostColumns(modelDef));
        }
        if (StringUtils.hasText(tableName)) {
            try {
                Set<String> physicalColumns = dynamicDataMapper.findJsonbColumns(tableName);
                if (physicalColumns != null) {
                    jsonbColumns.addAll(physicalColumns);
                }
            } catch (Exception e) {
                log.debug("Could not resolve physical JSONB columns for {}: {}", tableName, e.getMessage());
            }
        }
        return jsonbColumns;
    }

    private void executeScopedUpdate(
            String tableName,
            String modelCode,
            String permitTargetRecordId,
            Map.Entry<String, Object> idEntry,
            Map<String, Object> data,
            Long tenantId,
            Set<String> jsonbColumns) {
        CommandExecutorUtils.validateSqlIdentifier(tableName, "handler field tableName");
        CommandExecutorUtils.validateSqlIdentifier(idEntry.getKey(), "handler field id column");

        Map<String, Object> updateData = new LinkedHashMap<>(data);
        updateData.remove("row_version");
        Long expectedVersion =
                MetaContext.getCommandExpectedVersion(modelCode, permitTargetRecordId);
        Map<String, Object> params = new LinkedHashMap<>();
        StringBuilder sql = new StringBuilder("UPDATE ")
                .append(tableName)
                .append(" SET ");
        int index = 0;
        for (Map.Entry<String, Object> entry : updateData.entrySet()) {
            CommandExecutorUtils.validateSqlIdentifier(entry.getKey(), "handler field column");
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
        if (tableName.startsWith(com.auraboot.framework.meta.constant.SystemFieldConstants.DYNAMIC_TABLE_PREFIX)) {
            sql.append(", row_version = row_version + 1");
        }

        params.put("recordId", idEntry.getValue());
        params.put("tenantId", tenantId);
        sql.append(" WHERE ")
                .append(idEntry.getKey())
                .append(" = #{params.recordId}")
                .append(" AND tenant_id = #{params.tenantId}");
        if (expectedVersion != null) {
            params.put("expectedVersion", expectedVersion);
            sql.append(" AND row_version = #{params.expectedVersion}");
        }
        ModelDefinition writerModel = metaModelService.getModelDefinition(modelCode).orElse(null);
        RecordMutationLockGuard.guardTargets(dynamicDataMapper, writerModel,
                code -> metaModelService.getModelDefinition(code).orElse(null), "update",
                RecordMutationLockGuard.targetConditions(idEntry.getKey(), idEntry.getValue(), tenantId), data);
        RecordCommandWriterGuard.appendStoredPredicate(sql, writerModel, "update",
                code -> metaModelService.getModelDefinition(code).orElse(null));
        RecordCommandWriterGuard.appendMarkerInvariant(sql, writerModel, data);
        appendScopedWriteGuards(sql, tenantId, modelCode);

        int updated = dynamicDataMapper.updateByQuery(sql.toString(), params);
        if (updated <= 0 && (expectedVersion != null || RecordCommandWriterGuard.hasPolicy(writerModel))) {
            throw new com.auraboot.framework.exception.ConflictException(
                    "Handler result write failed: target changed after command authorization");
        }
        if (updated > 0 && expectedVersion != null) {
            MetaContext.advanceCommandExpectedVersion(modelCode, permitTargetRecordId);
        }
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

    private void appendScopedWriteGuards(StringBuilder sql, Long tenantId, String modelCode) {
        Long userId = MetaContext.getCurrentUserId();
        String permitFilter = com.auraboot.framework.meta.service.impl.CommandPermitDataAccess.rowFilter(
                modelCode, userId);
        if (permitFilter != null) {
            appendScopedFilter(sql, permitFilter);
            return;
        }
        try {
            String rowFilter = DynamicDataQueryScope.rowFilter(tenantId, modelCode, userId,
                    () -> dataPermissionEngine.buildRowFilter(tenantId, modelCode, userId));
            appendScopedFilter(sql, rowFilter);
        } catch (Exception e) {
            log.error("Failed to apply row-level data permission for HANDLER result write on model {}",
                    modelCode, e);
            throw new BusinessException(ResponseCode.FORBIDDEN,
                    "Data permission evaluation failed for model: " + modelCode);
        }

        try {
            String domainFilter = DynamicDataQueryScope.domainFilter(tenantId, modelCode, userId,
                    () -> dataDomainService.buildDomainFilter(modelCode, userId));
            appendScopedFilter(sql, domainFilter);
        } catch (Exception e) {
            log.error("Failed to apply domain filter for HANDLER result write on model {}",
                    modelCode, e);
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
            throw new BusinessException(ResponseCode.BadParam, "Unsafe DataScope filter for HANDLER result write");
        }
    }

    // ==================== Helper methods ====================

    /**
     * Open the command's authority for the handler stage when the boundary actually granted one
     * (DDR-2026-07-22). Only an AUTHORIZED verdict qualifies: a command that declared no
     * permissions granted nothing, and NOT_APPLICABLE keeps the legacy path.
     */
    // package-private: the safety property (only AUTHORIZED opens a scope) is directly tested.
    /**
     * Pin the handler stage to the aggregate root the request named, when it named one.
     *
     * <p>Opening this scope only ever <em>adds</em> a constraint (writes get pinned to the
     * authorized document). Models that declare no aggregate binding are unaffected.</p>
     */
    <T> T withCommandAggregate(CommandPipelineContext ctx, java.util.function.Supplier<T> body) {
        CommandExecuteRequest request = ctx.getRequest();
        String aggregateId = request == null ? null : request.getTargetRecordId();
        if (!StringUtils.hasText(aggregateId)) {
            return body.get();
        }
        return MetaContext.runWithCommandAggregate(aggregateId, body);
    }

    <T> T withCommandAuthority(CommandPipelineContext ctx, java.util.function.Supplier<T> body) {
        CommandPermitPlan plan = ctx.getPermitPlan();
        if (plan == null || !plan.isPermitted()) {
            return body.get();
        }
        CommandAuthorizationVerdict verdict = ctx.getAuthorizationVerdict();
        if (verdict == null || !verdict.isAuthorized()) {
            return body.get();
        }
        return MetaContext.runWithCommandAuthority(verdict.permissionCode(), body);
    }

    private void executePluginCommandHandler(String commandCode, String modelCode,
                                              Map<String, Object> payload, Long tenantId, Long userId,
                                              CommandExecuteRequest request,
                                              Map<String, Object> fieldMapResults,
                                              Map<String, Object> handlerResults,
                                              Map<String, Object> execConfig, boolean relatedUpdateBoundaryAuthorized,
                                              CommandPipelineContext pipelineContext) {
        if (extensionRegistry == null) {
            return;
        }

        String handlerCode = CommandExecutorUtils.resolvePluginHandlerCode(commandCode, execConfig);
        Optional<CommandHandlerExtension> pluginHandler = extensionRegistry.getCommandHandler(handlerCode);
        // Opt-in secondaries chain AFTER the primary (same transaction + context). Empty for every
        // command with no opt-in secondaries, i.e. every command today — so this is a no-op now.
        List<CommandHandlerExtension> secondaryHandlers = extensionRegistry.getSecondaryCommandHandlers(handlerCode);
        if (runtime.identity().topology() == RuntimeIdentity.Topology.CLUSTER
                && isAsyncHandler(resolveHandlerParams(execConfig))
                && (pluginHandler.isEmpty() || !secondaryHandlers.isEmpty())) {
            throw new IllegalStateException("Cluster async command requires exactly one primary handler");
        }
        com.auraboot.framework.openplatform.service.InstalledIntegrationExecution.verifyHandler(
                commandCode, pluginHandler.orElse(null), secondaryHandlers);
        if (pluginHandler.isEmpty() && secondaryHandlers.isEmpty()) {
            // A command whose execution config explicitly declares a handler has a handler contract.
            // Letting the phase return silently here turns every effect of a custom command into a
            // swallowed no-op while the overall command still reports success (observed on AMOS
            // inventory commands when the plugin instance flapped). Fail closed instead; purely
            // declarative commands declare no handler and keep the silent skip.
            boolean handlerDeclared = execConfig != null
                    && execConfig.get("handler") instanceof String declared
                    && StringUtils.hasText(declared);
            if (handlerDeclared) {
                throw new IllegalStateException(
                        "No plugin command handler registered for declared handler '" + handlerCode
                                + "' (command=" + commandCode
                                + "); refusing to execute a custom command as a silent no-op");
            }
            log.debug("No plugin command handler found for: {} (command={})", handlerCode, commandCode);
            return;
        }

        // The primary may be absent when a command is otherwise declarative (e.g. a pure
        // state-transition) but a downstream plugin chains a secondary onto it.
        CommandHandlerExtension handler = pluginHandler.orElse(null);
        var reviewedAttempt=AsyncTaskExecutionContext.pipelineReview();
        if (reviewedAttempt!=null) reviewedAttempt.checkHandler(pipelineContext,handler,!secondaryHandlers.isEmpty());

        if (handler != null) {
            com.auraboot.framework.plugin.pf4j.CommandHandlerCapabilityGuard.requireAvailable(
                    handler, handlerCode, aiProviderAccessorFactory != null, knowledgeBaseAccessor != null);
        }
        for (var secondary : secondaryHandlers) {
            com.auraboot.framework.plugin.pf4j.CommandHandlerCapabilityGuard.requireAvailable(
                    secondary, handlerCode, aiProviderAccessorFactory != null, knowledgeBaseAccessor != null);
        }

        Map<String, Object> asyncHandlerParams = resolveHandlerParams(execConfig);
        if (asyncHandlerParams.containsKey(com.auraboot.framework.plugin.pf4j.CommandCreatedDataAccessor.OPT_IN)
                && (isAsyncHandler(asyncHandlerParams) || !secondaryHandlers.isEmpty())) {
            throw new AccessDeniedException("Command-created models require one synchronous handler");
        }
        if ((Boolean.TRUE.equals(asyncHandlerParams.get(com.auraboot.framework.plugin.pf4j.RelatedUpdateCommandDataAccessor.OPT_IN))
                || Boolean.TRUE.equals(asyncHandlerParams.get(com.auraboot.framework.plugin.pf4j.RelatedUpdateCommandDataAccessor.CREATE_OPT_IN)))
                && (isAsyncHandler(asyncHandlerParams) || !secondaryHandlers.isEmpty())) {
            throw new AccessDeniedException("Related updates cannot execute asynchronously");
        }

        var transactionOwners = new ArrayList<CommandHandlerExtension>(secondaryHandlers);
        if (handler != null) transactionOwners.add(handler);
        for (var transactionOwner : transactionOwners) {
            var isolation = transactionOwner.commandReadIsolation();
            if (isolation == null) continue;
            if (handlerTransactions == null || isAsyncHandler(asyncHandlerParams))
                throw new AccessDeniedException("Command owner requires a verified synchronous transaction");
            handlerTransactions.require(isolation);
        }
        validateBusinessResources(pipelineContext,handler,secondaryHandlers);

        // Opt-in async dispatch: commands declaring handlerParams.async run off the
        // request thread via AsyncTaskService, so long-running handlers (e.g. bulk
        // Excel imports) finish in the background instead of blocking the HTTP
        // request and tripping the BFF proxy 30s timeout (502). Dry-run stays
        // synchronous — its side effects must roll back inside the JDBC envelope.
        // Async dispatch applies to the primary only; chained secondaries are for
        // synchronous, same-transaction side effects and are not run on the async path.
        if (handler != null && !request.isDryRun() && isAsyncHandler(asyncHandlerParams)
                && (asyncTaskService != null || runtime.identity().topology() == RuntimeIdentity.Topology.CLUSTER)) {
            String effectiveRecordId = resolveEffectiveRecordId(request, fieldMapResults);
            String taskCode = submitAsyncHandlerTask(handlerCode, commandCode, modelCode,
                    effectiveRecordId, payload, asyncHandlerParams,
                    tenantId, userId, request.getClientRequestId(), request.getExpectedVersion());
            if (runtime.identity().topology() == RuntimeIdentity.Topology.CLUSTER) {
                pipelineContext.setClusterSubmittedTaskCode(taskCode);
            }
            handlerResults.put("async", true);
            handlerResults.put("taskCode", taskCode);
            handlerResults.put("taskType", CommandHandlerAsyncTaskExecutor.TASK_TYPE);
            // Surface the target record pid so callers (e.g. a form submitting a
            // model-bound async command) can redirect to the just-created record's
            // detail page. The synchronous handler return carries this pid naturally;
            // the async envelope otherwise only had {async, taskCode}, leaving the UI
            // with no record to navigate to. Purely additive — existing consumers
            // ignore the extra key.
            if (StringUtils.hasText(effectiveRecordId)) {
                handlerResults.put("recordPid", effectiveRecordId);
            }
            log.info("Command {} dispatched asynchronously (handler={}): taskCode={}",
                    commandCode, handlerCode, taskCode);
            return;
        }

        log.info("Executing plugin command handler for: {} (command={}, primary={}, secondaries={})",
                handlerCode, commandCode,
                handler != null ? handler.getClass().getName() : "<none>", secondaryHandlers.size());

        try (DynamicDataQueryScope queryScope = DynamicDataQueryScope.open();
             var commandCreates = com.auraboot.framework.plugin.pf4j.CommandCreatedDataAccessor.open(
                     dynamicDataService, metaModelService, pipelineContext, objectMapper)) {
            var fileScope = commandTargetFiles == null ? null : commandCreates == null ? commandTargetFiles.forCommand(pipelineContext)
                    : commandTargetFiles.forCommand(pipelineContext, commandCreates);
            try (fileScope;
                 var sealedContentScope = sealedContentFactory == null ? null : sealedContentFactory.forCommand(pipelineContext);
                 var subjectScope = subjectAcknowledgements == null ? null : subjectAcknowledgements.forCommand(pipelineContext);
                 var businessScope = openBusinessResources(pipelineContext,handler,secondaryHandlers)) {
                String namespace = handlerCode.contains(":") ? handlerCode.split(":")[0] : null;
                Map<String, Object> pluginSettings = new HashMap<>();
                pluginSettings.putAll(resolveHandlerParams(execConfig));

                if(com.auraboot.framework.meta.security.DocumentArtifactContract.from(execConfig,modelCode)!=null) {
                    if(documentArtifacts==null)throw new AccessDeniedException("Document source projection is unavailable");
                    pluginSettings.put(com.auraboot.framework.plugin.extension.DocumentOutputAccessor.SETTINGS_KEY,
                            documentArtifacts.accessor(pipelineContext));
                }
                pluginSettings.put("__commandCode", commandCode);
                pluginSettings.put("__handlerCode", handlerCode);
                // Authenticated actor identity is a server-owned setting, never a client payload
                // value. Hybrid handlers use it for independent confirmation/audit invariants.
                // Keep the established String shape expected by existing plugin handlers.
                if (userId != null) {
                    pluginSettings.put("__currentUser", userId.toString());
                }
                if (MetaContext.exists() && StringUtils.hasText(MetaContext.getCurrentUserPid())) {
                    pluginSettings.put(CommandHandlerExtension.CURRENT_USER_PID_KEY,
                            MetaContext.getCurrentUserPid().trim());
                }
                if (StringUtils.hasText(request.getClientRequestId())) {
                    pluginSettings.put(CommandHandlerExtension.CLIENT_REQUEST_ID_KEY,
                            request.getClientRequestId().trim());
                }
                String effectiveRecordId = resolveEffectiveRecordId(request, fieldMapResults);
                Long expectedVersion = MetaContext.getCommandExpectedVersion(modelCode, effectiveRecordId);
                if (request.getExpectedVersion() != null && expectedVersion != null) {
                    pluginSettings.put(CommandHandlerExtension.EXPECTED_VERSION_KEY, expectedVersion);
                }
                com.auraboot.framework.openplatform.service.InstalledIntegrationExecution.install(
                        commandCode, tenantId, pluginSettings);
                com.auraboot.framework.plugin.pf4j.DocumentCurrencyAccessorImpl.install(
                        pluginSettings, tenantId, currencyConversionService);
                com.auraboot.framework.plugin.pf4j.NativeBusinessCodeAccessorImpl.install(pluginSettings,
                        tenantId,MetaContext.exists()?MetaContext.getCurrentUserPid():null,commandCode,nativeCodeCommands,metaModelService,nativeCodeGenerator,objectMapper);
                com.auraboot.framework.plugin.pf4j.TenantSecretAccessorImpl.install(
                        pluginSettings, tenantId, cloudConfigService, objectMapper);
                com.auraboot.framework.plugin.pf4j.VerifiedPhoneGrantAccessorImpl.install(
                        pluginSettings, tenantId, userId, request.isDryRun(), wechatMiniIdentityService);
                pluginSettings.put("__dataAccessor",
                        commandCreates != null ? commandCreates : com.auraboot.framework.openplatform.service.InstalledIntegrationExecution.active()
                            ? new com.auraboot.framework.openplatform.service.InstalledMachineDataAccessor(dynamicDataService)
                            : new com.auraboot.framework.plugin.pf4j.DynamicDataAccessorImpl(dynamicDataService));
                if (commandExecutor != null && !com.auraboot.framework.openplatform.service.InstalledIntegrationExecution.active()) {
                    // Q03-04: nested follow-up commands dispatch through the real
                    // pipeline (validated, invariant-checked, evented, audited)
                    // instead of handlers `new`-ing other handlers directly.
                    pluginSettings.put(CommandHandlerExtension.COMMAND_DISPATCHER_ACCESSOR_KEY,
                            new com.auraboot.framework.plugin.pf4j.CommandDispatcherAccessorImpl(commandExecutor));
                }
                if (Boolean.TRUE.equals(pluginSettings.get(TenantProjectionAccessor.OPT_IN_HANDLER_PARAM))) {
                    if (transitionHistory != null && tenantId != null && userId != null && userId > 0
                            && !com.auraboot.framework.openplatform.service.InstalledIntegrationExecution.active()
                            && StringUtils.hasText(modelCode) && StringUtils.hasText(effectiveRecordId)) {
                        CommandHandlerExtension.PriorTransition prior = (command, field, from, to) ->
                                transitionHistory.independentTransition(tenantId, modelCode, effectiveRecordId,
                                        userId, command, field, from, to);
                        pluginSettings.put(CommandHandlerExtension.PriorTransition.KEY, prior);
                    }
                    pluginSettings.put(CommandHandlerExtension.TENANT_PROJECTION_ACCESSOR_KEY,
                            new TenantProjectionAccessorImpl(tenantId,
                                    new BackgroundDataAccessorImpl(dynamicDataService)));
                }
                if (Boolean.TRUE.equals(pluginSettings.get(
                        com.auraboot.framework.plugin.pf4j.RelatedCommandDataAccessor.OPT_IN))) {
                    if (handler == null || !"handler".equals(pluginSettings.get("targetRecordAuthorization"))
                            || !(pluginSettings.get(CommandHandlerExtension.TENANT_PROJECTION_ACCESSOR_KEY)
                                instanceof TenantProjectionAccessor projection)) {
                        throw new AccessDeniedException("Related delete authorization requires a target handler and projection");
                    }
                    if (!Boolean.TRUE.equals(pluginSettings.get(
                            com.auraboot.framework.plugin.pf4j.RelatedUpdateCommandDataAccessor.OPT_IN))) {
                        pluginSettings.put(CommandHandlerExtension.DATA_ACCESSOR_KEY,
                            new com.auraboot.framework.plugin.pf4j.RelatedCommandDataAccessor(dynamicDataService,
                                    tenantId,commandCode,modelCode,effectiveRecordId,
                                    MetaContext.getCurrentUserPid(),handler,projection));
                    }
                }
                if (Boolean.TRUE.equals(pluginSettings.get(
                        com.auraboot.framework.plugin.pf4j.RelatedUpdateCommandDataAccessor.OPT_IN))) {
                    if (handler == null || !relatedUpdateBoundaryAuthorized
                            || !StringUtils.hasText(effectiveRecordId)
                            || com.auraboot.framework.openplatform.service.InstalledIntegrationExecution.active()
                            || !(pluginSettings.get(CommandHandlerExtension.TENANT_PROJECTION_ACCESSOR_KEY)
                                instanceof TenantProjectionAccessor projection)) {
                        throw new AccessDeniedException("Related update requires an authorized readable target and projection");
                    }
                    pluginSettings.put(CommandHandlerExtension.DATA_ACCESSOR_KEY,
                            new com.auraboot.framework.plugin.pf4j.RelatedUpdateCommandDataAccessor(dynamicDataService,
                                    tenantId,commandCode,modelCode,effectiveRecordId,
                                    MetaContext.getCurrentUserPid(),handler,projection,
                                    Boolean.TRUE.equals(pluginSettings.get(
                                        com.auraboot.framework.plugin.pf4j.RelatedCommandDataAccessor.OPT_IN)),
                                    Boolean.TRUE.equals(pluginSettings.get(
                                        com.auraboot.framework.plugin.pf4j.RelatedUpdateCommandDataAccessor.CREATE_OPT_IN)),
                                    Boolean.TRUE.equals(pluginSettings.get(
                                        com.auraboot.framework.plugin.pf4j.RelatedUpdateCommandDataAccessor.ROOT_UPDATE_OPT_IN))));
                }
                if(Boolean.TRUE.equals(pluginSettings.get(com.auraboot.framework.plugin.pf4j.RelatedUpdateCommandDataAccessor.CREATE_OPT_IN))
                        && !Boolean.TRUE.equals(pluginSettings.get(com.auraboot.framework.plugin.pf4j.RelatedUpdateCommandDataAccessor.OPT_IN)))
                    throw new AccessDeniedException("Related create requires the exact related command boundary");
                if(Boolean.TRUE.equals(pluginSettings.get(com.auraboot.framework.plugin.pf4j.RelatedUpdateCommandDataAccessor.ROOT_UPDATE_OPT_IN))
                        && !Boolean.TRUE.equals(pluginSettings.get(com.auraboot.framework.plugin.pf4j.RelatedUpdateCommandDataAccessor.OPT_IN)))
                    throw new AccessDeniedException("Root update requires the exact related command boundary");
                com.auraboot.framework.openplatform.service.InstalledIntegrationExecution.installRelatedWriter(
                        pluginSettings,dynamicDataService,handler,modelCode,effectiveRecordId);
                pluginSettings.put(TenantRoleAssignmentAccessor.SETTINGS_KEY,
                        new TenantRoleAssignmentAccessorImpl(tenantId, userId, identityDirectoryAccessor,
                                roleMapper, userRoleService, tenantMemberService, userService));
                pluginSettings.put(CommandHandlerExtension.IDENTITY_DIRECTORY_ACCESSOR_KEY, identityDirectoryAccessor);
                if (biTemporalService != null) {
                    pluginSettings.put("__biTemporalAccessor",
                            new BiTemporalAccessorImpl(biTemporalService, objectMapper));
                }
                if (aiProviderAccessorFactory != null) {
                    pluginSettings.put(CommandHandlerExtension.AI_PROVIDER_ACCESSOR_KEY,
                            aiProviderAccessorFactory.create(tenantId));
                }
                if (fileService != null && storageProvider != null) {
                    pluginSettings.put(CommandHandlerExtension.FILE_ACCESSOR_KEY,
                            fileScope == null ? new FileAccessorImpl(fileService, storageProvider, userId) : fileScope.accessor());
                }
                if (asyncTaskService != null && objectMapper != null) {
                    pluginSettings.put(CommandHandlerExtension.ASYNC_TASK_ACCESSOR_KEY,
                            new AsyncTaskAccessorImpl(asyncTaskService, objectMapper, tenantId, userId));
                }
                if (platformTransactionManager != null) {
                    pluginSettings.put(CommandHandlerExtension.INDEPENDENT_TRANSACTION_ACCESSOR_KEY,
                            new IndependentTransactionAccessorImpl(
                                    platformTransactionManager, dynamicDataService));
                }
                if (recordShareAccessor != null) {
                    pluginSettings.put(RecordShareAccessor.SETTINGS_KEY, recordShareAccessor);
                }
                pluginSettings.put(com.auraboot.framework.plugin.extension.CommandRecordReadLockAccessor.SETTINGS_KEY,
                        commandRecordReadLockAccessor);
                pluginSettings.put(com.auraboot.framework.plugin.extension.CommandMembershipLockAccessor.SETTINGS_KEY,
                        commandMembershipLockAccessor);
                if (recordScopeFactory != null) {
                    var scopes = recordScopeFactory.forCommand(pipelineContext);
                    if (scopes != null) pluginSettings.put(
                            com.auraboot.framework.plugin.extension.RecordActionScopeAccessor.SETTINGS_KEY, scopes);
                }
                if (announcementAcknowledgementAccessor != null) {
                    pluginSettings.put(com.auraboot.framework.plugin.extension.AnnouncementAcknowledgementAccessor.SETTINGS_KEY,
                            announcementAcknowledgementAccessor);
                }
                if (handler instanceof com.auraboot.framework.plugin.extension.CommandSubjectAcknowledgementSource && subjectAcknowledgements == null) {
                    throw new AccessDeniedException("Original subject acknowledgement factory is unavailable");
                }
                if (subjectScope != null) {
                    pluginSettings.put(com.auraboot.framework.plugin.extension.AnnouncementSubjectAcknowledgementAccessor.SETTINGS_KEY, subjectScope.accessor());
                }
                if (sealedContentScope != null) {
                    pluginSettings.put(com.auraboot.framework.plugin.extension.AnnouncementSealedContentAccessor.SETTINGS_KEY,
                            sealedContentScope.accessor());
                }
                try (var installedFiles = com.auraboot.framework.openplatform.service.InstalledIntegrationExecution.installFileReader(
                        pluginSettings,fileService,handler,modelCode,payload);
                     var installedRequestData = com.auraboot.framework.openplatform.service.InstalledIntegrationExecution.installRequestReader(
                             pluginSettings,handler,modelCode,pipelineContext.getRequest().getTargetRecordId(),payload);
                     var installedOriginalWriter = com.auraboot.framework.openplatform.service.InstalledIntegrationExecution.installOriginalWriter(
                             pluginSettings,fileService,handler,modelCode,pipelineContext.getRequest().getTargetRecordId(),payload)) {
                    com.auraboot.framework.openplatform.service.InstalledIntegrationExecution.finishSettings(pluginSettings);
                    if (businessScope != null) {
                        // Only the constrained resource capability and authenticated invocation facts
                        // enter business handlers; other host capabilities require their own contract.
                        Set<String> controls=new java.util.HashSet<>(Set.of("__commandCode","__handlerCode","__currentUser",
                                CommandHandlerExtension.CURRENT_USER_PID_KEY,CommandHandlerExtension.CLIENT_REQUEST_ID_KEY,
                                CommandHandlerExtension.EXPECTED_VERSION_KEY,CommandHandlerExtension.DATA_ACCESSOR_KEY));
                        if(com.auraboot.framework.meta.security.DocumentArtifactContract.from(execConfig,modelCode)!=null) {
                            controls.add(com.auraboot.framework.plugin.extension.FileAccessor.SETTINGS_KEY);
                            controls.add(com.auraboot.framework.plugin.extension.DocumentOutputAccessor.SETTINGS_KEY);
                        }
                        var tenantSecrets=businessScope.tenantSecretAccessor(pluginSettings);
                        if(tenantSecrets!=null) {
                            controls.add(com.auraboot.framework.plugin.extension.TenantSecretAccessor.SETTINGS_KEY);
                            pluginSettings.put(com.auraboot.framework.plugin.extension.TenantSecretAccessor.SETTINGS_KEY,tenantSecrets);
                        }
                        pluginSettings.keySet().removeIf(key->key.startsWith("__") && !controls.contains(key));
                        pluginSettings.put(CommandHandlerExtension.DATA_ACCESSOR_KEY,businessScope.accessor());
                    }
                    com.auraboot.framework.openplatform.service.InstalledIntegrationExecution.installOriginalInput(pluginSettings);
                    com.auraboot.framework.openplatform.service.InstalledOriginalOutput.install(pluginSettings);
                    CommandHandlerExtension.CommandContext pluginContext = CommandHandlerExtension.CommandContext.builder()
                            .tenantId(tenantId)
                            .namespace(namespace)
                            .commandType(handlerCode)
                            .modelCode(modelCode)
                            .recordId(effectiveRecordId)
                            .payload(payload)
                            .settings(pluginSettings)
                            .dryRun(request.isDryRun())
                            .build();

                    // Primary handler (if any). Gated per-handler on supportsDryRun() (PR-56): a primary
                    // that is not dry-run-safe is skipped under dry-run because external side effects
                    // escape the JDBC rollback envelope.
                    if (handler != null) {
                        if (request.isDryRun() && !handler.supportsDryRun()) {
                            log.info("Dry-run: skipping primary handler {} for command {} (supportsDryRun()=false)",
                                    handler.getClass().getName(), handlerCode);
                        } else {
                            CommandHandlerExtension selectedHandler = handler;
                            Object result = com.auraboot.framework.meta.security.DocumentArtifactCommandScope.within(pipelineContext,
                                    () -> {
                                        if(documentArtifacts==null)throw new AccessDeniedException("Document source projection is unavailable");
                                        return documentArtifacts.prepare(pipelineContext);
                                    },
                                    () -> inventoryReceiptProvenance == null ? ReleaseHandlerFrame.invoke(commandCode, selectedHandler, pluginContext)
                                            : inventoryReceiptProvenance.route(selectedHandler, pluginContext));
                            if(businessScope!=null)result=businessScope.projectResult(result);
                            if (result instanceof Map) {
                                @SuppressWarnings("unchecked")
                                Map<String, Object> resultMap = (Map<String, Object>) result;
                                handlerResults.putAll(resultMap);
                                log.info("Plugin handler returned {} entries", resultMap.size());
                            } else if (result != null) {
                                handlerResults.put("pluginResult", result);
                            }
                        }
                    }

                    // Chained secondaries run after the primary, in priority order, sharing the same
                    // context (and DataAccessor) and the same command transaction. A secondary that
                    // throws propagates out and rolls back the whole command (intended atomicity). Their
                    // result keys are merged without clobbering the primary's (putIfAbsent).
                    for (CommandHandlerExtension secondary : secondaryHandlers) {
                        if (request.isDryRun() && !secondary.supportsDryRun()) {
                            log.info("Dry-run: skipping secondary handler {} for command {} (supportsDryRun()=false)",
                                    secondary.getClass().getName(), handlerCode);
                            continue;
                        }
                        log.info("Executing chained secondary handler {} for command {}",
                                secondary.getClass().getName(), handlerCode);
                        Object secResult = inventoryReceiptProvenance == null ? ReleaseHandlerFrame.invoke(commandCode, secondary, pluginContext)
                                : inventoryReceiptProvenance.route(secondary, pluginContext);
                        if (secResult instanceof Map) {
                            @SuppressWarnings("unchecked")
                            Map<String, Object> secMap = (Map<String, Object>) secResult;
                            secMap.forEach(handlerResults::putIfAbsent);
                            log.info("Secondary handler {} returned {} entries",
                                    secondary.getClass().getSimpleName(), secMap.size());
                        }
                    }

                }
            } catch (Exception e) {
                log.error("Plugin command handler execution failed for {} (command={}): {}",
                        handlerCode, commandCode, e.getMessage(), e);
                if (e instanceof org.springframework.web.server.ResponseStatusException status
                        && status.getStatusCode().is4xxClientError()) {
                    throw status;
                }
                if (e instanceof com.auraboot.framework.meta.exception.RecordVersionConflictException conflict) {
                    // Synthesized CRUD keeps the same stale-version response as the direct writer.
                    throw conflict;
                }
                if (e instanceof com.auraboot.framework.exception.ConflictException conflict) {
                    // Host-issued capabilities retain their optimistic concurrency response.
                    throw conflict;
                }
                if (e instanceof AccessDeniedException accessDeniedException) {
                    throw accessDeniedException;
                }
                if (e instanceof SecurityException) {
                    // The transport-neutral plugin SPI may reject ownership without Spring dependencies.
                    // Keep the authorization status and cause, never expose its internal record diagnostics.
                    throw new AccessDeniedException("Access denied", e);
                }
                if (e instanceof DataAccessorException dataAccess
                        && dataAccess.code() == DataAccessErrorCode.PERMISSION_DENIED) {
                    throw new AccessDeniedException("Plugin source data access denied", dataAccess);
                }
                // An explicit SPI rejection is the plugin's classified public outcome.
                // Preserve its diagnostic cause without reclassifying that cause as a server fault.
                if (e instanceof PluginCommandRejectionException rejection) {
                    ResponseCode responseCode = switch (rejection.code()) {
                        case INVALID_ARGUMENT, BUSINESS_RULE_BLOCKED -> ResponseCode.BadParam;
                    };
                    throw new BusinessException(responseCode, "$i18n:" + rejection.messageKey(), rejection, rejection.messageArgs());
                }
                if (e instanceof java.io.UncheckedIOException ioFailure) {
                    // A host-owned original/response stream failure is not invalid plugin input.
                    throw ioFailure;
                }
                // Preserve the typed persistence boundary: the global response handler
                // sanitizes database diagnostics in every profile, including dev.
                // Meta services can wrap mapper failures. Inspect typed causes rather
                // than diagnostic text, preserving rollback/conflict transport semantics.
                java.util.Set<Throwable> seen = java.util.Collections.newSetFromMap(new java.util.IdentityHashMap<>());
                org.springframework.dao.DataAccessException persistenceFailure = null;
                for (Throwable cause = e; cause != null && seen.add(cause); cause = cause.getCause()) {
                    if (cause instanceof org.springframework.dao.CannotSerializeTransactionException conflict) {
                        throw conflict;
                    }
                    // A subsequent JDBC operation can report 25P02 while the original
                    // serialization failure is deeper in the PostgreSQL cause chain.
                    if (cause instanceof java.sql.SQLException sql && "40001".equals(sql.getSQLState())) {
                        throw new org.springframework.dao.CannotSerializeTransactionException(
                                "Command transaction conflicted", e);
                    }
                    if (persistenceFailure == null && cause instanceof org.springframework.dao.DataAccessException failure) {
                        persistenceFailure = failure;
                    }
                }
                if (persistenceFailure != null) throw persistenceFailure;
                if (e instanceof com.auraboot.framework.plugin.extension.DocumentCurrencyAccessor.Unavailable unavailable) {
                    throw new BusinessException(ResponseCode.BadParam,
                            "$i18n:currency.error.document_snapshot_unavailable", unavailable);
                }
                // Plugin handlers use stable, transport-neutral error keys because
                // the plugin API must not depend on host web exceptions. Preserve
                // the optimistic-concurrency semantic at the host boundary so DSL
                // clients receive HTTP 409 and can offer reload/retry recovery.
                if (e.getMessage() != null && e.getMessage().contains("iot.error.version_conflict")) {
                    throw new com.auraboot.framework.exception.ConflictException(e.getMessage(), e);
                }
                // Classification is a public SPI contract, independent of diagnostic text or locale.
                if (e instanceof com.auraboot.framework.plugin.extension.integration.ExternalEventIngressExtension.RequestValidationException invalid) {
                    throw new BusinessException(ResponseCode.BadParam, "Integration business request validation failed", invalid);
                }
                throw new BusinessException(ResponseCode.BadParam, "Plugin handler execution failed: " + e.getMessage());
            }
        }
    }


    private boolean validateBusinessResources(CommandPipelineContext context,CommandHandlerExtension handler,
            List<CommandHandlerExtension> secondaryHandlers) {
        Object raw=context.getExecConfig()==null?null:context.getExecConfig().get("handlerParams");
        var canonical=extensionRegistry.getBusinessResourceOwner(context.getCommandCode()).orElse(null);
        boolean business=raw instanceof Map<?,?> values && "business".equals(values.get("targetRecordAuthorization"));
        if((canonical!=null && canonical!=handler) || ((canonical!=null || handler instanceof com.auraboot.framework.plugin.extension.BusinessResourceAuthorization) && !business))
            throw new AccessDeniedException("The business owner contract cannot be disabled or replaced");
        if(!(raw instanceof Map<?,?> params) || !"business".equals(params.get("targetRecordAuthorization")))return false;
        if(businessResources==null || !(handler instanceof com.auraboot.framework.plugin.extension.BusinessResourceAuthorization)
                || !secondaryHandlers.isEmpty() || !Boolean.FALSE.equals(params.get("dslPersistence"))
                || params.containsKey("async") || params.containsKey("commandCreatedModels")
                || params.containsKey("relatedUpdateAuthorization") || params.containsKey("relatedDeleteAuthorization")
                || params.containsKey("relatedCreateAuthorization") || params.containsKey("rootUpdateAuthorization"))
            throw new AccessDeniedException("A synchronous business command requires one complete resource owner");
        return true;
    }

    private com.auraboot.framework.plugin.pf4j.BusinessCommandDataAccessorFactory.Scope openBusinessResources(
            CommandPipelineContext context,CommandHandlerExtension handler,List<CommandHandlerExtension> secondaryHandlers) {
        return validateBusinessResources(context,handler,secondaryHandlers)?businessResources.open(context,handler):null;
    }

    private boolean isAsyncHandler(Map<String, Object> handlerParams) {
        Object v = handlerParams.get("async");
        return Boolean.TRUE.equals(v) || "true".equalsIgnoreCase(String.valueOf(v));
    }

    private String submitAsyncHandlerTask(String handlerCode, String commandCode, String modelCode,
                                          String recordPid, Map<String, Object> payload,
                                          Map<String, Object> handlerParams, Long tenantId, Long userId,
                                          String clientRequestId, Integer clientExpectedVersion) {
        Map<String, Object> input = new HashMap<>();
        input.put("handlerCode", handlerCode);
        // Locale must survive thread hand-off and recovery, rather than use the worker default.
        org.springframework.web.context.request.RequestAttributes attributes =
                org.springframework.web.context.request.RequestContextHolder.getRequestAttributes();
        String taskLocale = attributes instanceof org.springframework.web.context.request.ServletRequestAttributes servlet
                ? i18nLocaleResolver.resolveLocale(servlet.getRequest())
                : org.springframework.context.i18n.LocaleContextHolder.getLocale().toLanguageTag();
        input.put("locale", taskLocale);
        input.put("commandCode", commandCode);
        input.put("tenantId", tenantId);
        input.put("userId", userId);
        String currentUserPid = MetaContext.getCurrentUserPid();
        if (StringUtils.hasText(currentUserPid)) {
            input.put("currentUserPid", currentUserPid.trim());
        }
        input.put("modelCode", modelCode);
        input.put("recordPid", recordPid);
        input.put("payload", payload != null ? payload : Collections.emptyMap());
        input.put("handlerParams", handlerParams);
        if (StringUtils.hasText(clientRequestId)) {
            input.put("clientRequestId", clientRequestId.trim());
        }
        // The async executor never re-enters the pipeline, so the boundary's decision would be lost
        // at the thread hand-off — and the handler would run with no authority at all, which is the
        // exact path that failed in production. Persist the verdict WITH the task, so background
        // work carries an authority someone can point at rather than an inherited bypass flag.
        String commandAuthority = MetaContext.getCommandAuthority();
        if (commandAuthority != null) {
            input.put("commandAuthority", commandAuthority);
        }
        String commandPermitScope = MetaContext.getCommandPermitScope();
        if (commandPermitScope != null) {
            input.put("commandPermitScope", commandPermitScope);
            Long expectedVersion = MetaContext.getCommandExpectedVersion(modelCode, recordPid);
            if (clientExpectedVersion != null && expectedVersion != null) {
                input.put("commandExpectedVersion", expectedVersion);
            }
        }

        AsyncTaskSubmitRequest taskRequest = new AsyncTaskSubmitRequest();
        taskRequest.setTaskType(CommandHandlerAsyncTaskExecutor.TASK_TYPE);
        taskRequest.setTaskName(commandCode != null ? commandCode : handlerCode);
        taskRequest.setInputParams(objectMapper.valueToTree(input));

        if (runtime.identity().topology() == RuntimeIdentity.Topology.CLUSTER) {
            if (commandSubmission == null || !runtime.identity().roles().contains(RuntimeIdentity.Role.API)
                    || tenantId == null || userId == null || !tenantId.equals(MetaContext.getCurrentTenantId())
                    || !userId.equals(MetaContext.getCurrentUserId())) {
                throw new IllegalStateException("Command submission unavailable");
            }
            String code = commandSubmission.submit(taskRequest, tenantId, userId);
            if (!StringUtils.hasText(code)) throw new IllegalStateException("Missing command tracking code");
            return code;
        }
        AsyncTaskDTO dto = asyncTaskService.submitTask(taskRequest, tenantId, userId);
        return dto.getTaskCode();
    }

    private Map<String, Object> resolveHandlerParams(Map<String, Object> execConfig) {
        if (execConfig == null) {
            return Collections.emptyMap();
        }
        Object rawParams = execConfig.get("handlerParams");
        if (!(rawParams instanceof Map<?, ?> rawMap) || rawMap.isEmpty()) {
            return Collections.emptyMap();
        }
        Map<String, Object> params = new HashMap<>();
        for (Map.Entry<?, ?> entry : rawMap.entrySet()) {
            if (entry.getKey() instanceof String key && StringUtils.hasText(key)) {
                params.put(key, entry.getValue());
            }
        }
        return params;
    }

    @SuppressWarnings("unchecked")
    private void executeBpmTrigger(Map<String, Object> execConfig, CommandDefinition command,
                                    Map<String, Object> payload, CommandExecuteRequest request,
                                    Map<String, Object> handlerResults) {
        if (execConfig == null) return;

        Object triggerObj = execConfig.get("bpmTrigger");
        if (triggerObj == null) return;

        Map<String, Object> trigger;
        if (triggerObj instanceof Map<?, ?> m) {
            trigger = (Map<String, Object>) m;
        } else {
            log.warn("Invalid bpmTrigger config for command {}: expected Map, got {}", command.getCode(), triggerObj.getClass());
            return;
        }

        String processKey = (String) trigger.get("processKey");
        if (processKey == null || processKey.isBlank()) {
            log.warn("bpmTrigger.processKey is required for command {}", command.getCode());
            return;
        }

        String recordPid = request != null ? request.getTargetRecordId() : null;
        String businessKey = command.getModelCode() + ":" + (recordPid != null ? recordPid : "new");

        String titleTemplate = (String) trigger.getOrDefault("titleTemplate", command.getCode());
        String title = resolveBpmTitle(titleTemplate, payload, command);

        Map<String, Object> businessData = new HashMap<>();
        businessData.put("modelCode", command.getModelCode());
        businessData.put("recordPid", recordPid);
        businessData.put("commandCode", command.getCode());
        if (payload != null) {
            businessData.put("payload", payload);
        }

        try {
            log.info("BPM trigger: starting process={} for command={}",
                    processKey, command.getCode());
            Map<String, Object> started = workflowCapabilities.execute("start",
                    new WorkflowCapability.WorkflowRequest(
                            MetaContext.exists() ? MetaContext.getCurrentTenantId() : null,
                            MetaContext.exists() ? MetaContext.getCurrentUserId() : null,
                            Map.of("processDefinitionKey", processKey, "businessKey", businessKey,
                                    "variables", businessData, "title", title))).payload();
            if (started.get("processInstanceId") != null) {
                handlerResults.put("workflowProcessInstanceId", started.get("processInstanceId"));
                log.info("workflow started: processKey={}, instanceId={}", processKey, started.get("processInstanceId"));
            }
        } catch (Exception e) {
            log.error("Failed to start workflow for command {}: {}", command.getCode(), e.getMessage(), e);
            throw new BusinessException(ResponseCode.BadParam,
                    "Failed to start approval process: " + e.getMessage());
        }
    }

    private String resolveBpmTitle(String template, Map<String, Object> payload, CommandDefinition command) {
        if (template == null || !template.contains("${")) return template;
        String result = template;
        if (payload != null) {
            for (Map.Entry<String, Object> entry : payload.entrySet()) {
                result = result.replace("${payload." + entry.getKey() + "}",
                        entry.getValue() != null ? entry.getValue().toString() : "");
            }
        }
        result = result.replace("${commandCode}", command.getCode());
        result = result.replace("${modelCode}", command.getModelCode() != null ? command.getModelCode() : "");
        return result;
    }

    private String resolveEffectiveRecordId(CommandExecuteRequest request, Map<String, Object> fieldMapResults) {
        if (request != null && StringUtils.hasText(request.getTargetRecordId())) {
            return request.getTargetRecordId();
        }
        if (fieldMapResults == null) {
            return null;
        }
        Object recordId = fieldMapResults.get("recordPid");
        if (recordId instanceof String recordIdStr && StringUtils.hasText(recordIdStr)) {
            return recordIdStr;
        }
        return null;
    }
}
