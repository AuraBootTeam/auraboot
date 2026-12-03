package com.auraboot.framework.meta.service.impl.pipeline.phases;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.common.constant.ResponseCode;
import com.auraboot.framework.exception.BusinessException;
import com.auraboot.framework.meta.entity.CommandDefinition;
import com.auraboot.framework.meta.exception.MetaRecordNotFoundException;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.meta.service.impl.pipeline.CommandPermitPlan;
import com.auraboot.framework.meta.service.impl.pipeline.CommandPhase;
import com.auraboot.framework.meta.service.impl.pipeline.CommandPipelineContext;
import com.auraboot.framework.permission.engine.model.PermissionResult;
import com.auraboot.framework.permission.service.PermissionFacade;
import com.auraboot.framework.plugin.pf4j.ExtensionRegistry;
import com.auraboot.framework.tenant.dao.entity.TenantMember;
import com.auraboot.framework.tenant.service.TenantMemberService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.ApplicationContext;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.TransactionDefinition;
import org.springframework.transaction.support.TransactionTemplate;
import org.springframework.util.StringUtils;

import java.util.Map;
import java.util.Optional;

/**
 * Decides, at the boundary, whether the caller may act on the record they NAMED in the request.
 *
 * <p>Authorization for a command currently happens twice at different depths: this pipeline checks
 * whether the caller may run the command, and then the data layer separately re-checks the caller's
 * record-level read for every row the handler happens to touch. The second check does not know the
 * first one happened, which is how a caller authorized to run price sourcing had the sourcing's own
 * bookkeeping write refused (2026-07-22).</p>
 *
 * <p>The fix is to stop projecting the caller's read permission onto rows the handler DERIVES. But
 * that projection is also, incidentally, what stops a caller from acting on a record they cannot
 * see — and that protection must not be lost with it. So it moves here, where the request names the
 * record, and where "which record" is still a meaningful question. Rows the handler derives for
 * itself (evidence, audit, roll-ups) are internal bookkeeping and are deliberately out of scope.</p>
 *
 * <p><b>This is an enforcing gate.</b> It runs before idempotency lookup, so a caller whose row
 * access was revoked cannot use a previously known request key to retrieve a cached result. The
 * former observe/off migration modes were intentionally removed once command permit plans became
 * authoritative: an authorization gate cannot safely be configurable as fail-open.</p>
 */
@Slf4j
@Component
@Order(250)
@RequiredArgsConstructor
public class CommandTargetScopePhase implements CommandPhase {

    /** The caller cannot read the record they named — a BOLA refusal. */
    static final String REASON_TARGET_NOT_READABLE = "target_record_not_readable";

    private final DynamicDataService dynamicDataService;
    private final ApplicationContext applicationContext;
    private final PlatformTransactionManager transactionManager;
    private final ExtensionRegistry extensionRegistry;

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private com.auraboot.framework.permission.service.BusinessCommandRecordAuthorization businessAuthorization;

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private com.auraboot.framework.permission.service.DomainCommandAuthorization domains;

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private com.auraboot.framework.meta.service.impl.CommandResultProjectionService resultProjection;

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private com.auraboot.framework.meta.service.impl.CommandPublicOutputProjectionService publicOutputProjection;


    @Override
    public String name() {
        return "target_scope";
    }

    @Override
    public boolean shouldSkip(CommandPipelineContext ctx) {
        CommandDefinition command = ctx.getCommand();
        requireBusinessOwnerBinding(ctx);
        if (com.auraboot.framework.meta.security.NativeBusinessCommandContract.declaresCreation(ctx)) {
            var contract = com.auraboot.framework.meta.security.NativeBusinessCommandContract.require(ctx, extensionRegistry);
            if (ctx.getRequest().getTargetRecordId() != null)
                throw new BusinessException(ResponseCode.FORBIDDEN, "Native creation cannot name an existing target");
            ctx.setNativeCreationContract(contract);
            return true;
        }
        if (businessTargetAuthorization(ctx) && (command == null || !StringUtils.hasText(command.getModelCode())
                || ctx.getRequest() == null || !StringUtils.hasText(ctx.getRequest().getTargetRecordId()))) {
            throw new BusinessException(ResponseCode.FORBIDDEN, "Business target policy requires a named record");
        }
        return command == null
                || !StringUtils.hasText(command.getModelCode())
                || !StringUtils.hasText(ctx.getRequest().getTargetRecordId())
                || (!ctx.isDeferredHandlerAuthorization() && isHandlerManagedTarget(ctx)
                    && targetRecordAction(ctx) == null && !protectedTargetAuthorization(ctx));
    }

    /** Server-owned command metadata; callers cannot turn a write into a read. */
    private String targetRecordAction(CommandPipelineContext ctx) {
        Object params = ctx.getExecConfig() == null ? null : ctx.getExecConfig().get("handlerParams");
        if (!(params instanceof Map<?, ?> values)) return null;
        Object action = values.get("targetRecordAction");
        if (action == null) return null;
        String value = String.valueOf(action);
        if (!java.util.Set.of("read", "update", "delete").contains(value)) {
            throw new BusinessException(ResponseCode.FORBIDDEN, "Invalid target record action policy");
        }
        return value;
    }

    private String targetAuthorizationPolicy(CommandPipelineContext ctx) {
        Object params = ctx.getExecConfig() == null ? null : ctx.getExecConfig().get("handlerParams");
        if (!(params instanceof Map<?, ?> values) || !values.containsKey("targetRecordAuthorization")) return null;
        Object policy = values.get("targetRecordAuthorization");
        if (!"handler".equals(policy) && !"business".equals(policy)) {
            throw new BusinessException(ResponseCode.FORBIDDEN, "Invalid target authorization policy");
        }
        return String.valueOf(policy);
    }

    private boolean handlerTargetAuthorization(CommandPipelineContext ctx) {
        return "handler".equals(targetAuthorizationPolicy(ctx));
    }

    private boolean businessTargetAuthorization(CommandPipelineContext ctx) {
        return "business".equals(targetAuthorizationPolicy(ctx));
    }

    private boolean protectedTargetAuthorization(CommandPipelineContext ctx) {
        return targetAuthorizationPolicy(ctx) != null;
    }

    private void requireBusinessOwnerBinding(CommandPipelineContext context) {
        if(extensionRegistry==null || context==null || context.getCommand()==null)return;
        var canonical=extensionRegistry.getBusinessResourceOwner(context.getCommandCode()).orElse(null);
        var resolved=extensionRegistry.getBusinessResourceOwner(resolveHandlerCode(context)).orElse(null);
        var owner=canonical==null?resolved:canonical;
        if(owner==null)return;
        if(canonical!=null && canonical!=resolved || !businessTargetAuthorization(context))
            throw new BusinessException(ResponseCode.FORBIDDEN,"The business owner contract cannot be disabled or replaced");
        try {com.auraboot.framework.plugin.pf4j.BusinessResourcePermissionContract.require(context,
                (com.auraboot.framework.plugin.extension.BusinessResourceAuthorization)owner);}
        catch(org.springframework.security.access.AccessDeniedException denied){
            throw new BusinessException(ResponseCode.FORBIDDEN,"The business owner contract does not match the command");
        }
    }

    private boolean isHandlerManagedTarget(CommandPipelineContext ctx) {
        String handlerCode = resolveHandlerCode(ctx);
        return Optional.ofNullable(extensionRegistry)
                .flatMap(registry -> registry.getCommandHandler(handlerCode))
                .map(handler -> {
                    boolean requiresPersistence = handler.requiresDslPersistence(
                            handlerCode, ctx.getExecConfig(), ctx.getRequest());
                    ctx.setHasPluginHandler(true);
                    ctx.setPluginRequiresDslPersistence(requiresPersistence);
                    return !requiresPersistence;
                })
                .orElse(false);
    }

    private String resolveHandlerCode(CommandPipelineContext ctx) {
        Map<String, Object> config = ctx.getExecConfig();
        if (config != null) {
            Object handler = config.get("handler");
            if (handler instanceof String handlerCode && StringUtils.hasText(handlerCode)) {
                return handlerCode.trim();
            }
        }
        return ctx.getCommandCode();
    }

    @Override
    public void execute(CommandPipelineContext ctx) {
        requireBusinessOwnerBinding(ctx);
        var nativeOwner = springTargetAuthorizer(ctx);
        if (nativeOwner != null) {
            if (businessTargetAuthorization(ctx)) throw new BusinessException(ResponseCode.FORBIDDEN,
                    "Business target policy requires one explicit plugin owner");
            if (ctx.getAuthorizationVerdict() == null || !ctx.getAuthorizationVerdict().isAuthorized()
                    || !java.util.Objects.equals(ctx.getTenantId(), MetaContext.getCurrentTenantId())
                    || !java.util.Objects.equals(ctx.getUserId(), MetaContext.getCurrentUserId())
                    || !StringUtils.hasText(MetaContext.getCurrentUserPid())) {
                throw new BusinessException(ResponseCode.FORBIDDEN, "Target authorization context is missing");
            }
            try {
                long revision = nativeOwner.authorizeTarget(
                        com.auraboot.framework.meta.service.CommandHandlerContext.builder()
                                .commandCode(ctx.getCommandCode()).modelCode(ctx.getCommand().getModelCode())
                                .targetRecordId(ctx.getRequest().getTargetRecordId())
                                .payload(ctx.getRequest().getPayload())
                                .tenantId(ctx.getTenantId()).userId(ctx.getUserId()).build());
                if (revision < 1) throw new IllegalStateException("Target authorizer returned an invalid revision");
                ctx.setTargetRecordVersion(revision);
                ctx.setTargetRecordReadable(true);
                ctx.recordPhaseDecision(CommandPermitPlan.PhaseDecision.abstain(name()));
                return;
            } catch (org.springframework.security.access.AccessDeniedException denied) {
                ctx.recordPhaseDecision(CommandPermitPlan.PhaseDecision.deny(REASON_TARGET_NOT_READABLE, name()));
                throw denied;
            }
        }
        // An authorization gate that cannot evaluate must fail closed. This includes lookup,
        // membership and permission-engine failures; none may degrade into an idempotent replay.
        Boolean readable = evaluateReadableInIsolatedTransaction(ctx);

        if (readable == null) {
            // No subject, or the named record does not exist — no authorization decision to make.
            ctx.recordPhaseDecision(CommandPermitPlan.PhaseDecision.abstain(name()));
            return;
        }
        ctx.setTargetRecordReadable(readable);
        if (readable) {
            // A gate, not a grant: a readable target means this phase has no objection, not that it
            // authorizes. Only the RBAC capability phase (@200) emits PERMIT; if this phase granted,
            // an undeclared command on any record the caller can see would read as authorized —
            // conflating "can see" with "may act", the exact projection the 2026-07-22 incident came
            // from. So it abstains.
            ctx.recordPhaseDecision(CommandPermitPlan.PhaseDecision.abstain(name()));
            return;
        }

        // The caller cannot see the record they named. Record the refusal for the permit plan
        // before throwing so the complete boundary decision remains auditable.
        ctx.recordPhaseDecision(
                CommandPermitPlan.PhaseDecision.deny(REASON_TARGET_NOT_READABLE, name()));
        log.info("Boundary target-scope check denied: command={} model={} record={}",
                ctx.getCommandCode(), ctx.getCommand().getModelCode(),
                ctx.getRequest().getTargetRecordId());
        throw new BusinessException(ResponseCode.FORBIDDEN,
                "Access denied: you do not have permission to view this record");
    }

    private com.auraboot.framework.meta.service.CommandTargetAuthorizer springTargetAuthorizer(
            CommandPipelineContext ctx) {
        if (ctx.getRulesByType() == null) return null;
        com.auraboot.framework.meta.service.CommandTargetAuthorizer selected = null;
        for (var rule : ctx.getRulesByType().getOrDefault("handler", java.util.List.of())) {
            if (!StringUtils.hasText(rule.getHandlerClass())) continue;
            var handlers = applicationContext.getBeansOfType(com.auraboot.framework.meta.service.CommandHandler.class);
            var handler = handlers.get(rule.getHandlerClass());
            if (handler == null) handler = handlers.values().stream()
                    .filter(candidate -> rule.getHandlerClass().equals(candidate.getHandlerName()))
                    .findFirst().orElse(null);
            if (!(handler instanceof com.auraboot.framework.meta.service.CommandTargetAuthorizer authorizer)) continue;
            if (handler.requiresDslPersistence(ctx.getCommandCode(), ctx.getExecConfig(), ctx.getRequest())
                    || selected != null) {
                throw new BusinessException(ResponseCode.FORBIDDEN, "Ambiguous target ownership policy");
            }
            selected = authorizer;
        }
        return selected;
    }

    /**
     * Keep a boundary read failure from poisoning the outer command transaction.
     *
     * <p>PostgreSQL marks the whole transaction aborted after a statement error. Catching the
     * resulting exception is therefore not enough: the outer transaction would remain aborted.
     * A new transaction gives the boundary read its own rollback boundary; the exception is then
     * rethrown and the gate fails closed without contaminating unrelated transaction state.</p>
     */
    private Boolean evaluateReadableInIsolatedTransaction(CommandPipelineContext ctx) {
        TransactionTemplate transaction = new TransactionTemplate(transactionManager);
        transaction.setPropagationBehavior(TransactionDefinition.PROPAGATION_REQUIRES_NEW);
        // Every boundary evaluation is a pure authorization read. A weak write-capable snapshot
        // here cannot serve the human native-read projection (the boundary suspends the command's
        // own transaction), so every boundary reads one coherent read-only MVCC view — the
        // business-owner path previously had this; ordinary plugin commands need it just as much.
        transaction.setIsolationLevel(TransactionDefinition.ISOLATION_REPEATABLE_READ);
        transaction.setReadOnly(true);
        return transaction.execute(status -> evaluateReadable(ctx));
    }

    /**
     * @return whether the caller may read the named target, or null when there is nothing to decide
     *         (no subject in context, or the target does not resolve).
     */
    private Boolean evaluateReadable(CommandPipelineContext ctx) {
        String modelCode = ctx.getCommand().getModelCode();
        String recordId = ctx.getRequest().getTargetRecordId();

        // Read the record itself out of the caller's projection: the boundary has to SEE the row to
        // judge it, and reading it through the very gate we are evaluating would be circular.
        Map<String, Object> record;
        try {
            record = MetaContext.runWithCommandPermitScope("ALL",
                    () -> dynamicDataService.getById(modelCode, recordId));
        } catch (MetaRecordNotFoundException missing) {
            // Protected targets absent from this tenant's scope are denied like a null lookup.
            // Other lookup failures still propagate; ordinary commands retain not-found behavior.
            if (protectedTargetAuthorization(ctx)) return false;
            throw missing;
        }
        if (record == null) {
            if (protectedTargetAuthorization(ctx)) return false;
            // A missing record is not an authorization answer — later phases surface "not found".
            return null;
        }
        ctx.setTargetRecordVersion(resolveRecordVersion(record));

        if (businessTargetAuthorization(ctx)) {
            boolean nativeCommand = !"custom".equals(ctx.getExecConfig().get("type"))
                    && extensionRegistry.getBusinessResourceOwner(resolveHandlerCode(ctx)).isEmpty();
            var nativeContract = nativeCommand
                    ? com.auraboot.framework.meta.security.NativeBusinessCommandContract.require(ctx, extensionRegistry) : null;
            Long member = resolveMemberId(ctx);
            String action = targetRecordAction(ctx);
            if (businessAuthorization == null || member == null || action == null
                    || ctx.getTargetRecordVersion() == null || ctx.getTargetRecordVersion() < 0
                    || (!nativeCommand && !isHandlerManagedTarget(ctx)) || ctx.getAuthorizationVerdict() == null
                    || !ctx.getAuthorizationVerdict().isAuthorized()
                    || com.auraboot.framework.application.security.MachineDataAccessContext.isActive()
                    || com.auraboot.framework.openplatform.service.InstalledIntegrationExecution.active()
                    || !java.util.Objects.equals(ctx.getTenantId(), MetaContext.getCurrentTenantId())
                    || !java.util.Objects.equals(ctx.getUserId(), MetaContext.getCurrentUserId())
                    || !java.util.Objects.equals(recordId, record.get("pid"))) return false;
            com.auraboot.framework.plugin.extension.BusinessResourceAuthorization owner = null;
            java.util.List<String> codes;
            if (nativeContract != null) {
                codes = nativeContract.permissions();
            } else {
                var handler=extensionRegistry.getCommandHandler(resolveHandlerCode(ctx)).orElse(null);
                if (!(handler instanceof com.auraboot.framework.plugin.extension.BusinessResourceAuthorization resourceOwner)) return false;
                owner = resourceOwner;
                try {codes=com.auraboot.framework.plugin.pf4j.BusinessResourcePermissionContract.require(ctx,owner);}
                catch(org.springframework.security.access.AccessDeniedException denied){return false;}
            }

            var result = nativeContract != null
                    ? businessAuthorization.resolveNative(member, codes, modelCode, record, action)
                    : domains != null && ctx.getAuthorizationVerdict() != null && domains.isDomain(ctx.getAuthorizationVerdict().permissionCode())
                        ? businessAuthorization.resolveForAction(member, codes, modelCode, record, action)
                        : businessAuthorization.resolve(member, codes, modelCode, record);
            if (result == null || !result.result().granted()) return false;
            if (com.auraboot.framework.meta.security.NativeBusinessCommandContract.declaresTransition(ctx))
                com.auraboot.framework.meta.security.NativeBusinessCommandContract.validateTransitionState(ctx.getExecConfig(), record, true);
            ctx.setBusinessGrantDecision(result);
            ctx.setBusinessTargetAuthorization(new CommandPipelineContext.BusinessTargetAuthorization(
                    ctx.getCommandCode(), modelCode, recordId, action, ctx.getTenantId(), ctx.getUserId(), member));
            if(owner!=null) {
                ctx.setBusinessTenantSecrets(com.auraboot.framework.plugin.pf4j.BusinessTenantSecretContract.references(owner));
                com.auraboot.framework.meta.service.impl.CommandBusinessActorAuthorization.require(ctx,owner,dynamicDataService,record);
            }
            if (resultProjection != null) ctx.setBusinessResultProjection(nativeContract != null
                    ? resultProjection.prepareNative(ctx, nativeContract) : resultProjection.prepare(ctx,owner));
            if (ctx.getBusinessResultProjection()!=null && ctx.getBusinessResultProjection().requiresRootDocuments())
                ctx.setBusinessResultProjection(ctx.getBusinessResultProjection().bindRootDocuments(record));
            if (owner != null && !owner.businessArtifactFields().isEmpty() && owner.publicBusinessResourceFields().isEmpty())
                throw new org.springframework.security.access.AccessDeniedException("Artifact sources must be declared before idempotency lookup");
            if (owner != null && !owner.publicBusinessResourceFields().isEmpty()) {
                if (publicOutputProjection == null) throw new org.springframework.security.access.AccessDeniedException("Public output policy service is unavailable");
                ctx.setPublicOutputProjection(publicOutputProjection.prepare(ctx, owner));
            }
            if (owner != null && (!owner.businessArtifactRootBindingFields().isEmpty() || !owner.businessArtifactIntentBindingFields().isEmpty())) {
                if (publicOutputProjection == null || ctx.getPublicOutputProjection() == null)
                    throw new org.springframework.security.access.AccessDeniedException("Artifact root binding is unavailable");
                ctx.setArtifactRootBinding(publicOutputProjection.prepareArtifactBinding(ctx,owner,record));
            }
            return true;
        }

        if (com.auraboot.framework.application.security.MachineDataAccessContext.isActive()) {
            var decision = com.auraboot.framework.application.security.MachineDataAccessContext.requireDecision(modelCode);
            String action = targetRecordAction(ctx);
            if (action == null) action = "delete".equals(ctx.getExecConfig().get("type")) ? "delete" : "update";
            decision.requireAction(action);
            return decision.permits(record);
        }

        // The authorization phase has already resolved this exact target (or its explicitly
        // declared aggregate reference) and verified an active record-share grant. Re-running
        // ordinary model RBAC here would erase that record-scoped grant for collaborator roles.
        if (!handlerTargetAuthorization(ctx) && ctx.getAuthorizationVerdict() != null
                && ctx.getAuthorizationVerdict().isAuthorized()
                && ctx.getAuthorizationVerdict().permissionCode() != null
                && ctx.getAuthorizationVerdict().permissionCode().startsWith("record-share:")) {
            String requiredAction = targetRecordAction(ctx);
            // The prior grant may name an aggregate root, but its action cannot be upgraded.
            return requiredAction == null || ctx.getAuthorizationVerdict().permissionCode().endsWith(":" + requiredAction);
        }

        Long memberId = resolveMemberId(ctx);
        if (memberId == null) {
            if (protectedTargetAuthorization(ctx)) return false;
            // No subject to evaluate (system/scheduled invocation), but D5 still retains the
            // server-loaded target version for the write that follows.
            return null;
        }

        if (handlerTargetAuthorization(ctx)) {
            if (ctx.getAuthorizationVerdict() == null || !ctx.getAuthorizationVerdict().isAuthorized()
                    || !isHandlerManagedTarget(ctx) || !StringUtils.hasText(MetaContext.getCurrentUserPid())
                    || !java.util.Objects.equals(ctx.getTenantId(), MetaContext.getCurrentTenantId())
                    || !java.util.Objects.equals(ctx.getUserId(), MetaContext.getCurrentUserId())) {
                throw new BusinessException(ResponseCode.FORBIDDEN, "Handler target authorization context is missing");
            }
            var handler = extensionRegistry.getCommandHandler(resolveHandlerCode(ctx)).orElseThrow(
                    () -> new BusinessException(ResponseCode.FORBIDDEN, "Target authorization handler is missing"));
            var delegate = new com.auraboot.framework.plugin.pf4j.DynamicDataAccessorImpl(dynamicDataService);
            var reads = new com.auraboot.framework.plugin.extension.RecordReadAccessor() {
                public Map<String,Object> getById(String model, String id) {
                    return MetaContext.runWithCommandPermitScope("ALL", () -> delegate.getById(model, id));
                }
                public com.auraboot.framework.plugin.extension.DataPage queryPage(String model,
                        com.auraboot.framework.plugin.extension.DataPageQuery query) {
                    return MetaContext.runWithCommandPermitScope("ALL", () -> delegate.queryPage(model, query));
                }
                @Override
                public boolean canReadInCallerScope(String model, String id) {
                    if (!StringUtils.hasText(id)) return false;
                    try {
                        return MetaContext.runWithoutCommandPermit(
                                () -> dynamicDataService.getByIdForProcessing(model, id)) != null;
                    } catch (MetaRecordNotFoundException | org.springframework.security.access.AccessDeniedException
                            | com.auraboot.framework.exception.PermissionDeniedException denied) {
                        return false;
                    }
                }
            };
            try {
                return handler.authorizeTarget(new com.auraboot.framework.plugin.extension.CommandHandlerExtension.TargetAuthorizationContext(
                    ctx.getCommandCode(), modelCode, recordId, targetRecordAction(ctx), ctx.getTenantId(),
                    MetaContext.getCurrentUserPid(), java.util.Collections.unmodifiableMap(new java.util.LinkedHashMap<>(record)), reads));
            } catch (SecurityException denied) {
                return false;
            }
        }

        PermissionResult result = applicationContext.getBean(PermissionFacade.class)
                .canOperate(memberId, modelCode, "read", record);
        if (!result.granted()) {
            log.debug("target-scope deny reason: command={} reason={}", ctx.getCommandCode(), result.reason());
        }
        if (!result.granted()) return false;
        String action = targetRecordAction(ctx);
        if (action == null || "read".equals(action)) return true;
        if (!MetaContext.exists()) return false;
        // The command capability is already authorized. Apply the declared action's row
        // restriction, not generic model-operation RBAC or the unrelated read scope.
        return com.auraboot.framework.plugin.pf4j.CommandRecordActionScopePolicy.permits(
                applicationContext, ctx.getTenantId(), memberId, MetaContext.getCurrentUserPid(),
                modelCode, recordId, action, record);
    }

    private Long resolveRecordVersion(Map<String, Object> record) {
        Object version = record.get("row_version");
        if (version instanceof Number number) {
            return number.longValue();
        }
        if (version instanceof String text && StringUtils.hasText(text)) {
            try {
                return Long.parseLong(text);
            } catch (NumberFormatException ignored) {
                // Unversioned/malformed rows keep D5 unresolved; normal validation owns bad fields.
            }
        }
        return null;
    }

    private Long resolveMemberId(CommandPipelineContext ctx) {
        Long memberId = MetaContext.getCurrentMemberId();
        if (memberId != null) {
            return memberId;
        }
        Long tenantId = ctx.getTenantId();
        Long userId = ctx.getUserId();
        if (userId == null) {
            // A true system/scheduled invocation has no user subject to evaluate.
            return null;
        }
        if (tenantId == null) {
            throw new BusinessException(ResponseCode.FORBIDDEN,
                    "Access denied: tenant membership context is missing");
        }
        TenantMember member = applicationContext.getBean(TenantMemberService.class)
                .findByTenantIdAndUserId(tenantId, userId);
        if (member == null || member.getId() == null) {
            throw new BusinessException(ResponseCode.FORBIDDEN,
                    "Access denied: active tenant membership is required");
        }
        return member.getId();
    }
}
