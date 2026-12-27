package com.auraboot.framework.permission.engine.evaluator;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.permission.engine.model.EvaluationStep;
import com.auraboot.framework.permission.engine.model.EvaluationVerdict;
import com.auraboot.framework.permission.service.UserPermissionService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Component;

/**
 * RBAC evaluator — checks role-based permission grants.
 *
 * <p>ACTIVE in Phase 1. This is the primary authorization gate.
 *
 * <p>Evaluation logic:
 * <ol>
 *   <li>Build permission code from resource + action</li>
 *   <li>Check if user has the permission via {@link UserPermissionService#hasPermission(Long, String)}</li>
 *   <li>Return ALLOW or DENY</li>
 * </ol>
 */
@Slf4j
@Component
@RequiredArgsConstructor
public class RolePermissionEvaluator {

    private static final String NAME = "RolePermission";

    private final UserPermissionService userPermissionService;
    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private com.auraboot.framework.permission.service.impl.PermissionSnapshotCache snapshots;
    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private com.auraboot.framework.permission.service.DomainCommandAuthorization domains;

    /**
     * Evaluate whether the member has the action permission via RBAC.
     *
     * @param memberId member (user) ID
     * @param resource resource identifier (e.g. model code)
     * @param action   action identifier (e.g. "view", "create")
     * @return evaluation step with ALLOW or DENY verdict
     */
    public EvaluationStep evaluate(Long memberId, String resource, String action) {
        // A writable snapshot may see its own writes between decisions. Share only the
        // synchronous candidate selection and evaluation, never the next resource check.
        if (snapshots != null && domains != null && snapshots.shouldBatchWritableAliases()) {
            return snapshots.withFreshReads(() -> decide(memberId, resource, action, true));
        }
        return decide(memberId, resource, action, false);
    }

    private EvaluationStep decide(Long memberId, String resource, String action, boolean primeAliases) {
        Long userId = currentUserIdOr(memberId);
        var candidates = snapshots == null ? PermissionCodeCandidates.forResourceAction(resource, action)
                : snapshots.resourcePermissionCodes(MetaContext.getCurrentTenantId(), resource, action);
        if (primeAliases) snapshots.primeOrdinaryAliases(MetaContext.getCurrentTenantId(), resource, action, candidates);
        String granted = domains == null
                ? candidates.stream().filter(code -> userPermissionService.hasPermission(userId, code)).findFirst().orElse(null)
                : userPermissionService.firstGrantedAlias(userId, candidates, domains);
        if (granted != null) {
            log.debug("RBAC ALLOW: memberId={}, userId={}, permissionCode={}", memberId, userId, granted);
            return new EvaluationStep(NAME, EvaluationVerdict.ALLOW, "User has permission: " + granted);
        }

        String attempted = String.join(", ", candidates);
        log.debug("RBAC DENY: memberId={}, userId={}, candidates={}", memberId, userId, attempted);
        return new EvaluationStep(NAME, EvaluationVerdict.DENY,
                "User lacks permission: " + attempted);
    }

    private Long currentUserIdOr(Long fallback) {
        try {
            if (MetaContext.exists() && MetaContext.getCurrentUserId() != null) {
                return MetaContext.getCurrentUserId();
            }
        } catch (Exception ignored) {
            // Unit tests and background paths may not have a full request context.
        }
        return fallback;
    }
}
