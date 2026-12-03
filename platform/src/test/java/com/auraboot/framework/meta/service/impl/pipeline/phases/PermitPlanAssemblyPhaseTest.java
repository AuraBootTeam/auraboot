package com.auraboot.framework.meta.service.impl.pipeline.phases;

import com.auraboot.framework.meta.dto.CommandExecuteRequest;
import com.auraboot.framework.meta.entity.CommandDefinition;
import com.auraboot.framework.meta.service.DataPermissionEngine;
import com.auraboot.framework.permission.service.RecordShareService;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.service.impl.pipeline.CommandPermitPlan;
import com.auraboot.framework.meta.service.impl.pipeline.CommandAuthorizationVerdict;
import com.auraboot.framework.meta.service.impl.pipeline.CommandPermitPlan.PhaseDecision;
import com.auraboot.framework.meta.service.impl.pipeline.CommandPermitPlan.ScopeGrade;
import com.auraboot.framework.meta.service.impl.pipeline.CommandPipelineContext;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.mockito.Mockito;
import org.springframework.test.util.ReflectionTestUtils;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.when;

/**
 * The assembly point folds the authorization phases' recorded findings into the one
 * {@link CommandPermitPlan} the data layer will later execute (authz §11.15, buildable step 3), and
 * resolves the row-scope grade (D3) the plan runs under.
 *
 * <p>The combination algebra itself (deny-overrides) is proven in {@code CommandPermitPlanTest};
 * these tests prove the <em>phase</em> feeds it the right inputs, resolves scope faithfully from the
 * existing engine, and stashes the result — in particular that a boundary where nothing granted stays
 * {@code ABSTAIN}, never a silent permit.</p>
 */
class PermitPlanAssemblyPhaseTest {

    private final PermitPlanAssemblyPhase phase = new PermitPlanAssemblyPhase();

    @Test void nativeCreationNeverPublishesAModelWideExecutionScope() {
        var ctx = ctxWithModel(null, "orders"); ctx.setExecConfig(java.util.Map.of("type", "create", "handlerParams",
                java.util.Map.of("targetRecordAuthorization", "business", "targetRecordAction", "create")));
        ctx.setNativeCreationContract(new com.auraboot.framework.meta.security.NativeBusinessCommandContract(
                ctx.getCommand().getModelCode(), "create", java.util.List.of("orders.manage")));
        ctx.recordPhaseDecision(PhaseDecision.permit("authorization")); phase.execute(ctx);
        assertThat(ctx.getPermitPlan().isPermitted()).isTrue();
        assertThat(ctx.getPermitPlan().scope()).isNull(); assertThat(ctx.getPermitPlan().aggregateId()).isNull();
    }

    @Test
    @DisplayName("a granted boundary with only abstaining gates assembles to PERMIT")
    void assemblesPermitWhenGranterPermittedAndGatesAbstained() {
        CommandPipelineContext ctx = ctx("pur_01KPID");
        ctx.recordPhaseDecision(PhaseDecision.permit("authorization"));
        ctx.recordPhaseDecision(PhaseDecision.abstain("target_scope"));
        ctx.recordPhaseDecision(PhaseDecision.abstain("entitlement_check"));
        ctx.recordPhaseDecision(PhaseDecision.abstain("sod_check"));

        phase.execute(ctx);

        assertThat(ctx.getPermitPlan().decision()).isEqualTo(CommandPermitPlan.Decision.PERMIT);
    }

    @Test
    @DisplayName("any gate's DENY wins the whole plan, carrying its reason and phase")
    void assemblesDenyWhenAGateDenied() {
        CommandPipelineContext ctx = ctx("pur_01KPID");
        ctx.recordPhaseDecision(PhaseDecision.permit("authorization"));
        ctx.recordPhaseDecision(PhaseDecision.deny("plugin_entitlement_required", "entitlement_check"));

        phase.execute(ctx);

        CommandPermitPlan plan = ctx.getPermitPlan();
        assertThat(plan.decision()).isEqualTo(CommandPermitPlan.Decision.DENY);
        assertThat(plan.reasonCode()).isEqualTo("plugin_entitlement_required");
        assertThat(plan.deniedByPhase()).isEqualTo("entitlement_check");
    }

    /**
     * The ~200 undeclared-permission commands: RBAC abstains and the gates have nothing to object to,
     * so the boundary abstains. It must NOT become a permit — an abstaining boundary is "no decision",
     * which the data layer treats separately from a grant (this is the whole point of §11.15.1's
     * granter/gate split). A gate that permitted here would resurrect the 2026-07-22 write oracle.
     */
    @Test
    @DisplayName("a boundary where nothing granted stays ABSTAIN, never a silent permit")
    void assemblesAbstainWhenEveryPhaseAbstained() {
        CommandPipelineContext ctx = ctx("pur_01KPID");
        ctx.recordPhaseDecision(PhaseDecision.abstain("authorization"));
        ctx.recordPhaseDecision(PhaseDecision.abstain("target_scope"));
        ctx.recordPhaseDecision(PhaseDecision.abstain("entitlement_check"));
        ctx.recordPhaseDecision(PhaseDecision.abstain("sod_check"));

        phase.execute(ctx);

        assertThat(ctx.getPermitPlan().decision()).isEqualTo(CommandPermitPlan.Decision.ABSTAIN);
    }

    @Test
    @DisplayName("the plan pins the aggregate root the request named (D4)")
    void carriesTheAggregateRootTheRequestNamed() {
        CommandPipelineContext ctx = ctx("pur_01KPID");
        ctx.setTargetRecordVersion(17L);
        ctx.recordPhaseDecision(PhaseDecision.permit("authorization"));

        phase.execute(ctx);

        assertThat(ctx.getPermitPlan().aggregateId()).isEqualTo("pur_01KPID");
        assertThat(ctx.getPermitPlan().expectedVersion())
                .as("the plan must carry the server-captured target version")
                .isEqualTo(17L);
    }

    @Test
    @DisplayName("a command that names no target carries no aggregate (e.g. a create)")
    void carriesNoAggregateWhenTheRequestNamesNoTarget() {
        CommandPipelineContext ctx = ctx(null);
        ctx.recordPhaseDecision(PhaseDecision.permit("authorization"));

        phase.execute(ctx);

        assertThat(ctx.getPermitPlan().aggregateId()).isNull();
    }

    // ---------- row scope (D3) ----------

    @Test
    void readonlyHandlersRetainRestrictedPolicyInsteadOfInventingCreatorOwnership() {
        var engine = Mockito.mock(DataPermissionEngine.class);
        ReflectionTestUtils.setField(phase, "dataPermissionEngine", engine);
        for (String predicate : java.util.List.of("owner_team IN ('team-a')", "department_id IN (3)",
                "custom_owner = 'another-authorized-principal'")) {
            when(engine.buildRowFilter(99L, "work_item", 10L)).thenReturn(predicate);
            var ctx = verifiedReadonlyContext();
            phase.execute(ctx);
            assertThat(ctx.getPermitPlan().decision()).isEqualTo(CommandPermitPlan.Decision.PERMIT);
            assertThat(ctx.getPermitPlan().scope()).as(predicate).isNull();
            assertThat(ctx.getPermitPlan().aggregateId()).isEqualTo("item-1");
            assertThat(ctx.getPermitPlan().expectedVersion()).isEqualTo(7L);
        }
    }

    @Test
    void readonlyPolicyFallbackRequiresAnActuallyResolvedHandlerAndTarget() {
        var engine = Mockito.mock(DataPermissionEngine.class);
        when(engine.buildRowFilter(99L, "work_item", 10L)).thenReturn("owner_team IN ('team-a')");
        ReflectionTestUtils.setField(phase, "dataPermissionEngine", engine);
        for (String missing : java.util.List.of("handler", "persistence", "target", "readable", "capability")) {
            var ctx = verifiedReadonlyContext();
            switch (missing) {
                case "handler" -> ctx.setHasPluginHandler(false);
                case "persistence" -> ctx.setPluginRequiresDslPersistence(true);
                case "target" -> ctx.getRequest().setTargetRecordId(null);
                case "readable" -> ctx.setTargetRecordReadable(false);
                case "capability" -> ctx.setAuthorizationVerdict(null);
                default -> throw new AssertionError(missing);
            }
            phase.execute(ctx);
            assertThat(ctx.getPermitPlan().scope()).as(missing).isEqualTo(ScopeGrade.SELF);
        }
    }

    @Test
    void restrictedWritesKeepTheirExistingPermitAndVersionSemantics() {
        var engine = Mockito.mock(DataPermissionEngine.class);
        when(engine.buildRowFilter(99L, "work_item", 10L)).thenReturn("created_by = 10");
        ReflectionTestUtils.setField(phase, "dataPermissionEngine", engine);
        for (String action : java.util.List.of("update", "delete")) {
            var ctx = verifiedReadonlyContext();
            ctx.setExecConfig(java.util.Map.of("handlerParams", java.util.Map.of("targetRecordAction", action)));
            phase.execute(ctx);
            assertThat(ctx.getPermitPlan().scope()).as(action).isEqualTo(ScopeGrade.SELF);
            assertThat(ctx.getPermitPlan().expectedVersion()).isEqualTo(7L);
        }
        when(engine.buildRowFilter(99L, "work_item", 10L)).thenReturn("");
        var unrestricted = verifiedReadonlyContext();
        phase.execute(unrestricted);
        assertThat(unrestricted.getPermitPlan().scope()).isEqualTo(ScopeGrade.ALL);
    }

    private CommandPipelineContext verifiedReadonlyContext() {
        var ctx = ctxWithModel("item-1", "work_item");
        ctx.setAuthorizationVerdict(CommandAuthorizationVerdict.authorized("work.read"));
        ctx.setTargetRecordReadable(true);
        ctx.setTargetRecordVersion(7L);
        ctx.setHasPluginHandler(true);
        ctx.setPluginRequiresDslPersistence(false);
        ctx.setExecConfig(java.util.Map.of("handlerParams", java.util.Map.of("targetRecordAction", "read")));
        ctx.recordPhaseDecision(PhaseDecision.permit("authorization"));
        return ctx;
    }

    @Test
    void scopedPluginWriteKeepsTheAlreadyAuthorizedTargetInsteadOfCreatorOwnership() {
        var engine = Mockito.mock(DataPermissionEngine.class);
        when(engine.buildRowFilter(99L, "work_item", 10L)).thenReturn("owner_pid = 'actor-pid'");
        ReflectionTestUtils.setField(phase, "dataPermissionEngine", engine);
        var ctx = verifiedReadonlyContext();
        ctx.setExecConfig(java.util.Map.of("handlerParams", java.util.Map.of(
                "targetRecordAction", "update", "targetScopedPermit", true)));

        phase.execute(ctx);
        assertThat(ctx.getPermitPlan().scope()).isEqualTo(ScopeGrade.TARGET);
        assertThat(ctx.getPermitPlan().expectedVersion()).isEqualTo(7L);

        ctx.setTargetRecordReadable(false);
        phase.execute(ctx);
        assertThat(ctx.getPermitPlan().scope()).isEqualTo(ScopeGrade.SELF);
    }

    @Test
    void asyncHandlersKeepTheirExistingPermitEnvelope() {
        var engine = Mockito.mock(DataPermissionEngine.class);
        when(engine.buildRowFilter(99L, "work_item", 10L)).thenReturn("owner_team IN ('team-a')");
        ReflectionTestUtils.setField(phase, "dataPermissionEngine", engine);
        for (Object async : java.util.List.of(true, "true", "TRUE")) {
            var ctx = verifiedReadonlyContext();
            ctx.setExecConfig(java.util.Map.of("handlerParams", java.util.Map.of(
                    "targetRecordAction", "read", "async", async)));
            phase.execute(ctx);
            assertThat(ctx.getPermitPlan().scope()).as(async.toString()).isEqualTo(ScopeGrade.SELF);
            assertThat(ctx.getPermitPlan().expectedVersion()).isEqualTo(7L);
        }
    }

    @Test
    void verifiedHandlerWritePinsTheExactRootInsteadOfInheritingGenericAllScope() {
        var engine = Mockito.mock(DataPermissionEngine.class);
        ReflectionTestUtils.setField(phase, "dataPermissionEngine", engine);
        var ctx = ctxWithModel("quote-1", "s2p_bid");
        ctx.setAuthorizationVerdict(CommandAuthorizationVerdict.authorized("qo.srm.use"));
        ctx.setTargetRecordReadable(true);
        ctx.setTargetRecordVersion(7L);
        ctx.setExecConfig(java.util.Map.of("handlerParams", java.util.Map.of(
                "targetRecordAuthorization", "handler", "targetRecordAction", "update")));
        ctx.recordPhaseDecision(PhaseDecision.permit("authorization"));
        phase.execute(ctx);
        assertThat(ctx.getPermitPlan().scope()).isEqualTo(ScopeGrade.TARGET);
        assertThat(ctx.getPermitPlan().aggregateId()).isEqualTo("quote-1");
        assertThat(ctx.getPermitPlan().expectedVersion()).isEqualTo(7L);
        Mockito.verifyNoInteractions(engine);
    }

    @Test
    void handlerMetadataAloneAndReadCommandsCannotGrantTargetWriteScope() {
        var engine = Mockito.mock(DataPermissionEngine.class);
        when(engine.buildRowFilter(anyLong(), anyString(), anyLong())).thenReturn("owner = actor");
        ReflectionTestUtils.setField(phase, "dataPermissionEngine", engine);
        for (String action : java.util.List.of("update", "read", "missing")) {
            var ctx = ctxWithModel("quote-1", "s2p_bid");
            ctx.setAuthorizationVerdict(CommandAuthorizationVerdict.authorized("qo.srm.use"));
            ctx.setTargetRecordReadable(!"update".equals(action));
            ctx.setExecConfig(java.util.Map.of("handlerParams", "missing".equals(action)
                    ? java.util.Map.of("targetRecordAuthorization", "handler")
                    : java.util.Map.of("targetRecordAuthorization", "handler", "targetRecordAction", action)));
            ctx.recordPhaseDecision(PhaseDecision.permit("authorization"));
            phase.execute(ctx);
            assertThat(ctx.getPermitPlan().scope()).as(action).isEqualTo(ScopeGrade.SELF);
        }
    }

    /** A caller the engine applies no row filter to has ALL access — the grade is ALL. */
    @Test
    @DisplayName("an empty row filter from the engine resolves to ALL scope")
    void resolvesAllScopeWhenTheEngineAppliesNoRowFilter() {
        DataPermissionEngine engine = Mockito.mock(DataPermissionEngine.class);
        when(engine.buildRowFilter(anyLong(), anyString(), anyLong())).thenReturn("");
        ReflectionTestUtils.setField(phase, "dataPermissionEngine", engine);
        CommandPipelineContext ctx = ctxWithModel("pur_01KPID", "mkt_purchase");
        ctx.recordPhaseDecision(PhaseDecision.permit("authorization"));

        phase.execute(ctx);

        assertThat(ctx.getPermitPlan().scope()).isEqualTo(ScopeGrade.ALL);
    }

    /** A non-blank row filter means the caller is restricted — the grade is SELF (D3, fail-closed). */
    @Test
    @DisplayName("a restricting row filter from the engine resolves to SELF scope")
    void resolvesSelfScopeWhenTheEngineRestrictsRows() {
        DataPermissionEngine engine = Mockito.mock(DataPermissionEngine.class);
        when(engine.buildRowFilter(anyLong(), anyString(), anyLong()))
                .thenReturn("AND (created_by = 10)");
        ReflectionTestUtils.setField(phase, "dataPermissionEngine", engine);
        CommandPipelineContext ctx = ctxWithModel("pur_01KPID", "mkt_purchase");
        ctx.recordPhaseDecision(PhaseDecision.permit("authorization"));

        phase.execute(ctx);

        assertThat(ctx.getPermitPlan().scope()).isEqualTo(ScopeGrade.SELF);
    }

    @Test
    @DisplayName("an explicit update share resolves to TARGET instead of widening to ALL")
    void resolvesTargetScopeForSharedRecordUpdate() {
        DataPermissionEngine engine = Mockito.mock(DataPermissionEngine.class);
        RecordShareService shares = Mockito.mock(RecordShareService.class);
        when(engine.buildRowFilter(anyLong(), anyString(), anyLong()))
                .thenReturn("AND crm_acc_owner = 'other-user'");
        when(shares.isSharedByPid(99L, "crm_account_common", "account-1", 42L,
                "member-pid", "update")).thenReturn(true);
        ReflectionTestUtils.setField(phase, "dataPermissionEngine", engine);
        ReflectionTestUtils.setField(phase, "recordShareService", shares);
        CommandPipelineContext ctx = ctxWithModel("account-1", "crm_account_common");
        ctx.getRequest().setOperationType("update");
        ctx.recordPhaseDecision(PhaseDecision.permit("authorization"));

        MetaContext.setContext(99L, 100L, "member-pid", "member");
        MetaContext.setMemberId(42L);
        try {
            phase.execute(ctx);
        } finally {
            MetaContext.clear();
        }

        assertThat(ctx.getPermitPlan().scope()).isEqualTo(ScopeGrade.TARGET);
    }

    @Test
    @DisplayName("a verified child command share pins the child target without a second root lookup")
    void resolvesTargetScopeForVerifiedSharedChildCommand() {
        DataPermissionEngine engine = Mockito.mock(DataPermissionEngine.class);
        when(engine.buildRowFilter(anyLong(), anyString(), anyLong()))
                .thenReturn("AND created_by = 10");
        ReflectionTestUtils.setField(phase, "dataPermissionEngine", engine);
        CommandPipelineContext ctx = ctxWithModel("quote-line-1", "qo_quote_line_common");
        ctx.getRequest().setOperationType("update");
        ctx.setAuthorizationVerdict(CommandAuthorizationVerdict.authorized(
                "record-share:qo_quote_common:update"));
        ctx.recordPhaseDecision(PhaseDecision.permit("authorization"));

        phase.execute(ctx);

        assertThat(ctx.getPermitPlan().scope()).isEqualTo(ScopeGrade.TARGET);
        assertThat(ctx.getPermitPlan().aggregateId()).isEqualTo("quote-line-1");
    }

    @Test
    @DisplayName("no engine leaves scope unresolved (minimal context)")
    void leavesScopeUnresolvedWhenNoEngineAvailable() {
        CommandPipelineContext ctx = ctxWithModel("pur_01KPID", "mkt_purchase");
        ctx.recordPhaseDecision(PhaseDecision.permit("authorization"));

        phase.execute(ctx);

        assertThat(ctx.getPermitPlan().scope()).isNull();
    }

    @Test
    @DisplayName("an exact external machine grant resolves to ALL without a human row-scope subject")
    void resolvesAllScopeForExactExternalMachineGrant() {
        CommandPipelineContext ctx = ctxWithModelAndUser("asset-1", "tasset_asset", null);
        ctx.setAuthorizationVerdict(CommandAuthorizationVerdict.authorized("tasset.asset.manage"));
        ctx.recordPhaseDecision(PhaseDecision.permit("authorization"));

        MetaContext.runWithExternalCommandPermission("tasset.asset.manage", () -> phase.execute(ctx));

        assertThat(ctx.getPermitPlan().scope()).isEqualTo(ScopeGrade.ALL);
    }

    @Test
    @DisplayName("a mismatched external permission never manufactures machine ALL scope")
    void leavesScopeUnresolvedForMismatchedExternalMachineGrant() {
        CommandPipelineContext ctx = ctxWithModelAndUser("asset-1", "tasset_asset", null);
        ctx.setAuthorizationVerdict(CommandAuthorizationVerdict.authorized("tasset.asset.read"));
        ctx.recordPhaseDecision(PhaseDecision.permit("authorization"));

        MetaContext.runWithExternalCommandPermission("tasset.asset.manage", () -> phase.execute(ctx));

        assertThat(ctx.getPermitPlan().scope()).isNull();
    }

    @Test
    @DisplayName("a command with no model leaves scope unresolved")
    void leavesScopeUnresolvedWhenTheCommandHasNoModel() {
        DataPermissionEngine engine = Mockito.mock(DataPermissionEngine.class);
        ReflectionTestUtils.setField(phase, "dataPermissionEngine", engine);
        CommandPipelineContext ctx = ctx("pur_01KPID"); // no command/model set
        ctx.recordPhaseDecision(PhaseDecision.permit("authorization"));

        phase.execute(ctx);

        assertThat(ctx.getPermitPlan().scope()).isNull();
    }

    /**
     * An unresolved grade is never published as an authoritative plan. The phase may therefore
     * leave it unresolved without widening access; the legacy data-layer path remains in force.
     */
    @Test
    @DisplayName("a scope-resolution failure leaves scope unresolved and does not break the command")
    void leavesScopeUnresolvedWhenResolutionErrors() {
        DataPermissionEngine engine = Mockito.mock(DataPermissionEngine.class);
        when(engine.buildRowFilter(anyLong(), anyString(), anyLong()))
                .thenThrow(new RuntimeException("engine down"));
        ReflectionTestUtils.setField(phase, "dataPermissionEngine", engine);
        CommandPipelineContext ctx = ctxWithModel("pur_01KPID", "mkt_purchase");
        ctx.recordPhaseDecision(PhaseDecision.permit("authorization"));

        assertThatCode(() -> phase.execute(ctx)).doesNotThrowAnyException();
        assertThat(ctx.getPermitPlan()).isNotNull();
        assertThat(ctx.getPermitPlan().scope()).isNull();
    }

    /** A command with no captured target version remains unversioned. */
    @Test
    @DisplayName("version remains unresolved when the target boundary captured none")
    void leavesVersionUnresolved() {
        CommandPipelineContext ctx = ctx("pur_01KPID");
        ctx.recordPhaseDecision(PhaseDecision.permit("authorization"));

        phase.execute(ctx);

        assertThat(ctx.getPermitPlan().expectedVersion()).isNull();
    }

    // ---------- §11.10 stage-1 shadow observe ----------

    /**
     * An undeclared command (ABSTAIN) is the migration surface — it must be metered so the surface is
     * visible before enforcement flips on. Legacy allowed it (it reached the boundary); the plan does
     * not authorize it.
     */
    @Test
    @DisplayName("an undeclared (ABSTAIN) command is metered under its decision")
    void metersTheAbstainDivergenceSurface() {
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        ReflectionTestUtils.setField(phase, "meterRegistry", registry);
        CommandPipelineContext ctx = ctx("pur_01KPID");
        ctx.recordPhaseDecision(PhaseDecision.abstain("authorization"));

        phase.execute(ctx);

        assertThat(registry.counter(PermitPlanAssemblyPhase.SHADOW_DECISION_METRIC, "decision", "ABSTAIN")
                .count()).isEqualTo(1.0);
    }

    @Test
    @DisplayName("a granted command is metered as PERMIT")
    void metersPermitDecision() {
        SimpleMeterRegistry registry = new SimpleMeterRegistry();
        ReflectionTestUtils.setField(phase, "meterRegistry", registry);
        CommandPipelineContext ctx = ctx("pur_01KPID");
        ctx.recordPhaseDecision(PhaseDecision.permit("authorization"));

        phase.execute(ctx);

        assertThat(registry.counter(PermitPlanAssemblyPhase.SHADOW_DECISION_METRIC, "decision", "PERMIT")
                .count()).isEqualTo(1.0);
    }

    @Test
    @DisplayName("assembly works without a meter registry (minimal context)")
    void assemblesWithoutAMeterRegistry() {
        CommandPipelineContext ctx = ctx("pur_01KPID");
        ctx.recordPhaseDecision(PhaseDecision.abstain("authorization"));

        assertThatCode(() -> phase.execute(ctx)).doesNotThrowAnyException();
        assertThat(ctx.getPermitPlan()).isNotNull();
    }

    @Test
    @DisplayName("the assembled plan is stashed on the context for the data layer to read")
    void stashesThePlanOnTheContext() {
        CommandPipelineContext ctx = ctx("pur_01KPID");
        ctx.recordPhaseDecision(PhaseDecision.permit("authorization"));

        phase.execute(ctx);

        assertThat(ctx.getPermitPlan()).isNotNull();
    }

    private CommandPipelineContext ctx(String targetRecordId) {
        return ctxWithModel(targetRecordId, null);
    }

    private CommandPipelineContext ctxWithModel(String targetRecordId, String modelCode) {
        return ctxWithModelAndUser(targetRecordId, modelCode, 10L);
    }

    private CommandPipelineContext ctxWithModelAndUser(String targetRecordId, String modelCode, Long userId) {
        CommandExecuteRequest request = new CommandExecuteRequest();
        if (targetRecordId != null) {
            request.setTargetRecordId(targetRecordId);
        }
        CommandPipelineContext ctx = CommandPipelineContext.builder()
                .commandCode("mkt:approve_purchase")
                .request(request)
                .tenantId(99L)
                .userId(userId)
                .startTime(System.currentTimeMillis())
                .build();
        if (modelCode != null) {
            CommandDefinition command = new CommandDefinition();
            command.setModelCode(modelCode);
            ctx.setCommand(command);
        }
        return ctx;
    }
    @Test void businessDecisionPinsTheTargetForReadAndWriteWithoutConsultingGenericScope() {
        var engine = Mockito.mock(DataPermissionEngine.class); ReflectionTestUtils.setField(phase, "dataPermissionEngine", engine);
        for (String action : java.util.List.of("read", "update")) {
            var ctx = ctxWithModel("receipt-1", "inv_inbound");
            ctx.setAuthorizationVerdict(CommandAuthorizationVerdict.authorized("inventory.receipt.confirm"));
            ctx.setTargetRecordReadable(true); ctx.setTargetRecordVersion(0L);
            ctx.setExecConfig(java.util.Map.of("handlerParams", java.util.Map.of("targetRecordAuthorization", "business", "targetRecordAction", action)));
            ctx.setBusinessTargetAuthorization(new CommandPipelineContext.BusinessTargetAuthorization(
                    ctx.getCommandCode(), "inv_inbound", "receipt-1", action, ctx.getTenantId(), ctx.getUserId(), 17L));
            ctx.recordPhaseDecision(PhaseDecision.permit("authorization")); phase.execute(ctx);
            assertThat(ctx.getPermitPlan().scope()).isEqualTo(ScopeGrade.TARGET);
        }
        Mockito.verifyNoInteractions(engine);
    }

    @Test void businessMetadataAndForgedOtherTargetCannotFallBackToGenericAll() {
        var ctx = ctxWithModel("receipt-1", "inv_inbound"); ctx.setTargetRecordReadable(true); ctx.setTargetRecordVersion(0L);
        ctx.setAuthorizationVerdict(CommandAuthorizationVerdict.authorized("inventory.receipt.confirm"));
        ctx.setExecConfig(java.util.Map.of("handlerParams", java.util.Map.of("targetRecordAuthorization", "business", "targetRecordAction", "update")));
        ctx.recordPhaseDecision(PhaseDecision.permit("authorization"));
        assertThatThrownBy(() -> phase.execute(ctx)).isInstanceOf(org.springframework.security.access.AccessDeniedException.class);
        ctx.setBusinessTargetAuthorization(new CommandPipelineContext.BusinessTargetAuthorization(
                ctx.getCommandCode(), "inv_inbound", "other-receipt", "update", ctx.getTenantId(), ctx.getUserId(), 17L));
        assertThatThrownBy(() -> phase.execute(ctx)).isInstanceOf(org.springframework.security.access.AccessDeniedException.class);
    }

    @Test void deferredPlanPinsOnlyTheFreshlyCheckedTargetAndNeverRestoresModelAll() {
        var engine = Mockito.mock(DataPermissionEngine.class);
        ReflectionTestUtils.setField(phase,"dataPermissionEngine",engine);
        var ctx = ctxWithModel("task-1","bom_conversion_task_pcba");
        ctx.setDeferredHandlerAuthorization(true); ctx.setTargetRecordReadable(true);
        ctx.recordPhaseDecision(PhaseDecision.permit("authorization"));
        phase.execute(ctx); assertThat(ctx.getPermitPlan().scope()).isEqualTo(ScopeGrade.TARGET);
        ctx.setTargetRecordReadable(null); phase.execute(ctx); assertThat(ctx.getPermitPlan().scope()).isNull();
        ctx.getRequest().setTargetRecordId(null); phase.execute(ctx); assertThat(ctx.getPermitPlan().scope()).isNull();
        Mockito.verifyNoInteractions(engine);
    }

}
