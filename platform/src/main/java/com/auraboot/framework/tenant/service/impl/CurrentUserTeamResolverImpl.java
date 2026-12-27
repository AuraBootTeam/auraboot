package com.auraboot.framework.tenant.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.organization.service.TeamMemberService;
import com.auraboot.framework.tenant.service.CurrentUserTeamResolver;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

import java.util.HashMap;
import java.util.List;
import java.util.Map;

/**
 * Team resolver backed by ab_team + ab_team_member platform tables.
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class CurrentUserTeamResolverImpl implements CurrentUserTeamResolver {

    private final TeamMemberService teamMemberService;
    @org.springframework.beans.factory.annotation.Autowired
    private com.auraboot.framework.permission.service.RuntimeAccessReads runtimeReads;

    private record TeamLookup(Long tenant, Long user) {}

    @Override
    public List<String> resolveCurrentUserTeamIds() {
        if (!MetaContext.exists()) {
            return List.of();
        }

        Long tenantId = MetaContext.getCurrentTenantId();
        Long userId = MetaContext.getCurrentUserId();
        if (tenantId == null || userId == null) {
            return List.of();
        }

        // Selection and chip pins consume the same memberships within a read-only snapshot.
        return com.auraboot.framework.permission.service.SnapshotTransactionMemo.get(
                new TeamLookup(tenantId, userId),
                () -> runtimeReads == null ? teamMemberService.getTeamPidsByUserId(userId, tenantId)
                        : List.copyOf(runtimeReads.readView(tenantId, new TeamLookup(tenantId, userId),
                            () -> teamMemberService.getTeamPidsByUserId(userId, tenantId))));
    }

    @Override
    public List<Map<String, Object>> resolveCurrentUserTeamMemberships() {
        if (!MetaContext.exists()) {
            return List.of();
        }

        Long tenantId = MetaContext.getCurrentTenantId();
        Long userId = MetaContext.getCurrentUserId();
        if (tenantId == null || userId == null) {
            return List.of();
        }

        return teamMemberService.getTeamMembershipsByUserId(userId, tenantId);
    }
}
