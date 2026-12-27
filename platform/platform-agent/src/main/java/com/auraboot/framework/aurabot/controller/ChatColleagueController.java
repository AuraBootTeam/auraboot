package com.auraboot.framework.aurabot.controller;

import com.auraboot.framework.agent.identity.ExecutionPrincipalResolutionException;
import com.auraboot.framework.agent.identity.ExecutionPrincipalResolver;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.permission.annotation.AuthenticatedAccess;
import lombok.RequiredArgsConstructor;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;

@RestController
@RequiredArgsConstructor
@AuthenticatedAccess("Only published web colleagues available to the current member, without management data")
public class ChatColleagueController {
    private final JdbcTemplate jdbc;
    private final ExecutionPrincipalResolver principals;

    public record Colleague(String agent_code, String name, String status) {}

    @GetMapping("/api/ai/aurabot/colleagues")
    public ApiResponse<List<Colleague>> listChatColleagues() {
        Long tenant = MetaContext.getCurrentTenantId();
        Long user = MetaContext.getCurrentUserId();
        Long member = MetaContext.getCurrentMemberId();
        if (tenant == null || user == null || member == null) return ApiResponse.success(List.of());
        List<Colleague> candidates = jdbc.query("""
                SELECT d.agent_code, r.release_spec ->> 'name' AS display_name
                FROM ab_agent_definition d
                JOIN ab_agent_deployment p ON p.tenant_id=d.tenant_id AND p.agent_code=d.agent_code
                JOIN ab_agent_release r ON r.tenant_id=p.tenant_id AND r.pid=p.agent_release_pid
                                      AND r.agent_code=p.agent_code
                WHERE d.tenant_id=? AND d.status='active' AND d.deleted_flag=FALSE
                  AND p.status='active' AND r.status='published' AND d.agent_code <> 'aurabot'
                  AND d.visibility='tenant' AND r.release_spec ->> 'visibility'='tenant'
                  AND trim(r.release_spec ->> 'name') <> ''
                ORDER BY d.agent_code
                """, (rs, row) -> new Colleague(rs.getString(1), rs.getString(2), "published"), tenant);
        return ApiResponse.success(candidates.stream().filter(candidate -> {
            try {
                principals.resolve(new ExecutionPrincipalResolver.ResolveRequest(
                        tenant, user, member, candidate.agent_code(), "web"));
                return true;
            } catch (ExecutionPrincipalResolutionException denied) {
                return false;
            }
        }).toList());
    }
}
