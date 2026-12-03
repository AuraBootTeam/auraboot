package com.auraboot.framework.meta.service.impl.pipeline.phases;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.dto.CommandExecuteRequest;
import com.auraboot.framework.meta.entity.CommandDefinition;
import com.auraboot.framework.meta.service.DataPermissionEngine;
import com.auraboot.framework.permission.service.RecordShareService;
import com.auraboot.framework.meta.service.impl.pipeline.CommandPermitPlan;
import com.auraboot.framework.meta.service.impl.pipeline.CommandPermitPlan.ScopeGrade;
import com.auraboot.framework.meta.service.impl.pipeline.CommandPhase;
import com.auraboot.framework.meta.service.impl.pipeline.CommandPipelineContext;
import io.micrometer.core.instrument.MeterRegistry;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.core.annotation.Order;
import org.springframework.stereotype.Component;
import org.springframework.util.StringUtils;

/**
 * Fold the authorization phases' findings into one {@link CommandPermitPlan} (authz architecture
 * §11.15, buildable step 3 — the assembly point).
 *
 * <p>This runs once, after the last authorization phase ({@code SodCheckPhase} at order 500) and
 * before any data mutation ({@code HandlerPhase} at 1200). By now every authorization phase — the
 * one granter (RBAC at 200) and the gates (BOLA 250, entitlement 400, SoD 500) — has recorded its
 * {@link CommandPermitPlan.PhaseDecision} on the context. This phase combines them by
 * <strong>deny-overrides</strong> ({@link CommandPermitPlan#fromPhaseDecisions}) into the boundary's
 * single decision, and pins the aggregate root (D4) the request named so derived writes can inherit
 * it. The two invariant phases (state 600, pre-invariant 800) are axis B and deliberately do not feed
 * this plan (§11.15.1).</p>
 *
 * <p>The plan carries the row-scope grade (D3), resolved here from the existing row-scope engine's
 * own verdict so it can never drift from what that engine filters. The optimistic version (D5) is
 * captured by the target boundary read and copied into the plan here.</p>
 *
 * <p>The stage-1 decision telemetry remains active while enforcement advances. The plan is
 * assembled and stashed on the context; the pipeline publishes only a permitting plan with a
 * resolved scope to the data layer. Because any
 * denying gate has already thrown before this phase, a command that reaches here was allowed by the
 * legacy path; so the assembled decision <em>vs</em> that legacy allow is exactly the migration
 * divergence §11.10 stage 1 asks to record. We meter it by decision: an {@code ABSTAIN} here is a
 * command the legacy path allows but the plan does not authorize (an undeclared-permission command) —
 * the surface that must gain a declaration before enforcement can flip on.</p>
 */
@Slf4j
@Component
@Order(550)
public class PermitPlanAssemblyPhase implements CommandPhase {

    /**
     * The existing row-scope engine. We call it once here for the command's root model, at the
     * boundary, so execution sites for that model do not re-decide it (the whole point of §11.15).
     * Other models touched by the handler evaluate their own data permission. Optional so a minimal
     * context without the engine still assembles a plan; an unresolved scope is never published as
     * authoritative.
     */
    @Autowired(required = false)
    private DataPermissionEngine dataPermissionEngine;

    /** Optional only for minimal unit contexts; production uses it for exact shared-target writes. */
    @Autowired(required = false)
    private RecordShareService recordShareService;

    /** Optional so a minimal context still assembles; when present, records the shadow divergence. */
    @Autowired(required = false)
    private MeterRegistry meterRegistry;

    /** Meter of assembled plan decisions — the §11.10 stage-1 divergence surface (see class doc). */
    static final String SHADOW_DECISION_METRIC = "command.permit_plan.shadow.decision";

    @Override
    public String name() {
        return "permit_plan_assembly";
    }

    @Override
    public void execute(CommandPipelineContext ctx) {
        CommandExecuteRequest request = ctx.getRequest();
        Object rawParams = ctx.getExecConfig() == null ? null : ctx.getExecConfig().get("handlerParams");
        if (rawParams instanceof java.util.Map<?, ?> params
                && "business".equals(params.get("targetRecordAuthorization"))
                && !com.auraboot.framework.meta.security.NativeBusinessCommandContract.declaresCreation(ctx)
                && !hasAuthorizedTarget(ctx)) {
            ctx.recordPhaseDecision(CommandPermitPlan.PhaseDecision.deny("business_target_decision_missing", name()));
            throw new org.springframework.security.access.AccessDeniedException("A completed business target decision is required");
        }

        if (com.auraboot.framework.meta.security.NativeBusinessCommandContract.declaresCreation(ctx)
                && (ctx.getNativeCreationContract() == null || ctx.getRequest().getTargetRecordId() != null))
            throw new org.springframework.security.access.AccessDeniedException("Native creation contract is missing");

        // The aggregate root is the master document the request named — the same id HandlerPhase pins
        // the handler stage to. Derived writes inherit authorization from it (D4). Null when the
        // command names no target (e.g. a create).
        String aggregateId = request != null && StringUtils.hasText(request.getTargetRecordId())
                ? request.getTargetRecordId()
                : null;

        CommandPermitPlan plan = CommandPermitPlan.fromPhaseDecisions(
                ctx.getPhaseDecisions(),
                aggregateId,
                resolveScope(ctx),
                ctx.getTargetRecordVersion());
        ctx.setPermitPlan(plan);
        observe(ctx, plan);
    }

    /**
     * Record the shadow divergence (§11.10 stage 1): meter the assembled decision, and surface an
     * {@code ABSTAIN} — a command the legacy path let through here but the plan does not authorize —
     * so the undeclared-permission surface is visible before enforcement flips on. Observation only;
     * it changes nothing.
     */
    private void observe(CommandPipelineContext ctx, CommandPermitPlan plan) {
        if (meterRegistry != null) {
            meterRegistry.counter(SHADOW_DECISION_METRIC, "decision", plan.decision().name()).increment();
        }
        if (plan.decision() == CommandPermitPlan.Decision.ABSTAIN) {
            log.info("Permit-plan shadow: command {} reached the boundary (legacy allow) but declares no "
                    + "authorization (plan=ABSTAIN); it would need a permission declaration before enforcement",
                    ctx.getCommandCode());
        } else if (log.isDebugEnabled()) {
            log.debug("Permit plan assembled for {}: decision={} deniedByPhase={} aggregateId={} scope={}",
                    ctx.getCommandCode(), plan.decision(), plan.deniedByPhase(),
                    plan.aggregateId(), plan.scope());
        }
    }

    /**
     * Resolve the row-scope grade (D3) for the command's root model, from the existing row-scope
     * engine's own verdict — so the plan's grade can never drift from what the engine actually
     * filters for that resource. {@code buildRowFilter} returns a blank fragment exactly when the
     * caller has ALL access (or no row policy at all — the unrestricted default), and a non-blank
     * fragment when it is restricted (SELF, and — folded to SELF for phase-1, per §11.13 —
     * DEPARTMENT / CUSTOM). Multiple roles are already combined most-permissive-wins inside the
     * engine, so a caller with any ALL grant comes back blank → {@link ScopeGrade#ALL}.
     *
     * <p>Returns {@code null} (unresolved) when the inputs to decide a grade are absent, or when the
     * engine is unavailable or errors. The pipeline never publishes an unresolved plan, so the
     * existing data-layer path remains the fail-secure fallback rather than manufacturing
     * authority.</p>
     */
    private ScopeGrade resolveScope(CommandPipelineContext ctx) {
        // A fresh delivery may lend only the target actually checked now, never a model-wide stored grade.
        if (ctx.isDeferredHandlerAuthorization()) {
            return ctx.getRequest() != null && StringUtils.hasText(ctx.getRequest().getTargetRecordId())
                    && Boolean.TRUE.equals(ctx.getTargetRecordReadable()) ? ScopeGrade.TARGET : null;
        }
        // A new root is checked inside its insert transaction; never publish model-wide authority.
        if (com.auraboot.framework.meta.security.NativeBusinessCommandContract.declaresCreation(ctx)) return null;
        // A trusted handler checked this exact target at the boundary. Keep that decision
        // resource-scoped even when the actor's generic row policy would resolve to ALL.
        if (hasAuthorizedTarget(ctx)) {
            return ScopeGrade.TARGET;
        }
        String externalPermission = MetaContext.getExternalCommandPermission();
        if (externalPermission != null && ctx.getAuthorizationVerdict() != null
                && ctx.getAuthorizationVerdict().isAuthorized()
                && externalPermission.equals(ctx.getAuthorizationVerdict().permissionCode())) {
            return ScopeGrade.ALL;
        }
        if (hasSharedTargetWrite(ctx)) {
            return ScopeGrade.TARGET;
        }
        if (dataPermissionEngine == null) {
            return null;
        }
        CommandDefinition command = ctx.getCommand();
        String modelCode = command == null ? null : command.getModelCode();
        Long tenantId = ctx.getTenantId();
        Long userId = ctx.getUserId();
        if (modelCode == null || tenantId == null || userId == null) {
            return null;
        }
        try {
            String rowFilter = dataPermissionEngine.buildRowFilter(tenantId, modelCode, userId);
            if (StringUtils.hasText(rowFilter) && requiresExactTargetPermit(ctx)) {
                return ScopeGrade.TARGET;
            }
            // A scalar SELF grade cannot represent TEAM, department or custom predicates.
            // Synchronous, explicitly read-only handlers keep the ordinary record/query policy
            // instead of substituting creator ownership. Write and async permit metadata stays
            // on its established path, including writer authorization and optimistic versions.
            if (StringUtils.hasText(rowFilter) && requiresReadonlyPolicyFallback(ctx)) {
                return null;
            }
            return StringUtils.hasText(rowFilter) ? ScopeGrade.SELF : ScopeGrade.ALL;
        } catch (RuntimeException e) {
            // An unresolved scope is never published. The legacy data-layer path therefore remains
            // in force and fails closed according to its existing contract.
            log.warn("Permit-plan scope resolution failed for {} (model {}); leaving scope unresolved",
                    ctx.getCommandCode(), modelCode, e);
            return null;
        }
    }

    private boolean requiresReadonlyPolicyFallback(CommandPipelineContext ctx) {
        return hasVerifiedSynchronousPluginTarget(ctx, "read");
    }

    private boolean requiresExactTargetPermit(CommandPipelineContext ctx) {
        // The target phase has already evaluated the caller's model read and action restrictions.
        // Preserve only that named row when the command opts into exact target writes.
        return hasVerifiedSynchronousPluginTarget(ctx, "update")
                && ctx.getTargetRecordVersion() != null
                && ctx.getExecConfig().get("handlerParams") instanceof java.util.Map<?, ?> params
                && Boolean.TRUE.equals(params.get("targetScopedPermit"));
    }

    private boolean hasVerifiedSynchronousPluginTarget(CommandPipelineContext ctx, String action) {
        if (!ctx.isHasPluginHandler() || ctx.isPluginRequiresDslPersistence()
                || ctx.getRequest() == null || !StringUtils.hasText(ctx.getRequest().getTargetRecordId())
                || !Boolean.TRUE.equals(ctx.getTargetRecordReadable())
                || ctx.getAuthorizationVerdict() == null || !ctx.getAuthorizationVerdict().isAuthorized()) {
            return false;
        }
        Object params = ctx.getExecConfig() == null ? null : ctx.getExecConfig().get("handlerParams");
        if (!(params instanceof java.util.Map<?, ?> values) || !action.equals(values.get("targetRecordAction"))) {
            return false;
        }
        Object async = values.get("async");
        return !Boolean.TRUE.equals(async) && !"true".equalsIgnoreCase(String.valueOf(async));
    }

    private boolean hasAuthorizedTarget(CommandPipelineContext ctx) {
        if (ctx == null || ctx.getCommand() == null || ctx.getRequest() == null
                || !StringUtils.hasText(ctx.getCommand().getModelCode())
                || !StringUtils.hasText(ctx.getRequest().getTargetRecordId())
                || !Boolean.TRUE.equals(ctx.getTargetRecordReadable())
                || ctx.getAuthorizationVerdict() == null
                || !ctx.getAuthorizationVerdict().isAuthorized()) return false;
        Object params = ctx.getExecConfig() == null ? null : ctx.getExecConfig().get("handlerParams");
        if (!(params instanceof java.util.Map<?, ?> values)) return false;
        Object action = values.get("targetRecordAction");
        boolean businessPolicy = "business".equals(values.get("targetRecordAuthorization"));
        if (!"update".equals(action) && !"delete".equals(action) && !(businessPolicy && "read".equals(action))) return false;
        if ("handler".equals(values.get("targetRecordAuthorization"))) return true;
        if ("business".equals(values.get("targetRecordAuthorization"))) {
            var business = ctx.getBusinessTargetAuthorization();
            return business != null && java.util.Objects.equals(business.commandCode(), ctx.getCommandCode())
                    && java.util.Objects.equals(business.modelCode(), ctx.getCommand().getModelCode())
                    && java.util.Objects.equals(business.targetRecordId(), ctx.getRequest().getTargetRecordId())
                    && java.util.Objects.equals(business.action(), action)
                    && java.util.Objects.equals(business.tenantId(), ctx.getTenantId())
                    && java.util.Objects.equals(business.userId(), ctx.getUserId())
                    && business.memberId() != null && business.memberId() > 0
                    && ctx.getTargetRecordVersion() != null && ctx.getTargetRecordVersion() >= 0;
        }

        // A declaration alone is not a completed callback. Bind its host-only witness to
        // the exact current root/action; generic READ SQL must not replace this decision.
        var invocation = ctx.getHandlerInvocationAuthorization();
        return ("handler".equals(values.get("invocationAuthorization")) || "handler-with-result-reads".equals(values.get("invocationAuthorization"))) && invocation != null
                && java.util.Objects.equals(invocation.commandCode(), ctx.getCommandCode())
                && java.util.Objects.equals(invocation.modelCode(), ctx.getCommand().getModelCode())
                && java.util.Objects.equals(invocation.targetRecordId(), ctx.getRequest().getTargetRecordId())
                && java.util.Objects.equals(invocation.action(), action);
    }

    /**
     * A collaboration grant is record-specific, so it must never be flattened into ALL. Carry a
     * TARGET grade only when the current member has an explicit update share for the public PID.
     */
    private boolean hasSharedTargetWrite(CommandPipelineContext ctx) {
        if (ctx == null || ctx.getCommand() == null
                || ctx.getRequest() == null || !StringUtils.hasText(ctx.getRequest().getTargetRecordId())) {
            return false;
        }
        String operation = ctx.getRequest().getOperationType();
        if (!StringUtils.hasText(operation) && ctx.getExecConfig() != null) {
            Object configured = ctx.getExecConfig().get("type");
            operation = configured != null ? String.valueOf(configured) : null;
        }
        if (!"update".equalsIgnoreCase(operation)) {
            return false;
        }
        // CommandAuthorizationPhase already verified the exact shared aggregate, including an
        // explicitly declared child-to-root reference. Preserve that verdict as a TARGET scope on
        // the command's actual target model instead of re-checking the child as if it were shared.
        if (ctx.getAuthorizationVerdict() != null
                && ctx.getAuthorizationVerdict().isAuthorized()
                && ctx.getAuthorizationVerdict().permissionCode() != null
                && ctx.getAuthorizationVerdict().permissionCode().startsWith("record-share:")) {
            return true;
        }
        if (recordShareService == null) return false;
        Long tenantId = ctx.getTenantId();
        Long memberId = MetaContext.exists() ? MetaContext.getCurrentMemberId() : null;
        String memberPid = MetaContext.exists() ? MetaContext.getCurrentUserPid() : null;
        if (tenantId == null || (!StringUtils.hasText(memberPid) && memberId == null)) {
            return false;
        }
        boolean shared = recordShareService.isSharedByPid(
                tenantId,
                ctx.getCommand().getModelCode(),
                ctx.getRequest().getTargetRecordId(),
                memberId,
                memberPid,
                "update");
        log.debug("Shared-target write check: command={} operation={} tenant={} memberId={} "
                        + "target={} shared={}",
                ctx.getCommandCode(), operation, tenantId, memberId,
                ctx.getRequest().getTargetRecordId(), shared);
        return shared;
    }
}
