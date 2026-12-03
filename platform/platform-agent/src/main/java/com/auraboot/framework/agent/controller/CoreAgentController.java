package com.auraboot.framework.agent.controller;

import com.auraboot.framework.agent.config.AgentProperties;
import com.auraboot.framework.agent.entity.AgentDefinition;
import com.auraboot.framework.agent.provider.LlmProviderFactory;
import com.auraboot.framework.agent.provider.ToolDefinition;
import com.auraboot.framework.agent.provider.ToolDiscoveryContext;
import com.auraboot.framework.agent.provider.ToolProviderRegistry;
import com.auraboot.framework.agent.service.AgentDefinitionService;
import com.auraboot.framework.agent.service.AgentEventDispatchService;
import com.auraboot.framework.agent.service.AgentLifecycleService;
import com.auraboot.framework.agent.service.AgentActivationService;
import com.auraboot.framework.agent.service.AgentOrganizationService;
import com.auraboot.framework.agent.service.AgentReleaseDeploymentService;
import com.auraboot.framework.agent.service.McpServerConfigService;
import com.auraboot.framework.agent.spi.AgentExecutionService;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.common.dto.ApiResponse;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.*;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import com.auraboot.framework.permission.annotation.AuthenticatedAccess;
import com.auraboot.framework.permission.annotation.RequirePermission;
import com.auraboot.framework.permission.constants.MetaPermission;

@RestController
@RequestMapping("/api/agent")
@RequiredArgsConstructor
@AuthenticatedAccess("tenant-scoped runtime status, provider, tool-registry and sanitized MCP server reads for the authenticated caller; MCP mutations and agent lifecycle operations carry method-level @RequirePermission")
public class CoreAgentController {

    private final AgentProperties agentProperties;
    private final LlmProviderFactory providerFactory;
    private final AgentExecutionService agentExecutionService;
    private final McpServerConfigService mcpServerConfigService;
    private final AgentEventDispatchService agentEventDispatchService;
    private final AgentOrganizationService agentOrganizationService;
    private final AgentDefinitionService agentDefinitionService;
    private final AgentLifecycleService agentLifecycleService;
    private final AgentActivationService agentActivationService;
    private final AgentReleaseDeploymentService releaseDeploymentService;
    private final ToolProviderRegistry toolProviderRegistry;

    @GetMapping("/status")
    public ResponseEntity<Map<String, Object>> getStatus() {
        Map<String, Object> status = new LinkedHashMap<>();
        status.put("enabled", agentProperties.isEnabled());
        status.put("enterpriseAvailable", agentExecutionService.isAvailable());
        try {
            var configured = providerFactory.listConfiguredProviders(MetaContext.getCurrentTenantId());
            status.put("configuredProviders", configured.size());
            status.put("providers", configured.stream()
                .map(p -> Map.of("code", p.getProviderCode(), "name", p.getDisplayName()))
                .toList());
        } catch (Exception e) {
            status.put("configuredProviders", 0);
            status.put("providerError", e.getMessage());
        }
        return ResponseEntity.ok(status);
    }

    @GetMapping("/providers")
    public ResponseEntity<?> listProviders() {
        return ResponseEntity.ok(providerFactory.listAllProviders());
    }

    @GetMapping("/providers/configured")
    public ResponseEntity<?> listConfiguredProviders() {
        return ResponseEntity.ok(providerFactory.listConfiguredProviders(MetaContext.getCurrentTenantId()));
    }

    /**
     * List all tools currently registered in the in-process {@link ToolProviderRegistry}.
     *
     * <p>This is the canonical, read-only surface for "what tools can the agent runtime invoke
     * right now". It supersedes the legacy {@code POST /tools/sync} endpoint, which was a no-op
     * after the runtime migrated from the DB-backed {@code ab_agent_tool} registry to the
     * Spring-managed {@code ToolProviderRegistry}. Validation scripts (and any future
     * agent-introspection UI) should query this endpoint instead of {@code ab_agent_tool}.
     *
     * <p>Response shape:
     * <pre>
     * {
     *   "tools": [
     *     {
     *       "toolCode": "platform.list_models",
     *       "toolName": "List Models",
     *       "description": "...",
     *       "providerCode": "platform",
     *       "toolType": "platform",
     *       "sourceCode": "...",
     *       "riskLevel": "L0",
     *       "requiresApproval": false,
     *       "requiresConfirmation": false,
     *       "parameterSchema": { ... }
     *     },
     *     ...
     *   ],
     *   "providers": ["platform", "dsl", "custom", "mcp"],
     *   "total": 42
     * }
     * </pre>
     */
    @GetMapping("/tools/registry")
    public ResponseEntity<ApiResponse<Map<String, Object>>> listToolRegistry(@RequestParam(required = false) String modelHint) {
        Long tenantId = MetaContext.getCurrentTenantId();
        ToolDiscoveryContext ctx = ToolDiscoveryContext.builder()
                .tenantId(tenantId)
                .modelHint(modelHint)
                .maxResults(Integer.MAX_VALUE)
                .build();
        List<ToolDefinition> tools = toolProviderRegistry.discoverAll(ctx);

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("tools", tools);
        result.put("providers", toolProviderRegistry.getProviderCodes());
        result.put("total", tools.size());
        return ResponseEntity.ok(ApiResponse.success(result));
    }

    // ──────────────────────────────────────────────────────────────
    // MCP Server Registry endpoints (Phase 5c)
    // ──────────────────────────────────────────────────────────────

    /**
     * List all active external MCP server configurations for the current tenant.
     */
    @GetMapping("/mcp-servers")
    public ResponseEntity<ApiResponse<List<Map<String, Object>>>> listMcpServers() {
        Long tenantId = MetaContext.getCurrentTenantId();
        List<Map<String, Object>> servers = mcpServerConfigService.listSafeServers(tenantId);
        return ResponseEntity.ok(ApiResponse.success(servers));
    }

    /**
     * Register a new external MCP server for the current tenant.
     * <p>
     * Request body fields:
     * <ul>
     *   <li>name          — required, human-readable server name (e.g. "GitHub MCP")</li>
     *   <li>url           — required, server URL or command (e.g. "npx @modelcontextprotocol/server-github")</li>
     *   <li>transportType — optional, STDIO (default) / SSE / HTTP</li>
     *   <li>authType      — optional, NONE / BEARER / API_KEY</li>
     *   <li>authConfig    — optional, map of auth config (e.g. {"token": "ghp_xxx"})</li>
     * </ul>
     */
    @PostMapping("/mcp-servers")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    @SuppressWarnings("unchecked")
    public ResponseEntity<ApiResponse<Map<String, String>>> registerMcpServer(
            @RequestBody Map<String, Object> body) {
        Long tenantId = MetaContext.getCurrentTenantId();

        String name = (String) body.get("name");
        String url = stringValue(body.get("url"));
        if (url == null) {
            url = stringValue(body.get("command"));
        }
        if (name == null || name.isBlank()) {
            return ResponseEntity.ok(ApiResponse.error("name is required"));
        }
        if (url == null || url.isBlank()) {
            return ResponseEntity.ok(ApiResponse.error("url is required"));
        }

        String transportType = body.containsKey("transportType")
                ? (String) body.get("transportType") : "stdio";
        String authType = (String) body.get("authType");
        Map<String, Object> authConfig = body.get("authConfig") instanceof Map
                ? (Map<String, Object>) body.get("authConfig") : null;
        List<String> args = stringList(body.get("args"));
        Map<String, String> env = stringMap(body.get("env"));

        String pid = mcpServerConfigService.registerServer(tenantId, name, url,
                transportType, authType, authConfig, args, env);
        return ResponseEntity.ok(ApiResponse.success(Map.of("pid", pid)));
    }

    /** Update one server while preserving omitted secret material. */
    @PutMapping("/mcp-servers/{pid}")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    @SuppressWarnings("unchecked")
    public ResponseEntity<ApiResponse<Void>> updateMcpServer(
            @PathVariable String pid, @RequestBody Map<String, Object> body) {
        Long tenantId = MetaContext.getCurrentTenantId();
        String name = stringValue(body.get("name"));
        String endpoint = stringValue(body.get("url"));
        if (endpoint == null) {
            endpoint = stringValue(body.get("command"));
        }
        if (name == null || endpoint == null) {
            return ResponseEntity.ok(ApiResponse.error(
                    "name and either url or command are required"));
        }
        mcpServerConfigService.updateServer(
                tenantId, pid, name, endpoint,
                stringValue(body.get("transportType")),
                stringValue(body.get("authType")),
                body.get("authConfig") instanceof Map
                        ? (Map<String, Object>) body.get("authConfig") : null,
                stringListOrNull(body.get("args")),
                stringMapOrNull(body.get("env")));
        return ResponseEntity.ok(ApiResponse.success());
    }

    /** Export a portable, credential-free config for {@code aura mcp pull}. */
    @GetMapping("/mcp-servers/export")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    public ResponseEntity<ApiResponse<Map<String, Object>>> exportMcpServers() {
        Long tenantId = MetaContext.getCurrentTenantId();
        return ResponseEntity.ok(ApiResponse.success(
                mcpServerConfigService.exportSafeConfig(tenantId)));
    }

    /** Upsert a portable CLI config; dry-run returns the same deterministic plan. */
    @PostMapping("/mcp-servers/sync")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    @SuppressWarnings("unchecked")
    public ResponseEntity<ApiResponse<Map<String, Object>>> syncMcpServers(
            @RequestBody Map<String, Object> body) {
        Long tenantId = MetaContext.getCurrentTenantId();
        Map<String, Object> servers = body.get("servers") instanceof Map
                ? (Map<String, Object>) body.get("servers") : null;
        boolean dryRun = Boolean.TRUE.equals(body.get("dryRun"));
        List<Map<String, Object>> plan =
                mcpServerConfigService.syncPortableServers(tenantId, servers, dryRun);
        return ResponseEntity.ok(ApiResponse.success(Map.of(
                "dryRun", dryRun, "changes", plan, "total", plan.size())));
    }

    /**
     * Deactivate (soft-remove) an external MCP server for the current tenant.
     */
    @DeleteMapping("/mcp-servers/{pid}")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    public ResponseEntity<ApiResponse<Void>> deactivateMcpServer(@PathVariable String pid) {
        Long tenantId = MetaContext.getCurrentTenantId();
        mcpServerConfigService.deactivateServer(tenantId, pid);
        return ResponseEntity.ok(ApiResponse.success());
    }

    private static String stringValue(Object value) {
        return value instanceof String text && !text.isBlank() ? text : null;
    }

    private static List<String> stringList(Object value) {
        List<String> result = stringListOrNull(value);
        return result == null ? List.of() : result;
    }

    private static List<String> stringListOrNull(Object value) {
        if (!(value instanceof List<?> raw)) {
            return null;
        }
        return raw.stream().map(String::valueOf).toList();
    }

    private static Map<String, String> stringMap(Object value) {
        Map<String, String> result = stringMapOrNull(value);
        return result == null ? Map.of() : result;
    }

    private static Map<String, String> stringMapOrNull(Object value) {
        if (!(value instanceof Map<?, ?> raw)) {
            return null;
        }
        Map<String, String> result = new LinkedHashMap<>();
        raw.forEach((key, item) -> {
            if (key != null && item != null) {
                result.put(String.valueOf(key), String.valueOf(item));
            }
        });
        return result;
    }

    // ──────────────────────────────────────────────────────────────
    // Event-Driven Dispatch (F2) — test trigger endpoint
    // ──────────────────────────────────────────────────────────────

    /**
     * Manually fire a synthetic event to test event-driven agent dispatch.
     * <p>
     * Useful for debugging: verifies that event_triggers configurations on agent
     * definitions are correctly evaluated without having to wait for a real event.
     * <p>
     * Request body:
     * <ul>
     *   <li>eventType  — required (e.g. "entity_status_changed")</li>
     *   <li>modelCode  — optional (e.g. "crm_lead_common")</li>
     *   <li>eventData  — optional map of extra key/value pairs for condition matching</li>
     * </ul>
     */
    @PostMapping("/events/test-trigger")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    @SuppressWarnings("unchecked")
    public ResponseEntity<ApiResponse<Map<String, Object>>> testEventTrigger(
            @RequestBody Map<String, Object> body) {
        Long tenantId = MetaContext.getCurrentTenantId();

        String eventType = (String) body.get("eventType");
        if (eventType == null || eventType.isBlank()) {
            return ResponseEntity.ok(ApiResponse.error("eventType is required"));
        }

        String modelCode = (String) body.get("modelCode");
        Map<String, Object> eventData = body.get("eventData") instanceof Map
                ? (Map<String, Object>) body.get("eventData") : Map.of();

        List<String> matched = agentEventDispatchService.findMatchingAgents(
                tenantId, eventType, modelCode, eventData);

        List<String> taskPids = List.of();
        if (!matched.isEmpty()) {
            taskPids = agentEventDispatchService.dispatchMatchedAgents(
                    tenantId, matched, eventType, eventData);
        }

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("eventType", eventType);
        result.put("modelCode", modelCode);
        result.put("matchedAgents", matched);
        result.put("createdTaskPids", taskPids);
        return ResponseEntity.ok(ApiResponse.success(result));
    }

    // ──────────────────────────────────────────────────────────────
    // Agent Organization Enrollment (Phase 6 — AI Employee)
    // ──────────────────────────────────────────────────────────────

    /**
     * Enroll an agent as a digital employee in the organization.
     *
     * <p>The agent must have a {@code system_user_id} (set during bootstrap seeding).
     * Creates an {@code org_employee} record (type=ai) and links it to a service
     * {@code tenant_member}. Returns the enrolled employee PID for confirmation.</p>
     *
     * <p>Request body:
     * <ul>
     *   <li>{@code departmentPid} — required, target department PID</li>
     *   <li>{@code positionPid}   — optional, position PID within the department</li>
     * </ul>
     */
    /**
     * Where this agent sits in the org chart. Public identifiers only — the enrolment link itself
     * is an internal bigint, and the page that needs this state renders in a browser.
     */
    @GetMapping("/definitions/{agentPid}/org-placement")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    public ResponseEntity<ApiResponse<AgentOrganizationService.OrgPlacement>> getOrgPlacement(
            @PathVariable String agentPid) {
        AgentDefinition agent = agentDefinitionService.findByPid(agentPid);
        if (agent == null) {
            return ResponseEntity.ok(ApiResponse.error("Agent not found: " + agentPid));
        }
        return ResponseEntity.ok(ApiResponse.success(agentOrganizationService.getOrgPlacement(agent.getId())));
    }

    @GetMapping("/definitions/by-employee/{employeePid}")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    public ResponseEntity<ApiResponse<Map<String, String>>> findAgentByEmployee(@PathVariable String employeePid) {
        String pid = agentOrganizationService.findAgentPidByEmployee(employeePid);
        return ResponseEntity.ok(ApiResponse.success(pid == null ? Map.of() : Map.of("pid", pid)));
    }

    @PostMapping("/definitions/{agentPid}/enroll-employee")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    @SuppressWarnings("unchecked")
    public ResponseEntity<ApiResponse<Map<String, Object>>> enrollAsEmployee(
            @PathVariable String agentPid,
            @RequestBody Map<String, Object> body) {
        AgentDefinition agent = agentDefinitionService.findByPid(agentPid);
        if (agent == null) {
            return ResponseEntity.ok(ApiResponse.error("Agent not found: " + agentPid));
        }
        String departmentPid = (String) body.get("departmentPid");
        if (departmentPid == null || departmentPid.isBlank()) {
            return ResponseEntity.ok(ApiResponse.error("departmentPid is required"));
        }
        // The employee model requires a position (org_employee binding,
        // org_emp_position_id required=true). Omitting it used to reach the
        // validator and surface as an unhandled 500 "Unexpected system
        // exception" — a dead end that said nothing about the missing field,
        // for a control the dialog presented as optional. Refuse it here, in
        // the same shape as the department check, so the caller is told what
        // is actually wrong.
        String positionPid = (String) body.get("positionPid");
        if (positionPid == null || positionPid.isBlank()) {
            return ResponseEntity.ok(ApiResponse.error("positionPid is required"));
        }

        agentOrganizationService.enrollAsEmployee(agent.getId(), departmentPid, positionPid);

        Map<String, Object> result = new LinkedHashMap<>();
        result.put("agentPid", agentPid);
        result.put("enrolled", true);
        return ResponseEntity.ok(ApiResponse.success(result));
    }

    /**
     * Remove an agent from the org chart, deactivating its employee record.
     */
    @DeleteMapping("/definitions/{agentPid}/enroll-employee")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    public ResponseEntity<ApiResponse<Void>> removeFromOrg(@PathVariable String agentPid) {
        AgentDefinition agent = agentDefinitionService.findByPid(agentPid);
        if (agent == null) {
            return ResponseEntity.ok(ApiResponse.error("Agent not found: " + agentPid));
        }
        agentOrganizationService.removeFromOrg(agent.getId());
        return ResponseEntity.ok(ApiResponse.success());
    }

    /**
     * Stop this one agent. Every entry (dispatch, chat, delegation) resolves
     * agent definitions with {@code status = 'active'}, so suspending closes all
     * of them at once — without the global kill switch that silences every agent
     * in the deployment.
     */
    @PostMapping("/definitions/{agentPid}/suspend")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    public ResponseEntity<ApiResponse<AgentLifecycleService.Transition>> suspendAgent(
            @PathVariable String agentPid,
            @RequestBody(required = false) Map<String, Object> body) {
        String reason = body == null ? null : (String) body.get("reason");
        return lifecycle(() -> agentLifecycleService.suspend(
                agentPid, MetaContext.exists() ? MetaContext.getCurrentUserId() : null, reason));
    }

    public record ActivationRequest(
            @jakarta.validation.constraints.NotBlank @jakarta.validation.constraints.Size(max = 128)
            String providerCode) {}

    /** Activate a disabled template and publish its first immutable deployment atomically. */
    @PostMapping("/definitions/{agentPid}/activate")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    public ResponseEntity<ApiResponse<AgentReleaseDeploymentService.PublishedRelease>> activateAgent(
            @PathVariable String agentPid, @jakarta.validation.Valid @RequestBody ActivationRequest request) {
        return ResponseEntity.ok(ApiResponse.success(agentActivationService.activate(
                MetaContext.getCurrentTenantId(), agentPid, request.providerCode(), MetaContext.getCurrentUserId())));
    }

    /** Let a suspended agent run again. */
    @PostMapping("/definitions/{agentPid}/resume")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    public ResponseEntity<ApiResponse<AgentLifecycleService.Transition>> resumeAgent(
            @PathVariable String agentPid) {
        return lifecycle(() -> agentLifecycleService.resume(
                agentPid, MetaContext.exists() ? MetaContext.getCurrentUserId() : null));
    }

    /** Publish the current editable blueprint as an immutable runtime release. */
    @PostMapping("/definitions/{agentPid}/publish")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    public ResponseEntity<ApiResponse<AgentReleaseDeploymentService.PublishedRelease>>
            publishAgent(@PathVariable String agentPid) {
        return ResponseEntity.ok(ApiResponse.success(
                releaseDeploymentService.publish(
                        MetaContext.getCurrentTenantId(),
                        agentPid,
                        MetaContext.getCurrentUserId())));
    }

    /** Release history and the currently deployed version for Agent Studio. */
    @GetMapping("/definitions/{agentPid}/releases")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    public ResponseEntity<ApiResponse<List<Map<String, Object>>>> listAgentReleases(
            @PathVariable String agentPid) {
        return ResponseEntity.ok(ApiResponse.success(
                releaseDeploymentService.listReleases(
                        MetaContext.getCurrentTenantId(),
                        agentPid)));
    }

    /** Read the effective invocation audience/channel policy of the active deployment. */
    @GetMapping("/definitions/{agentPid}/deployment-policy")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    public ResponseEntity<ApiResponse<AgentReleaseDeploymentService.DeploymentPolicy>>
            getDeploymentPolicy(@PathVariable String agentPid) {
        return ResponseEntity.ok(ApiResponse.success(
                releaseDeploymentService.getDeploymentPolicy(
                        MetaContext.getCurrentTenantId(),
                        agentPid)));
    }

    /** Update the versioned invocation gate without mutating an immutable release. */
    @PutMapping("/definitions/{agentPid}/deployment-policy")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    public ResponseEntity<ApiResponse<AgentReleaseDeploymentService.DeploymentPolicy>>
            updateDeploymentPolicy(
                    @PathVariable String agentPid,
                    @RequestBody Map<String, Object> policy) {
        return ResponseEntity.ok(ApiResponse.success(
                releaseDeploymentService.updateDeploymentPolicy(
                        MetaContext.getCurrentTenantId(),
                        agentPid,
                        policy,
                        MetaContext.getCurrentUserId())));
    }

    /** Roll the stable deployment pointer back to an existing immutable release. */
    @PostMapping("/definitions/{agentPid}/releases/{releasePid}/deploy")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    public ResponseEntity<ApiResponse<AgentReleaseDeploymentService.PublishedRelease>>
            deployAgentRelease(
                    @PathVariable String agentPid,
                    @PathVariable String releasePid) {
        return ResponseEntity.ok(ApiResponse.success(
                releaseDeploymentService.deployRelease(
                        MetaContext.getCurrentTenantId(),
                        agentPid,
                        releasePid,
                        MetaContext.getCurrentUserId())));
    }

    private ResponseEntity<ApiResponse<AgentLifecycleService.Transition>> lifecycle(
            java.util.function.Supplier<AgentLifecycleService.Transition> action) {
        try {
            return ResponseEntity.ok(ApiResponse.success(action.get()));
        } catch (IllegalArgumentException e) {
            return ResponseEntity.ok(ApiResponse.error(e.getMessage()));
        }
    }

}
