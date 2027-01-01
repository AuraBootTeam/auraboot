package com.auraboot.framework.meta.service.impl.pipeline;

import com.auraboot.framework.meta.dto.CommandExecuteRequest;
import com.auraboot.framework.meta.dto.CommandExecuteResult;
import com.auraboot.framework.meta.entity.BindingRule;
import com.auraboot.framework.meta.entity.CommandDefinition;
import lombok.Builder;
import lombok.Data;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.Collections;
import java.util.LinkedHashSet;

/**
 * Shared mutable state that flows through every phase.
 * Created once per command execution, passed to each {@link CommandPhase}.
 *
 * @author AuraBoot Team
 * @since 8.0.0
 */
@Data
@Builder
public class CommandPipelineContext {

    // ==================== Immutable inputs ====================

    private final String commandCode;
    private final CommandExecuteRequest request;
    private final Long tenantId;
    private final Long userId;
    private final long startTime;

    /** Host-only delivery evaluation; task JSON cannot select authorization policy. */
    private boolean deferredHandlerAuthorization;

    /** Set only after the cluster submission port accepted a task. Never inferred from plugin output. */
    private String clusterSubmittedTaskCode;

    // ==================== Populated during pipeline ====================

    /** Loaded command definition (set by LoadPhase) */
    private CommandDefinition command;

    /** Request payload — may be mutated by normalize/autoSet/computed phases */
    @Builder.Default
    private Map<String, Object> payload = new HashMap<>();

    @lombok.Getter(lombok.AccessLevel.NONE)
    @lombok.Setter(lombok.AccessLevel.NONE)
    private SubmittedInputOrigin submittedInputOrigin;

    private record SubmittedInputOrigin(Set<String> keys) {
        private SubmittedInputOrigin {
            keys = Collections.unmodifiableSet(new LinkedHashSet<>(keys));
        }
    }

    /** Capture top-level source keys once, before normalization or owner derivation. */
    public void captureSubmittedInput(Map<String, Object> input) {
        if (submittedInputOrigin != null) throw new IllegalStateException("Command input origin is already captured");
        submittedInputOrigin = new SubmittedInputOrigin(input == null ? Set.of() : input.keySet());
    }

    /** Null means unknown origin; consumers must then treat every input as user supplied. */
    public Set<String> submittedInputKeys() {
        return submittedInputOrigin == null ? null : submittedInputOrigin.keys();
    }

    /** Immutable canonical request intent claimed by the idempotency phase. */
    private Map<String, Object> idempotencyIntent;

    /** Only populated after a successful new claim, never on a cached reply. */
    private String claimedRequestId;

    /** Parsed executionConfig JSON */
    @Builder.Default
    private Map<String, Object> execConfig = new HashMap<>();

    /** Binding rules grouped by type (set by LoadPhase) */
    @Builder.Default
    private Map<String, List<BindingRule>> rulesByType = new HashMap<>();

    /** Results from the FIELD_MAP phase (recordPid, etc.) */
    @Builder.Default
    private Map<String, Object> fieldMapResults = new HashMap<>();

    /** Results from the HANDLER phase */
    @Builder.Default
    private Map<String, Object> handlerResults = new HashMap<>();

    /**
     * What the boundary decided about the caller (set by CommandAuthorizationPhase).
     * Never null once that phase has run.
     */
    private CommandAuthorizationVerdict authorizationVerdict;

    /**
     * Each phase's authorization finding, accumulated as the pipeline runs, for the
     * {@link CommandPermitPlan} (deny-overrides combination, authorization architecture §11.15).
     * A phase records here in addition to its own immediate denial behaviour; the assembly phase
     * folds the complete authorization axis once.
     */
    @Builder.Default
    private List<CommandPermitPlan.PhaseDecision> phaseDecisions = new ArrayList<>();

    /** Record a phase's authorization finding for the permit plan. Null is ignored. */
    public void recordPhaseDecision(CommandPermitPlan.PhaseDecision decision) {
        if (decision != null) {
            phaseDecisions.add(decision);
        }
    }

    /**
     * The whole boundary's authorization decision, folded from {@link #phaseDecisions} once the
     * authorization phases have run (assembled by {@code PermitPlanAssemblyPhase}, order 550 — after
     * the last authorization gate, before the data layer).
     *
     * <p>A permitting plan with a resolved scope is enforced for the command's root model by the
     * remaining guarded phases and data layer. Other models evaluate their own data permission.
     * Null until the assembly phase runs (or if it was skipped).</p>
     */
    private CommandPermitPlan permitPlan;

    /**
     * Whether the caller may read the record they named in the request — evaluated at the boundary
     * by CommandTargetScopePhase. Null when the command has no user-named target to check.
     *
     * <p>This verdict is enforced before idempotency lookup. The data layer may still apply its own
     * scoped guards, but a cached result is never returned to a caller who can no longer read the
     * named target.</p>
     */
    private Boolean targetRecordReadable;

    /** Host-only completed business-target decision; never parsed from command payload/settings. */
    private BusinessTargetAuthorization businessTargetAuthorization;

    /** Complete grant alternatives captured by the host target authorization snapshot. */
    private com.auraboot.framework.permission.engine.model.BusinessGrantDecision businessGrantDecision;

    /** Validated server-owned native creation contract; not an insert permit. */
    private com.auraboot.framework.meta.security.NativeBusinessCommandContract nativeCreationContract;

    /** Immutable public projection captured by the host authorization snapshot, not a request flag. */
    private com.auraboot.framework.meta.service.impl.BusinessResultProjectionPlan businessResultProjection;

    /** Host-captured current public field view for explicitly declared artifact sources. */
    private com.auraboot.framework.meta.service.impl.CommandPublicOutputProjectionPlan publicOutputProjection;

    /** Host-captured relationship/state hashes fenced before artifact idempotency lookup. */
    @lombok.Builder.Default
    private Map<String, String> artifactRootBinding = Map.of();

    /** Compiled private input selectors captured before idempotency; never secret values. */
    @lombok.Builder.Default
    private Set<com.auraboot.framework.plugin.extension.BusinessResourceAuthorization.TenantSecretReference> businessTenantSecrets = Set.of();

    public record BusinessTargetAuthorization(String commandCode, String modelCode, String targetRecordId,
                                               String action, Long tenantId, Long userId, Long memberId) {}


    /** Host-only evidence from a completed domain invocation callback; never a request flag. */
    private HandlerInvocationAuthorization handlerInvocationAuthorization;

    public record HandlerInvocationAuthorization(String commandCode, String modelCode,
                                                  String targetRecordId, String action) {}


    /**
     * Server-loaded optimistic version of the user-named command target. Captured by the boundary
     * read that already resolves the target, then copied into the permit plan (D5).
     */
    private Long targetRecordVersion;

    /** Target state resolved by STATE_CHECK phase */
    private String targetState;

    /** Before-snapshot for change tracking */
    private Map<String, Object> beforeSnapshot;

    /** Whether a plugin handler exists for this command */
    private boolean hasPluginHandler;

    /** Whether plugin handler still needs DSL persistence */
    private boolean pluginRequiresDslPersistence;

    /** The handler owns writes; its result is response metadata, never a second DSL write. */
    private boolean handlerOwnedMutation;

    // ==================== Concurrency ====================

    /** Resolved concurrency key (null = no lock) */
    private String concurrencyKey;

    /** Lock timeout in ms */
    @Builder.Default
    private long lockTimeoutMs = 5000L;

    // ==================== Short-circuit ====================

    /** If set, pipeline stops and returns this result (e.g., idempotent replay) */
    private CommandExecuteResult shortCircuitResult;

    public boolean isShortCircuited() {
        return shortCircuitResult != null;
    }

    /** Build the same outcome for durable idempotency and the fresh public response. */
    public Map<String, Object> resultData() {
        Map<String, Object> result = new HashMap<>(fieldMapResults);
        result.putAll(handlerResults);
        if (!result.containsKey("recordPid") && request != null) {
            String recordPid = request.getTargetRecordId();
            if (recordPid != null && !recordPid.isBlank()) {
                result.put("recordPid", recordPid);
            }
        }
        return result;
    }

    // ==================== Phase timing ====================

    @Builder.Default
    private Map<String, Long> phaseTimings = new LinkedHashMap<>();

    private String currentPhase;
    private long currentPhaseStart;

    public void transitionTo(String newPhase) {
        long now = System.currentTimeMillis();
        if (currentPhase != null) {
            phaseTimings.put(currentPhase, now - currentPhaseStart);
        }
        currentPhase = newPhase;
        currentPhaseStart = now;
    }
}
