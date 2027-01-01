package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.plugin.extension.AiProviderAccessorFactory;
import com.auraboot.framework.file.service.FileService;
import com.auraboot.framework.infrastructure.storage.StorageProvider;
import com.auraboot.framework.meta.service.AsyncTaskExecutor;
import com.auraboot.framework.meta.service.AsyncTaskFailureClassifier;
import com.auraboot.framework.meta.service.AsyncTaskResult;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.plugin.extension.CommandHandlerExtension;
import com.auraboot.framework.plugin.extension.RecordShareAccessor;
import com.auraboot.framework.plugin.extension.TenantProjectionAccessor;
import com.auraboot.framework.plugin.pf4j.BackgroundDataAccessorImpl;
import com.auraboot.framework.plugin.pf4j.BiTemporalAccessorImpl;
import com.auraboot.framework.plugin.pf4j.DynamicDataAccessorImpl;
import com.auraboot.framework.plugin.pf4j.ExtensionRegistry;
import com.auraboot.framework.plugin.pf4j.FileAccessorImpl;
import com.auraboot.framework.plugin.pf4j.IndependentTransactionAccessorImpl;
import com.auraboot.framework.plugin.pf4j.AsyncTaskAccessorImpl;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.transaction.PlatformTransactionManager;
import com.auraboot.framework.plugin.pf4j.TenantProjectionAccessorImpl;
import com.auraboot.module.bitemporal.service.BiTemporalService;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.core.type.TypeReference;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Component;

import java.util.HashMap;
import java.util.Map;
import java.util.Optional;

/**
 * Async executor that runs a plugin {@link CommandHandlerExtension} off the
 * request thread, so long-running command handlers (e.g. bulk Excel imports)
 * do not block the HTTP request and trip the BFF proxy timeout (502).
 *
 * <p>Activated when a command declares {@code handlerParams.async: true}; the
 * {@code HandlerPhase} submits a task of type {@code command-handler} instead of
 * invoking the handler inline (see {@code HandlerPhase}).</p>
 *
 * <p>The plugin {@link CommandHandlerExtension.CommandContext} cannot be
 * persisted, so it is rebuilt here from the JSON-serializable input params using
 * the same platform beans {@code HandlerPhase} uses for the synchronous path:</p>
 * <pre>
 * {
 *   "handlerCode": "bom:import_material_library",
 *   "commandCode": "bom:import_material_library",
 *   "tenantId": 123,
 *   "userId": 45,
 *   "modelCode": "bom_material_master",
 *   "recordPid": null,
 *   "payload": { "source_file_id": "01K..." },
 *   "handlerParams": { "async": true }
 * }
 * </pre>
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class CommandHandlerAsyncTaskExecutor implements AsyncTaskExecutor {

    public static final String TASK_TYPE = "command-handler";

    private final ExtensionRegistry extensionRegistry;
    private final ObjectMapper objectMapper;
    private final DynamicDataService dynamicDataService;

    @Autowired
    @org.springframework.context.annotation.Lazy
    private DeferredCommandAuthorization deferredAuthorization;

    @Autowired
    private com.auraboot.framework.i18n.service.I18nService i18nService;

    @Autowired(required = false)
    private com.auraboot.framework.cloudconfig.service.CloudConfigService cloudConfigService;

    @Autowired(required = false)
    private BiTemporalService biTemporalService;
    @Autowired(required = false)
    private AiProviderAccessorFactory aiProviderAccessorFactory;
    @Autowired(required = false)
    private com.auraboot.framework.plugin.extension.KnowledgeBaseAccessor knowledgeBaseAccessor;

    @Autowired(required = false)
    private FileService fileService;
    @Autowired(required = false)
    private StorageProvider storageProvider;
    @Autowired(required = false)
    private RecordShareAccessor recordShareAccessor;
    @Autowired(required = false)
    private PlatformTransactionManager platformTransactionManager;
    @Autowired(required = false)
    private ObjectProvider<AsyncTaskServiceImpl> asyncTaskServiceProvider;
    @Autowired(required = false)
    private CommandEffectExecutor commandEffectExecutor;

    /** Lazy so the executor → pipeline → phase edge never cycles at startup. */
    @Autowired
    @org.springframework.context.annotation.Lazy
    private com.auraboot.framework.meta.service.CommandExecutor commandExecutor;

    @Autowired
    private com.auraboot.framework.tenant.service.TenantMemberService tenantMemberService;
    @Autowired
    private com.auraboot.framework.rbac.service.UserRoleService userRoleService;

    @Override
    public String getTaskType() {
        return TASK_TYPE;
    }

    @Override
    public AsyncTaskResult execute(JsonNode inputParams, ProgressCallback callback) {
        return executeReviewed(inputParams, callback, platformTransactionManager, null, null);
    }

    AsyncTaskResult executeReviewed(JsonNode inputParams, ProgressCallback callback,
                                    PlatformTransactionManager checkpoints,
                                    java.util.function.Supplier<CommandHandlerExtension> approvedInstance,
                                    ClaimedCommandRunner.Terminal terminal) {
        if (terminal != null && (approvedInstance == null || checkpoints == null))
            throw new IllegalArgumentException("Terminal delivery requires a reviewed claim");
        if (inputParams == null) {
            return AsyncTaskResult.nonRetryableFailure("Missing input params for command-handler task");
        }
        String handlerCode = text(inputParams, "handlerCode");
        String commandCode = text(inputParams, "commandCode");
        if (handlerCode == null || handlerCode.isBlank()) {
            return AsyncTaskResult.nonRetryableFailure("command-handler task missing handlerCode");
        }
        if (commandCode == null || commandCode.isBlank()) {
            return AsyncTaskResult.nonRetryableFailure("command-handler task missing commandCode");
        }
        Long tenantId = longValue(inputParams, "tenantId");
        Long userId = longValue(inputParams, "userId");
        if (!AsyncTaskExecutionContext.matches(tenantId,userId,inputParams))
            return AsyncTaskResult.nonRetryableFailure("Command identity does not match the claimed task");
        String currentUserPid = text(inputParams, "currentUserPid");
        String modelCode = text(inputParams, "modelCode");
        String recordPid = text(inputParams, "recordPid");
        String clientRequestId = text(inputParams, "clientRequestId");
        Long commandExpectedVersion = longValue(inputParams, "commandExpectedVersion");
        Map<String, Object> payload = mapValue(inputParams.get("payload"));

        long startedAt = System.nanoTime();

        Optional<CommandHandlerExtension> pluginHandler = extensionRegistry.getCommandHandler(handlerCode);
        if (pluginHandler.isEmpty()) {
            return AsyncTaskResult.nonRetryableFailure(
                    "No plugin command handler found for: " + handlerCode);
        }
        CommandHandlerExtension handler = pluginHandler.get();

        callback.report(1, "Starting " + (commandCode != null ? commandCode : handlerCode));

        if (tenantId == null || userId == null) {
            return AsyncTaskResult.nonRetryableFailure("Command task requires persisted tenant and user identity");
        }
        MetaContext.Snapshot previousContext = MetaContext.snapshot();
        // Recovery is dispatched by a scheduler with no request-thread context. Always
        // establish persisted task identity rather than relying on TaskDecorator inheritance.
        MetaContext.clear();
        MetaContext.setContext(tenantId, userId, currentUserPid, String.valueOf(userId));
        DynamicDataQueryScope queryScope = DynamicDataQueryScope.open();
        try {
            // Resolve current membership/roles from IAM, never trust a stale role snapshot
            // from the enqueue request or permissions supplied by the task payload.
            var member = tenantMemberService.findByTenantIdAndUserId(tenantId, userId);
            if (member == null || member.getId() == null || member.getId() <= 0
                    || !tenantId.equals(member.getTenantId()) || !userId.equals(member.getUserId())
                    || Boolean.TRUE.equals(member.getDeletedFlag())
                    || !com.auraboot.framework.common.constant.StatusConstants.ACTIVE.equalsIgnoreCase(member.getStatus())) {
                if (approvedInstance != null) return ClaimedCommandRunner.membershipRejected();
                return AsyncTaskResult.nonRetryableFailure("Command task initiator is not an active tenant member");
            }
            var roles = userRoleService.getRoleIdsByMemberIdAndTenantId(member.getId(), tenantId);
            MetaContext.setContext(tenantId, userId, currentUserPid, String.valueOf(userId),
                    roles == null ? java.util.Set.of() : new java.util.HashSet<>(roles));
            MetaContext.setMemberId(member.getId());
            var initialRoles = java.util.Set.copyOf(MetaContext.getCurrentRoleIds());
            Long memberId = member.getId();
            AsyncTaskExecutionContext.authorizeCheckpoints(() -> {
                var current = tenantMemberService.findByTenantIdAndUserId(tenantId,userId);
                if (current == null || !memberId.equals(current.getId()) || !memberId.equals(MetaContext.getCurrentMemberId())
                        || !tenantId.equals(current.getTenantId()) || !userId.equals(current.getUserId())
                        || Boolean.TRUE.equals(current.getDeletedFlag()) || !"active".equalsIgnoreCase(current.getStatus())
                        || !initialRoles.equals(MetaContext.getCurrentRoleIds())
                        || !initialRoles.equals(java.util.Set.copyOf(userRoleService.getRoleIdsByMemberIdAndTenantId(memberId,tenantId))))
                    throw new org.springframework.security.access.AccessDeniedException("Checkpoint membership changed");
            });
            if (inputParams.path("dispatchThroughPipeline").asBoolean(false)) {
                // Checkpointed follow-ups need the current command definition, target authority,
                // secret capabilities and audit boundary, not the enqueue caller's old settings.
                if (!inputParams.path("resumeOnRestart").asBoolean(false) || commandExecutor == null
                        || commandCode == null || !commandCode.equals(handlerCode)
                        || recordPid == null || recordPid.isBlank()) {
                    return AsyncTaskResult.nonRetryableFailure("Invalid resumable pipeline command");
                }
                var request = new com.auraboot.framework.meta.dto.CommandExecuteRequest();
                request.setTargetRecordPid(recordPid);
                request.setTargetRecordId(recordPid);
                request.setPayload(payload);
                if (clientRequestId != null && !clientRequestId.isBlank()) request.setClientRequestId(clientRequestId);
                var review=AsyncTaskExecutionContext.pipelineReview();
                if (review!=null) review.bind(request,commandCode,handler);
                var result = commandExecutor.execute(commandCode, request);
                if (result == null || !"completed".equals(result.getPhaseReached())) {
                    return AsyncTaskResult.nonRetryableFailure("Resumable pipeline command did not complete");
                }
                callback.report(100, "Completed");
                return AsyncTaskResult.ok(objectMapper.valueToTree(result.getData() == null ? Map.of() : result.getData()));
            }
            if (deferredAuthorization == null) throw new org.springframework.security.access.AccessDeniedException(
                    "Deferred command authorization is unavailable");
            DeferredCommandAuthorization.Decision delivery;
            try {
                delivery = deferredAuthorization.authorize(commandCode, handlerCode, modelCode, recordPid,
                        payload, clientRequestId, commandExpectedVersion);
            } catch (com.auraboot.framework.meta.service.impl.pipeline.CommandPipeline.DeferredVersionConflict stale) {
                if (approvedInstance == null) throw stale;
                if (terminal != null) {
                    if (!(checkpoints instanceof org.springframework.jdbc.datasource.DataSourceTransactionManager manager)
                            || commandEffectExecutor == null)
                        throw new IllegalStateException("Missing version rejection audit writer");
                    var owner = AsyncTaskExecutionContext.require();
                    long duration = java.util.concurrent.TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startedAt);
                    String reason = stale.getMessage();
                    return ClaimedCommandRunner.pendingVersionRejection(owner, manager.getDataSource(),
                            () -> commandEffectExecutor.saveJoinedVersionRejection(tenantId, commandCode,
                                    userId, payload, owner.taskCode(), reason, duration));
                }
                recordAsyncAudit(tenantId, userId, commandCode, payload, Map.of(), false, stale.getMessage(), startedAt);
                return ClaimedCommandRunner.versionRejected();
            }

            com.auraboot.framework.plugin.pf4j.CommandHandlerCapabilityGuard.requireAvailable(
                    handler, handlerCode, aiProviderAccessorFactory != null, knowledgeBaseAccessor != null);
            String namespace = handlerCode.contains(":") ? handlerCode.split(":")[0] : null;
            Map<String, Object> pluginSettings = new HashMap<>(delivery.handlerParams());
            pluginSettings.put("__commandCode", commandCode != null ? commandCode : handlerCode);
            pluginSettings.put("__handlerCode", handlerCode);
            if (userId != null) {
                pluginSettings.put("__currentUser", userId.toString());
            }
            if (currentUserPid != null && !currentUserPid.isBlank()) {
                pluginSettings.put(CommandHandlerExtension.CURRENT_USER_PID_KEY,
                        currentUserPid.trim());
            }
            if (clientRequestId != null && !clientRequestId.isBlank()) {
                pluginSettings.put(CommandHandlerExtension.CLIENT_REQUEST_ID_KEY,
                        clientRequestId.trim());
            }
            if (delivery.expectedVersion() != null) {
                pluginSettings.put(CommandHandlerExtension.EXPECTED_VERSION_KEY,
                        delivery.expectedVersion());
            }
            com.auraboot.framework.plugin.pf4j.TenantSecretAccessorImpl.install(
                    pluginSettings, tenantId, cloudConfigService, objectMapper);
            pluginSettings.put("__dataAccessor", new DynamicDataAccessorImpl(dynamicDataService));
            if (commandExecutor != null) {
                // Q03-04: async-dispatched handlers must get the same nested
                // command dispatch bridge as pipeline HandlerPhase, or chains
                // like parse_gerber → compute_process_fee silently fall back to
                // unaudited direct calls on the production async path.
                pluginSettings.put(CommandHandlerExtension.COMMAND_DISPATCHER_ACCESSOR_KEY,
                        new com.auraboot.framework.plugin.pf4j.CommandDispatcherAccessorImpl(commandExecutor));
            }
            if (Boolean.TRUE.equals(pluginSettings.get(TenantProjectionAccessor.OPT_IN_HANDLER_PARAM))) {
                pluginSettings.put(CommandHandlerExtension.TENANT_PROJECTION_ACCESSOR_KEY,
                        new TenantProjectionAccessorImpl(tenantId,
                                new BackgroundDataAccessorImpl(dynamicDataService)));
            }
            // A command launched by an async handler may itself enqueue a follow-up
            // command (for example, attachment upload -> Gerber parse). Resolve the
            // task service lazily to avoid a bean cycle with its executor registry.
            AsyncTaskServiceImpl asyncTaskService = asyncTaskServiceProvider == null
                    ? null : asyncTaskServiceProvider.getIfAvailable();
            if (asyncTaskService != null) {
                pluginSettings.put(CommandHandlerExtension.ASYNC_TASK_ACCESSOR_KEY,
                        new AsyncTaskAccessorImpl(asyncTaskService, objectMapper, tenantId, userId));
            }
            if (checkpoints != null) {
                pluginSettings.put(CommandHandlerExtension.INDEPENDENT_TRANSACTION_ACCESSOR_KEY,
                        new IndependentTransactionAccessorImpl(checkpoints, dynamicDataService));
            } else if (inputParams.path("resumeOnRestart").asBoolean(false)) {
                return AsyncTaskResult.nonRetryableFailure("Resumable command requires checkpoint transactions");
            }
            final ProgressCallback cb = callback;
            pluginSettings.put("__progressReporter",
                    (java.util.function.BiConsumer<Integer, String>)
                            (pct, msg) -> cb.report(pct == null ? 0 : pct, msg));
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
                        new FileAccessorImpl(fileService, storageProvider, userId));
            }
            if (recordShareAccessor != null) {
                pluginSettings.put(RecordShareAccessor.SETTINGS_KEY, recordShareAccessor);
            }

            CommandHandlerExtension.CommandContext pluginContext =
                    CommandHandlerExtension.CommandContext.builder()
                            .tenantId(tenantId)
                            .namespace(namespace)
                            .commandType(handlerCode)
                            .modelCode(modelCode)
                            .recordId(recordPid)
                            .payload(delivery.payload())
                            .settings(pluginSettings)
                            .dryRun(false)
                            .build();

            // Only a current delivery decision can install execution authority. The task's
            // commandAuthority/commandPermitScope and handlerParams are historical intent.
            // Snapshot the authorized payload before the handler can modify nested values.
            JsonNode terminalPayload = terminal == null ? null : objectMapper.valueToTree(delivery.payload());
            if (terminal != null && !terminalPayload.isObject())
                throw new IllegalArgumentException("Terminal delivery requires an object payload");
            String commandAuthority = delivery.authority();
            java.util.function.Supplier<Object> invocation = () -> {
                try {
                    if (approvedInstance != null && (approvedInstance.get() != handler
                            || extensionRegistry.getCommandHandler(handlerCode).orElse(null) != handler))
                        throw new org.springframework.security.access.AccessDeniedException("Reviewed handler changed");
                    return handler.execute(pluginContext);
                } catch (Exception ex) {
                    throw new CommandHandlerInvocationException(ex);
                }
            };
            if (commandAuthority != null) {
                java.util.function.Supplier<Object> delegate = invocation;
                invocation = () -> MetaContext.runWithCommandAuthority(commandAuthority, delegate);
            }
            String commandPermitScope = delivery.scope();
            java.util.function.Supplier<Object> permittedInvocation = invocation;
            java.util.function.Supplier<Object> commandScopedInvocation = commandCode == null
                    ? permittedInvocation
                    : () -> MetaContext.runWithAuthorizedCommandCode(commandCode, permittedInvocation);
            Object result = commandPermitScope == null
                    ? permittedInvocation.get()
                    : MetaContext.runWithCommandPermitPlan(
                            commandPermitScope,
                            delivery.expectedVersion(),
                            modelCode,
                            recordPid,
                            commandScopedInvocation);
            JsonNode data = result == null
                    ? objectMapper.createObjectNode()
                    : objectMapper.valueToTree(result);
            if (terminal != null) {
                if (result == null || !data.isObject())
                    throw new IllegalStateException("Terminal delivery requires an object result");
                var accessor = new IndependentTransactionAccessorImpl(checkpoints, dynamicDataService);
                appendTerminal(work -> accessor.requiresNew(ignored -> {
                    if (extensionRegistry.getCommandHandler(handlerCode).orElse(null) != handler)
                        throw new org.springframework.security.access.AccessDeniedException("Reviewed handler changed");
                    work.run();
                    return null;
                }), () -> terminal.append(commandCode, modelCode, mapValue(terminalPayload), mapValue(data)));
            }
            callback.report(100, "Completed");
            recordAsyncAudit(tenantId, userId, commandCode != null ? commandCode : handlerCode, payload,
                    result instanceof Map<?, ?> ? mapValue(data) : Map.of(),
                    true, null, startedAt);
            return AsyncTaskResult.ok(data);
        } catch (CommandHandlerInvocationException wrapped) {
            log.error("Async command handler {} failed", handlerCode, wrapped.getCause());
            Throwable cause = wrapped.getCause();
            recordAsyncAudit(tenantId, userId, commandCode != null ? commandCode : handlerCode, payload,
                    Map.of(), false, cause.getMessage(), startedAt);
            return failureResult(cause, text(inputParams, "locale"));
        } catch (Exception ex) {
            // Async-task boundary: any handler failure (CommandHandlerExtension.execute
            // declares `throws Exception`) must be reported as a task failure result —
            // not swallowed and not rethrown — so the task framework records FAILED with
            // the message. This is a terminal boundary catch, not a self-heal/fallback.
            log.error("Async command handler {} failed", handlerCode, ex);
            recordAsyncAudit(tenantId, userId, commandCode != null ? commandCode : handlerCode, payload,
                    Map.of(), false, ex.getMessage(), startedAt);
            return failureResult(ex, text(inputParams, "locale"));
        } finally {
            queryScope.close();
            MetaContext.clear();
            MetaContext.restore(previousContext);
        }
    }

    private void recordAsyncAudit(Long tenantId, Long userId, String commandCode,
                                  Map<String, Object> payload, Map<String, Object> result,
                                  boolean success, String error, long startedAt) {
        if (commandEffectExecutor == null) return;
        commandEffectExecutor.saveAuditLog(tenantId, commandCode, null, userId,
                payload, result, success, error,
                java.util.concurrent.TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - startedAt),
                "async_handler", Map.of());
    }

    private AsyncTaskResult failureResult(Throwable failure, String locale) {
        String message = failure.getMessage() != null ? failure.getMessage() : failure.toString();
        if (failure instanceof com.auraboot.framework.plugin.extension.PluginCommandRejectionException rejection) {
            String effectiveLocale = locale == null || locale.isBlank() ? "zh-CN" : locale;
            message = java.util.Objects.requireNonNull(
                    i18nService.getMessage(effectiveLocale, rejection.messageKey(), rejection.messageArgs()),
                    "Missing translation for plugin rejection: " + rejection.messageKey());
        }
        return AsyncTaskFailureClassifier.isRetryable(failure)
                ? AsyncTaskResult.retryableFailure(message)
                : AsyncTaskResult.nonRetryableFailure(message);
    }

    private String text(JsonNode node, String field) {
        JsonNode v = node.get(field);
        return (v == null || v.isNull()) ? null : v.asText();
    }

    private Long longValue(JsonNode node, String field) {
        JsonNode v = node.get(field);
        return (v == null || v.isNull()) ? null : v.asLong();
    }

    /**
     * Carries a handler's checked exception out of the authority scope's Supplier. Unwrapped and
     * reported as a task failure exactly like the direct path — the scope must not change how a
     * handler failure surfaces.
     */
    private static final class CommandHandlerInvocationException extends RuntimeException {
        CommandHandlerInvocationException(Throwable cause) {
            super(cause);
        }
    }

    // A shared strict stream can change after the independent REPEATABLE_READ snapshot.
    // Only a rejected append may be repeated. Never retry plugin code, commit or rollback errors.
    static void appendTerminal(java.util.function.Consumer<Runnable> checkpoint, Runnable append) {
        for (int attempt = 1; ; attempt++) {
            try {
                checkpoint.accept(() -> {
                    try {
                        append.run();
                    } catch (RuntimeException failure) {
                        Throwable cause = org.springframework.core.NestedExceptionUtils.getMostSpecificCause(failure);
                        if (cause instanceof java.sql.SQLException sql && "40001".equals(sql.getSQLState()))
                            throw new TerminalSerializationFailure(failure);
                        throw failure;
                    }
                });
                return;
            } catch (TerminalSerializationFailure rejected) {
                if (attempt >= 3) throw (RuntimeException) rejected.getCause();
                log.info("Retrying rolled-back terminal append after serialization conflict, attempt {}", attempt + 1);
            }
        }
    }

    private static final class TerminalSerializationFailure extends RuntimeException {
        private TerminalSerializationFailure(RuntimeException cause) { super(cause); }
    }

    private Map<String, Object> mapValue(JsonNode node) {
        if (node == null || node.isNull() || !node.isObject()) {
            return new HashMap<>();
        }
        return objectMapper.convertValue(node, new TypeReference<Map<String, Object>>() {});
    }
}
