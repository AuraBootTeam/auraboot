package com.auraboot.framework.agent.controller;

import com.auraboot.framework.agent.config.AgentProperties;
import com.auraboot.framework.agent.dto.AgentToolDefinition;
import com.auraboot.framework.plugin.dto.imports.CapabilityEvalCase;
import com.auraboot.framework.agent.dto.CapabilityView;
import com.auraboot.framework.agent.eval.AgentOnlineEvalService;
import com.auraboot.framework.agent.service.AgentApprovalGateService;
import com.auraboot.framework.agent.service.AgentWorkflowBridge;
import com.auraboot.framework.agent.service.AgentCollaborationService;
import com.auraboot.framework.agent.service.AgentCostReportService;
import com.auraboot.framework.agent.service.AgentHeartbeatService;
import com.auraboot.framework.agent.service.AgentSelfImprovementService;
import com.auraboot.framework.agent.service.CapabilityEvalService;
import com.auraboot.framework.agent.service.AgentContractDeriver;
import com.auraboot.framework.agent.service.AgentDispatchHandler;
import com.auraboot.framework.agent.service.AgentHintEnhancer;
import com.auraboot.framework.agent.service.AgentRunService;
import com.auraboot.framework.agent.service.AgentRuntimeDataService;
import com.auraboot.framework.agent.service.AgentScheduleService;
import com.auraboot.framework.agent.service.AgentSkillService;
import com.auraboot.framework.agent.service.SkillAutoGenerator;
import com.auraboot.framework.agent.service.CapabilityViewService;
import com.auraboot.framework.agent.service.PluginScaffoldService;
import com.auraboot.framework.agent.service.ToolDryRunService;
import com.auraboot.framework.agent.service.SkillEngine;
import com.auraboot.framework.agent.dto.SkillInput;
import com.auraboot.framework.agent.dto.SkillResult;
import com.auraboot.framework.agent.provider.LlmProvider;
import com.auraboot.framework.agent.provider.LlmProviderFactory;
import com.auraboot.framework.agent.port.AgentChatPort;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.agent.service.RunProgress;
import com.auraboot.framework.common.util.UniqueIdGenerator;
import com.auraboot.framework.permission.annotation.AuthenticatedAccess;
import com.auraboot.framework.permission.annotation.RequirePermission;
import com.auraboot.framework.permission.constants.MetaPermission;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.web.bind.annotation.*;

import java.util.*;

@Slf4j
@RestController
@RequestMapping("/api/agent")
@RequiredArgsConstructor
@AuthenticatedAccess("tenant-scoped metadata reads for the authenticated caller; write operations carry method-level @RequirePermission")
public class AgentRuntimeController {

    private final AgentProperties agentProperties;
    private final AgentApprovalGateService approvalGateService;
    private final AgentWorkflowBridge workflowBridge;
    private final AgentCollaborationService collaborationService;
    private final AgentContractDeriver contractDeriver;
    private final AgentDispatchHandler dispatchHandler;
    private final AgentHeartbeatService heartbeatService;
    private final AgentHintEnhancer hintEnhancer;
    private final AgentRunService runService;
    private final AgentScheduleService scheduleService;
    private final AgentSkillService skillService;
    private final SkillEngine skillEngine;
    private final LlmProviderFactory providerFactory;
    private final CapabilityEvalService evalService;
    private final AgentOnlineEvalService onlineEvalService;
    private final CapabilityViewService capabilityViewService;
    private final ToolDryRunService dryRunService;
    private final PluginScaffoldService scaffoldService;
    private final AgentSelfImprovementService selfImprovementService;
    private final AgentCostReportService costReportService;
    private final SkillAutoGenerator skillAutoGenerator;
    private final AgentChatPort agentChatPort;
    private final AgentRuntimeDataService runtimeDataService;
    private final ObjectMapper objectMapper;

    @PostMapping("/dispatch")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    public ApiResponse<String> dispatch(@RequestBody Map<String, String> body) {
        if (!agentProperties.isEnabled()) {
            return ApiResponse.error("Agent runtime is disabled");
        }
        String taskPid = body.get("taskPid");
        String agentCode = body.get("agentCode");
        if (taskPid == null || agentCode == null) {
            return ApiResponse.error("taskPid and agentCode are required");
        }
        Long tenantId = MetaContext.getCurrentTenantId();
        dispatchHandler.dispatch(tenantId, taskPid, agentCode);
        return ApiResponse.success("Task dispatched to agent: " + agentCode);
    }

    // ==================== Heartbeat ====================

    /**
     * Run an immediate system health check for the current tenant.
     *
     * <p>Returns a report with four counters and an overall {@code healthy} flag:
     * <ul>
     *   <li>{@code timeout_approvals}         — PENDING approvals older than 24 h</li>
     *   <li>{@code stale_tasks}               — IN_PROGRESS tasks not updated in 1 h</li>
     *   <li>{@code recent_failures}           — FAILED runs in the last 1 h</li>
     *   <li>{@code memory_overloaded_agents}  — agents with &gt; 1000 memory entries</li>
     * </ul>
     */
    @PostMapping("/heartbeat")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    public ApiResponse<Map<String, Object>> runHeartbeat() {
        Long tenantId = MetaContext.getCurrentTenantId();
        return ApiResponse.success(heartbeatService.runHeartbeat(tenantId));
    }

    // ==================== Plugin Scaffold ====================

    /**
     * Generate plugin JSON structures from a model specification.
     * Agents use this to implement "one-sentence plugin" creation without file I/O.
     *
     * <p>Request body:
     * <pre>{
     *   "modelCode": "equipment_inspection",
     *   "namespace": "insp",
     *   "description": "Equipment inspection record",
     *   "fields": [
     *     {"code": "name", "dataType": "string"},
     *     {"code": "status", "dataType": "select"},
     *     {"code": "customer", "dataType": "reference", "referenceModel": "crm_customer"}
     *   ]
     * }</pre>
     *
     * <p>Response keys: model, fields, fieldBindings, commands
     */
    @PostMapping("/scaffold")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    @SuppressWarnings("unchecked")
    public ApiResponse<Map<String, Object>> scaffoldPlugin(@RequestBody Map<String, Object> body) {
        String modelCode = (String) body.get("modelCode");
        String namespace = (String) body.get("namespace");
        String description = (String) body.get("description");
        List<Map<String, Object>> fields = (List<Map<String, Object>>) body.get("fields");
        if (modelCode == null || modelCode.isBlank()) {
            return ApiResponse.error("modelCode is required");
        }
        if (namespace == null || namespace.isBlank()) {
            return ApiResponse.error("namespace is required");
        }
        if (fields == null) {
            fields = List.of();
        }
        return ApiResponse.success(scaffoldService.scaffold(modelCode, namespace, fields, description));
    }

    @PostMapping("/schedules/reload")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    public ApiResponse<String> reloadSchedules() {
        scheduleService.loadAndScheduleAll();
        return ApiResponse.success("Schedules reloaded");
    }

    /**
     * Seed the HEARTBEAT schedule template for the current tenant (idempotent).
     * The template is created with status=INACTIVE; activate it manually when ready.
     */
    @PostMapping("/schedules/seed-heartbeat")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    public ApiResponse<Map<String, String>> seedHeartbeatTemplate() {
        Long tenantId = MetaContext.getCurrentTenantId();
        String pid = scheduleService.seedHeartbeatTemplate(tenantId);
        return ApiResponse.success(Map.of(
                "pid", pid,
                "cron", AgentScheduleService.HEARTBEAT_CRON,
                "status", "inactive"
        ));
    }

    /** Derive agent contracts from CapabilityView for all active tools */
    @PostMapping("/tools/derive-contracts")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    public ApiResponse<Map<String, Object>> deriveContracts() {
        Long tenantId = MetaContext.getCurrentTenantId();
        int derived = contractDeriver.deriveContracts(tenantId);
        return ApiResponse.success(Map.of("derived", derived));
    }

    /** Dry-run a single tool call to validate inputs and check preconditions */
    @PostMapping("/tools/dry-run")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    public ApiResponse<Map<String, Object>> dryRunTool(@RequestBody Map<String, Object> body) {
        Long tenantId = MetaContext.getCurrentTenantId();
        String toolCode = (String) body.get("toolCode");
        @SuppressWarnings("unchecked")
        Map<String, Object> input = (Map<String, Object>) body.get("input");
        if (toolCode == null) {
            return ApiResponse.error("toolCode is required");
        }
        return ApiResponse.success(dryRunService.dryRun(tenantId, toolCode, input));
    }

    /** Dry-run an entire execution plan (list of tool calls) */
    @PostMapping("/tools/dry-run-plan")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    @SuppressWarnings("unchecked")
    public ApiResponse<Map<String, Object>> dryRunPlan(@RequestBody Map<String, Object> body) {
        Long tenantId = MetaContext.getCurrentTenantId();
        List<Map<String, Object>> steps = (List<Map<String, Object>>) body.get("steps");
        if (steps == null || steps.isEmpty()) {
            return ApiResponse.error("steps array is required");
        }
        return ApiResponse.success(dryRunService.dryRunPlan(tenantId, steps));
    }

    /** Manually trigger a schedule to run immediately ("Run Now") */
    @PostMapping("/schedule/{schedulePid}/trigger")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    public ApiResponse<Map<String, String>> triggerSchedule(@PathVariable String schedulePid) {
        if (!agentProperties.isEnabled()) {
            return ApiResponse.error("Agent runtime is disabled");
        }
        Long tenantId = MetaContext.getCurrentTenantId();
        AgentScheduleService.TriggerResult result =
                scheduleService.triggerNow(tenantId, schedulePid);
        if (!result.triggered()) {
            return ApiResponse.error(
                    "Schedule trigger blocked: " + result.reason());
        }
        return ApiResponse.success(Map.of(
                "taskPid", result.taskPid(),
                "schedulePid", schedulePid));
    }

    /** Retry a failed or timed-out run */
    @PostMapping("/run/{runPid}/retry")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    public ApiResponse<Map<String, String>> retryRun(@PathVariable String runPid) {
        if (!agentProperties.isEnabled()) {
            return ApiResponse.error("Agent runtime is disabled");
        }
        Long tenantId = MetaContext.getCurrentTenantId();

        // Load the original run
        List<Map<String, Object>> runRows = runtimeDataService.findRun(tenantId, runPid);
        if (runRows.isEmpty()) {
            return ApiResponse.error("Run not found: " + runPid);
        }

        Map<String, Object> run = runRows.get(0);
        String runStatus = (String) run.get("run_status");
        if (!"failed".equals(runStatus) && !"timeout".equals(runStatus)) {
            return ApiResponse.error("Only FAILED or TIMEOUT runs can be retried, current status: " + runStatus);
        }

        String taskPid = (String) run.get("task_id");
        String agentCode = (String) run.get("agent_id");

        // Load the associated task
        List<Map<String, Object>> taskRows = runtimeDataService.findTask(tenantId, taskPid);
        if (taskRows.isEmpty()) {
            return ApiResponse.error("Associated task not found: " + taskPid);
        }

        Map<String, Object> task = taskRows.get(0);
        String taskStatus = (String) task.get("task_status");

        if (!"blocked".equals(taskStatus) || agentCode == null || agentCode.isBlank()) {
            return ApiResponse.error("Only blocked tasks with an assigned agent can be retried");
        }
        int retryCount = task.get("retry_count") instanceof Number n ? n.intValue() : 0;
        int maxRetries = task.get("max_retries") instanceof Number n ? n.intValue() : 3;
        if (retryCount >= maxRetries) {
            return ApiResponse.error("Max retries exceeded (" + maxRetries + ") for task: " + taskPid);
        }
        if (!runtimeDataService.claimTaskRetry(tenantId, taskPid, runPid, agentCode, retryCount)) {
            return ApiResponse.error("Retry unavailable. Review the current run and prior actions.");
        }

        // Re-dispatch the task
        dispatchHandler.dispatch(tenantId, taskPid, agentCode);

        return ApiResponse.success(Map.of(
                "taskPid", taskPid,
                "originalRunPid", runPid,
                "agentCode", agentCode));
    }

    @GetMapping("/run/{runPid}/progress")
    public ApiResponse<RunProgress> progress(@PathVariable String runPid) {
        return runtimeDataService.progress(MetaContext.getCurrentTenantId(), MetaContext.getCurrentUserId(), runPid)
                .map(ApiResponse::success).orElseGet(() -> ApiResponse.error("Run unavailable"));
    }

    @PostMapping("/run/{runPid}/pause")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    public ApiResponse<String> pauseRun(@PathVariable String runPid) {
        return runtimeDataService.requestPause(MetaContext.getCurrentTenantId(), MetaContext.getCurrentUserId(), runPid)
                ? ApiResponse.success("Pause requested at the next step boundary")
                : ApiResponse.error("Run unavailable for pause");
    }

    @PostMapping("/run/{runPid}/instruction")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    public ApiResponse<String> addInstruction(@PathVariable String runPid, @RequestBody Map<String, String> body) {
        return runtimeDataService.amendPausedStep(MetaContext.getCurrentTenantId(), MetaContext.getCurrentUserId(),
                runPid, body.get("instruction")) ? ApiResponse.success("Updated pending step")
                : ApiResponse.error("A paused run and a valid instruction are required");
    }

    /** Resume a FAILED/TIMEOUT/PENDING run from where it left off (using saved execution plan) */
    @PostMapping("/run/{runPid}/resume")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    public ApiResponse<Map<String, String>> resumeRun(@PathVariable String runPid) {
        if (!agentProperties.isEnabled()) {
            return ApiResponse.error("Agent runtime is disabled");
        }
        Long tenantId = MetaContext.getCurrentTenantId();

        List<Map<String, Object>> runRows = runtimeDataService.findRun(tenantId, runPid);
        if (runRows.isEmpty()) {
            return ApiResponse.error("Run not found: " + runPid);
        }

        Map<String, Object> run = runRows.get(0);
        String status = (String) run.get("run_status");
        if (!"failed".equals(status) && !"timeout".equals(status) && !"pending".equals(status)) {
            return ApiResponse.error("Can only resume FAILED/TIMEOUT/PENDING runs, current: " + status);
        }

        String taskPid = (String) run.get("task_id");
        String agentCode = (String) run.get("agent_id");

        if ("pending".equals(status) && "WAITING_USER".equals(run.get("error_message"))) {
            String claim = UniqueIdGenerator.generate();
            long user = MetaContext.getCurrentUserId();
            if (!runtimeDataService.claimPausedRun(tenantId, user, runPid, claim)) {
                return ApiResponse.error("Paused run unavailable for resume");
            }
            try {
                dispatchHandler.dispatchClaimedResume(tenantId, taskPid, agentCode, runPid, claim);
            } catch (RuntimeException dispatchFailure) {
                runtimeDataService.releasePausedRun(tenantId, user, runPid, claim);
                throw dispatchFailure;
            }
        } else if ("pending".equals(status) && ("RESUME_DISPATCHED".equals(run.get("error_message"))
                || "RESUMED".equals(run.get("error_message")))) {
            return ApiResponse.error("Paused run unavailable for resume");
        } else {
            dispatchHandler.dispatchWithResume(tenantId, taskPid, agentCode, runPid);
        }

        return ApiResponse.success(Map.of(
                "taskPid", taskPid,
                "originalRunPid", runPid,
                "agentCode", agentCode));
    }

    /** Approve a pending approval request. Auto-resumes the paused agent run. */
    @PostMapping("/approval/{approvalPid}/approve")
    @RequirePermission(value = MetaPermission.ACP_AGENT_APPROVAL, message = "Insufficient permission to approve agent actions")
    public ApiResponse<Map<String, Object>> approveApproval(@PathVariable String approvalPid) {
        Long tenantId = MetaContext.getCurrentTenantId();
        Long userId = MetaContext.getCurrentUserId();

        // Verify the caller is an authorized approver per policy-level rules (if any)
        if (!approvalGateService.isAuthorizedApprover(tenantId, approvalPid, userId)) {
            log.warn("Unauthorized approve attempt: userId={}, approvalPid={}", userId, approvalPid);
            return ApiResponse.error("Insufficient permission to approve this request");
        }

        Map<String, Object> result;
        try {
            result = approvalGateService.approve(tenantId, approvalPid, userId);
        } catch (IllegalStateException e) {
            log.warn("Double-execution blocked for approval {}: {}", approvalPid, e.getMessage());
            return ApiResponse.error("Approval already processed: " + approvalPid);
        }
        if (result == null) {
            return ApiResponse.error("Approval not found or not in PENDING state: " + approvalPid);
        }
        Map<String, Object> response = new LinkedHashMap<>(result);
        Map<String, Object> chatToolResult = agentChatPort.executeApprovedPendingTool(tenantId, approvalPid);
        if (Boolean.TRUE.equals(chatToolResult.get("handled"))) {
            response.put("toolExecutionResult", chatToolResult);
        }
        return ApiResponse.success(response);
    }

    /** Reject a pending approval request. Marks the associated agent run as FAILED. */
    @PostMapping("/approval/{approvalPid}/reject")
    @RequirePermission(value = MetaPermission.ACP_AGENT_APPROVAL, message = "Insufficient permission to reject agent actions")
    public ApiResponse<Map<String, Object>> rejectApproval(@PathVariable String approvalPid,
                                                            @RequestBody(required = false) Map<String, String> body) {
        Long tenantId = MetaContext.getCurrentTenantId();
        Long userId = MetaContext.getCurrentUserId();
        String reason = body != null ? body.get("reason") : null;

        // Verify the caller is an authorized approver per policy-level rules (if any)
        if (!approvalGateService.isAuthorizedApprover(tenantId, approvalPid, userId)) {
            log.warn("Unauthorized reject attempt: userId={}, approvalPid={}", userId, approvalPid);
            return ApiResponse.error("Insufficient permission to reject this request");
        }

        Map<String, Object> result = approvalGateService.reject(tenantId, approvalPid, userId, reason);
        if (result == null) {
            return ApiResponse.error("Approval not found or not in PENDING state: " + approvalPid);
        }
        return ApiResponse.success(result);
    }

    /** List pending approvals for the current tenant */
    @GetMapping("/approvals/pending")
    public ApiResponse<List<Map<String, Object>>> listPendingApprovals() {
        Long tenantId = MetaContext.getCurrentTenantId();
        return ApiResponse.success(runtimeDataService.listPendingApprovals(tenantId));
    }

    /** Batch-enhance agent_hint for commands with missing or generic hints using LLM */
    @PostMapping("/admin/enhance-hints")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    public ApiResponse<Map<String, Object>> enhanceHints(
            @RequestParam(defaultValue = "50") int batchSize) {
        Long tenantId = MetaContext.getCurrentTenantId();
        int enhanced = hintEnhancer.enhanceBatch(tenantId, batchSize);
        return ApiResponse.success(Map.of("enhanced", enhanced, "batchSize", batchSize));
    }

    // ==================== Capability View ====================

    /** Get a single capability view by code (command code or nq:query_code) */
    @GetMapping("/capabilities/{code}")
    public ApiResponse<CapabilityView> getCapability(@PathVariable String code) {
        Long tenantId = MetaContext.getCurrentTenantId();
        CapabilityView view = capabilityViewService.getCapability(tenantId, code);
        if (view == null) {
            return ApiResponse.error("Capability not found: " + code);
        }
        return ApiResponse.success(view);
    }

    /** List capabilities by model code, with optional type filter (COMMAND, QUERY, AUTOMATION, WORKFLOW) */
    @GetMapping("/capabilities")
    public ApiResponse<List<CapabilityView>> listCapabilities(
            @RequestParam(required = false) String modelCode,
            @RequestParam(required = false) String type,
            @RequestParam(defaultValue = "50") int limit,
            @RequestParam(defaultValue = "0") int offset) {
        Long tenantId = MetaContext.getCurrentTenantId();
        if (modelCode != null && !modelCode.isBlank()) {
            return ApiResponse.success(capabilityViewService.listByModel(tenantId, modelCode));
        }
        return ApiResponse.success(capabilityViewService.listAll(tenantId, limit, offset, type));
    }

    // ==================== Capability Evaluation ====================

    /** Auto-generate evaluation cases from published capabilities */
    @GetMapping("/eval/generate-cases")
    public ApiResponse<List<CapabilityEvalCase>> generateEvalCases(
            @RequestParam(required = false) String modelCode,
            @RequestParam(defaultValue = "20") int maxCases) {
        Long tenantId = MetaContext.getCurrentTenantId();
        return ApiResponse.success(evalService.generateEvalCases(tenantId, modelCode, maxCases));
    }

    /** Run evaluation: generate cases and test tool selection accuracy */
    @PostMapping("/eval/run")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    public ApiResponse<Map<String, Object>> runEval(
            @RequestParam(required = false) String modelCode,
            @RequestParam(defaultValue = "20") int maxCases) {
        Long tenantId = MetaContext.getCurrentTenantId();
        var cases = evalService.generateEvalCases(tenantId, modelCode, maxCases);
        return ApiResponse.success(evalService.evaluateToolSelection(tenantId, cases));
    }

    /**
     * L4 online-eval snapshot: sample recent production turns for the current tenant,
     * grade each with the configured quality judge, and return the aggregate quality
     * summary (healthy/fail/cost-flagged rates, avg score, unhealthy turns). Read-only;
     * backs the agent quality dashboard. The scheduled loop that emits degradation alerts
     * lives in {@link com.auraboot.framework.agent.eval.ScheduledOnlineEvalJob}.
     */
    @GetMapping("/eval/online")
    public ApiResponse<AgentOnlineEvalService.OnlineEvalSummary> onlineEvalSnapshot(
            @RequestParam(defaultValue = "24") int sinceHours,
            @RequestParam(defaultValue = "200") int maxRuns) {
        Long tenantId = MetaContext.getCurrentTenantId();
        return ApiResponse.success(onlineEvalService.sampleAndJudge(tenantId, sinceHours, maxRuns));
    }

    // ==================== Agent Collaboration ====================

    /** Delegate a sub-task to another agent */
    @PostMapping("/collaborate/delegate")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    @SuppressWarnings("unchecked")
    public ApiResponse<Map<String, String>> delegateTask(@RequestBody Map<String, Object> body) {
        Long tenantId = MetaContext.getCurrentTenantId();
        String parentTaskPid = (String) body.get("parentTaskPid");
        String parentRunPid = (String) body.get("parentRunPid");
        String targetAgentCode = (String) body.get("targetAgentCode");
        String title = (String) body.get("title");
        String description = (String) body.get("description");
        Map<String, Object> inputData = (Map<String, Object>) body.get("inputData");

        if (parentTaskPid == null || targetAgentCode == null || title == null) {
            return ApiResponse.error("parentTaskPid, targetAgentCode, and title are required");
        }

        String childPid = collaborationService.delegateTask(
                tenantId, parentTaskPid, parentRunPid, targetAgentCode, title, description, inputData);
        return ApiResponse.success(Map.of("childTaskPid", childPid, "targetAgent", targetAgentCode));
    }

    /** Check delegation status for a parent task */
    @GetMapping("/collaborate/{parentTaskPid}/status")
    public ApiResponse<Map<String, Object>> checkDelegation(@PathVariable String parentTaskPid) {
        Long tenantId = MetaContext.getCurrentTenantId();
        return ApiResponse.success(collaborationService.checkDelegationComplete(tenantId, parentTaskPid));
    }

    /** Aggregate results from child tasks */
    @GetMapping("/collaborate/{parentTaskPid}/results")
    public ApiResponse<Map<String, Object>> aggregateResults(@PathVariable String parentTaskPid) {
        Long tenantId = MetaContext.getCurrentTenantId();
        return ApiResponse.success(collaborationService.aggregateChildResults(tenantId, parentTaskPid));
    }

    /** Broadcast the same task to multiple agents in parallel and collect all results */
    @PostMapping("/collaborate/broadcast")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    @SuppressWarnings("unchecked")
    public ApiResponse<Map<String, Object>> broadcastTask(@RequestBody Map<String, Object> request) {
        Long tenantId = MetaContext.getCurrentTenantId();
        String parentTaskPid = (String) request.get("parentTaskPid");
        List<String> agentCodes = (List<String>) request.get("agentCodes");
        String taskDescription = (String) request.get("taskDescription");
        Map<String, Object> input = (Map<String, Object>) request.getOrDefault("input", Map.of());
        int timeoutSeconds = ((Number) request.getOrDefault("timeoutSeconds", 300)).intValue();
        if (parentTaskPid == null || agentCodes == null || taskDescription == null) {
            return ApiResponse.error("parentTaskPid, agentCodes, and taskDescription are required");
        }
        Map<String, Object> result = collaborationService.broadcastTask(
                tenantId, parentTaskPid, agentCodes, taskDescription, input, timeoutSeconds);
        return ApiResponse.success(result);
    }

    /** Score broadcast results and return the best-performing agent result */
    @GetMapping("/collaborate/{parentTaskPid}/score")
    public ApiResponse<Map<String, Object>> scoreBroadcastResults(@PathVariable String parentTaskPid) {
        Long tenantId = MetaContext.getCurrentTenantId();
        Map<String, Object> result = collaborationService.scoreBroadcastResults(tenantId, parentTaskPid);
        return ApiResponse.success(result);
    }

    /** Execute a serial pipeline where each agent's output feeds the next agent's input */
    @PostMapping("/collaborate/pipeline")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    @SuppressWarnings("unchecked")
    public ApiResponse<Map<String, Object>> pipelineTask(@RequestBody Map<String, Object> request) {
        Long tenantId = MetaContext.getCurrentTenantId();
        String parentTaskPid = (String) request.get("parentTaskPid");
        List<Map<String, Object>> steps = (List<Map<String, Object>>) request.get("steps");
        Map<String, Object> initialInput = (Map<String, Object>) request.getOrDefault("initialInput", Map.of());
        if (parentTaskPid == null || steps == null || steps.isEmpty()) {
            return ApiResponse.error("parentTaskPid and steps are required");
        }
        Map<String, Object> result = collaborationService.pipelineTask(
                tenantId, parentTaskPid, steps, initialInput);
        return ApiResponse.success(result);
    }

    // ==================== Skills ====================

    /** List active skills */
    @GetMapping("/skills")
    public ApiResponse<List<Map<String, Object>>> listSkills(
            @RequestParam(required = false) String category,
            @RequestParam(required = false) String level) {
        Long tenantId = MetaContext.getCurrentTenantId();
        return ApiResponse.success(skillService.listSkills(tenantId, category, level));
    }

    private Object parseSkillInputSchema(Object raw) {
        String text = com.auraboot.framework.agent.util.JsonbColumns.toJsonText(raw, objectMapper);
        if (text == null) return null;
        try { return objectMapper.readTree(text); }
        catch (com.fasterxml.jackson.core.JsonProcessingException e) { throw new IllegalStateException("Invalid skill input contract", e); }
    }

    /** Effective input contract only; no prompt or provider configuration is exposed to trial runners. */
    @GetMapping("/skills/{skillCode}/trial-definition")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    public ApiResponse<Map<String, Object>> skillTrialDefinition(@PathVariable String skillCode) {
        Map<String, Object> skill = skillService.loadSkill(MetaContext.getCurrentTenantId(), skillCode);
        if (skill == null) return ApiResponse.success(Map.of("available", false));
        Map<String, Object> definition = new LinkedHashMap<>();
        definition.put("available", true);
        definition.put("definitionHash", skillService.definitionHash(skill));
        definition.put("inputSchema", parseSkillInputSchema(skill.get("skill_input_schema")));
        definition.put("executionMode", skill.get("execution_mode"));
        definition.put("versionPid", skill.get("skill_version_pid"));
        definition.put("versionHash", skill.get("skill_version_hash"));
        return ApiResponse.success(definition);
    }

    /** Resolve a skill into its tool definitions */
    @GetMapping("/skills/{skillCode}/tools")
    public ApiResponse<List<AgentToolDefinition>> resolveSkillTools(@PathVariable String skillCode) {
        Long tenantId = MetaContext.getCurrentTenantId();
        return ApiResponse.success(skillService.resolveSkillTools(tenantId, skillCode));
    }

    /**
     * Execute a skill through the {@link SkillEngine} — actually runs its tools per the skill's
     * execution_mode (template / sequential / orchestration / dsl_dispatch) and returns the real
     * {@link SkillResult}, not a plan. An LLM provider is resolved (request override → tenant
     * default) so orchestration-mode skills truly run rather than silently degrading to sequential.
     *
     * <p>Body: {@code {"input": {...params}, "userMessage": "...", "provider": "qianwen"}} — all optional.
     */
    @PostMapping("/skills/{skillCode}/execute")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    @SuppressWarnings("unchecked")
    public ApiResponse<SkillResult> executeSkill(
            @PathVariable String skillCode,
            @RequestBody(required = false) Map<String, Object> body) {
        Long tenantId = MetaContext.getCurrentTenantId();
        Map<String, Object> input = body != null ? (Map<String, Object>) body.get("input") : null;
        String userMessage = body != null ? (String) body.get("userMessage") : null;
        String providerCode = body != null ? (String) body.get("provider") : null;

        SkillInput skillInput = new SkillInput();
        skillInput.setParameters(input != null ? input : Map.of());
        skillInput.setUserMessage(userMessage);

        // Resolve a provider so orchestration-mode skills run for real. SkillEngine falls back to
        // sequential when provider is null — a silent degradation we avoid by resolving the tenant
        // default here (null only when the tenant has no LLM configured, in which case that fallback
        // is the honest behaviour).
        LlmProviderFactory.ProviderResolution resolution = providerFactory.resolveProvider(tenantId, providerCode);
        LlmProvider provider = resolution != null ? resolution.getProvider() : null;
        LlmProviderFactory.ProviderConfig config = resolution != null ? resolution.getConfig() : null;

        String runPid = UniqueIdGenerator.generate();
        String expectedHash = body != null && body.get("expectedDefinitionHash") instanceof String hash ? hash : null;
        SkillResult result = skillEngine.execute(tenantId, runPid, skillCode, skillInput, null, provider, config, expectedHash);
        return ApiResponse.success(result);
    }

    /** Sync auto-generated skills from DSL model definitions */
    @PostMapping("/skills/sync")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    public ApiResponse<Map<String, Object>> syncSkills() {
        Long tenantId = MetaContext.getCurrentTenantId();
        var result = skillAutoGenerator.syncSkills(tenantId);
        return ApiResponse.success(Map.of(
                "created", result.created(),
                "updated", result.updated(),
                "skipped", result.skipped()));
    }

    /** Get skill contract (four-contract fields) */
    @GetMapping("/skills/{skillCode}/contract")
    public ApiResponse<Map<String, Object>> getSkillContract(@PathVariable String skillCode) {
        Long tenantId = MetaContext.getCurrentTenantId();
        Map<String, Object> contract = skillService.loadSkillContract(tenantId, skillCode);
        if (contract == null) return ApiResponse.error("Skill not found: " + skillCode);
        return ApiResponse.success(contract);
    }

    // ==================== Agent-Workflow Bridge ====================

    /** Delegate a BPM task to an Agent */
    @PostMapping("/workflow/delegate-to-agent")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    @SuppressWarnings("unchecked")
    public ApiResponse<Map<String, Object>> bpmDelegateToAgent(@RequestBody Map<String, Object> body) {
        Long tenantId = MetaContext.getCurrentTenantId();
        String processInstanceId = (String) body.get("processInstanceId");
        String activityId = (String) body.get("activityId");
        String agentCode = (String) body.get("agentCode");
        String title = (String) body.get("title");
        String description = (String) body.get("description");
        Map<String, Object> contextData = (Map<String, Object>) body.get("contextData");

        if (agentCode == null || title == null) {
            return ApiResponse.error("agentCode and title are required");
        }

        String taskPid = workflowBridge.delegateToAgent(
                tenantId, processInstanceId, activityId, agentCode, title, description, contextData);
        return ApiResponse.success(Map.of("taskPid", taskPid, "agentCode", agentCode));
    }

    /** Poll agent task status (for workflow to check) */
    @GetMapping("/workflow/agent-task/{taskPid}/status")
    public ApiResponse<Map<String, Object>> pollAgentTask(@PathVariable String taskPid) {
        Long tenantId = MetaContext.getCurrentTenantId();
        return ApiResponse.success(workflowBridge.pollAgentTaskStatus(tenantId, taskPid));
    }

    /** Start a workflow from an Agent */
    @PostMapping("/workflow/start")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    @SuppressWarnings("unchecked")
    public ApiResponse<Map<String, Object>> agentStartBpm(@RequestBody Map<String, Object> body) {
        Long tenantId = MetaContext.getCurrentTenantId();
        String runPid = (String) body.get("runPid");
        String processCode = (String) body.get("processCode");
        Map<String, Object> initiatorData = (Map<String, Object>) body.get("initiatorData");

        if (processCode == null) {
            return ApiResponse.error("processCode is required");
        }

        return ApiResponse.success(workflowBridge.startWorkflow(tenantId, runPid, processCode, initiatorData));
    }

    /** Poll workflow status from Agent */
    @GetMapping("/workflow/{instancePid}/status")
    public ApiResponse<Map<String, Object>> pollBpmProcess(@PathVariable String instancePid) {
        Long tenantId = MetaContext.getCurrentTenantId();
        return ApiResponse.success(workflowBridge.pollWorkflowStatus(tenantId, instancePid));
    }

    // ==================== Sandbox & Contract ====================

    /** Execute a tool in a sandbox transaction that is always rolled back — real validation, no DB changes */
    @PostMapping("/tools/sandbox-run")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    @SuppressWarnings("unchecked")
    public ApiResponse<Map<String, Object>> sandboxRun(@RequestBody Map<String, Object> request) {
        Long tenantId = MetaContext.getCurrentTenantId();
        String toolCode = (String) request.get("toolCode");
        Map<String, Object> input = (Map<String, Object>) request.getOrDefault("input", Map.of());
        if (toolCode == null) {
            return ApiResponse.error("toolCode is required");
        }
        Map<String, Object> result = dryRunService.sandboxRun(tenantId, toolCode, input);
        return ApiResponse.success(result);
    }

    /** Manually trigger capability sync to ab_capability table for the current tenant */
    @PostMapping("/capabilities/sync")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    public ApiResponse<Map<String, Object>> syncCapabilities() {
        Long tenantId = MetaContext.getCurrentTenantId();
        capabilityViewService.syncCapabilities(tenantId);
        return ApiResponse.success(Map.of("status", "sync_triggered", "tenantId", tenantId));
    }

    /** Derive agent contracts scoped to a specific model code */
    @PostMapping("/tools/derive-contracts/{modelCode}")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    public ApiResponse<Map<String, Object>> deriveContractsForModel(@PathVariable String modelCode) {
        Long tenantId = MetaContext.getCurrentTenantId();
        int count = contractDeriver.deriveForModel(tenantId, modelCode);
        return ApiResponse.success(Map.of("derived", count, "modelCode", modelCode));
    }

    // ==================== G1: Self-Improvement ====================

    /**
     * Extract LESSON memories from a FAILED run.
     *
     * <p>POST /api/agent/self-improve/{runPid}?agentCode=xxx
     * Returns {"lessonsExtracted": 0|1}.
     */
    @PostMapping("/self-improve/{runPid}")
    @RequirePermission(MetaPermission.ACP_RUNTIME_MANAGE)
    public ApiResponse<Map<String, Object>> extractLessons(
            @PathVariable String runPid,
            @RequestParam String agentCode) {
        Long tenantId = MetaContext.getCurrentTenantId();
        int extracted = selfImprovementService.extractLessonsFromFailedRun(tenantId, agentCode, runPid);
        return ApiResponse.success(Map.of("lessonsExtracted", extracted, "runPid", runPid, "agentCode", agentCode));
    }

    /**
     * Get success-rate and lesson-count stats for an agent.
     *
     * <p>GET /api/agent/stats/improvement?agentCode=xxx
     */
    @GetMapping("/stats/improvement")
    public ApiResponse<Map<String, Object>> getImprovementStats(@RequestParam String agentCode) {
        Long tenantId = MetaContext.getCurrentTenantId();
        return ApiResponse.success(selfImprovementService.getImprovementStats(tenantId, agentCode));
    }

    // ==================== G3: Cost Reporting ====================

    /**
     * Aggregate total cost and run counts per agent.
     *
     * <p>GET /api/agent/stats/cost-by-agent
     */
    @GetMapping("/stats/cost-by-agent")
    public ApiResponse<List<Map<String, Object>>> getCostByAgent() {
        Long tenantId = MetaContext.getCurrentTenantId();
        return ApiResponse.success(costReportService.getCostByAgent(tenantId));
    }

    /**
     * Aggregate daily cost for the last N days.
     *
     * <p>GET /api/agent/stats/cost-by-day?days=30
     */
    @GetMapping("/stats/cost-by-day")
    public ApiResponse<List<Map<String, Object>>> getCostByDay(
            @RequestParam(defaultValue = "30") int days) {
        Long tenantId = MetaContext.getCurrentTenantId();
        return ApiResponse.success(costReportService.getCostByDay(tenantId, days));
    }

    /**
     * High-level tenant cost summary (totals across all agents).
     *
     * <p>GET /api/agent/stats/cost-summary
     */
    @GetMapping("/stats/cost-summary")
    public ApiResponse<Map<String, Object>> getCostSummary() {
        Long tenantId = MetaContext.getCurrentTenantId();
        return ApiResponse.success(costReportService.getTenantCostSummary(tenantId));
    }

    // ==================== ActionEngine ====================

    /**
     * Query Actions by Run ID.
     * GET /api/agent/actions?runId={runId}
     */
    @GetMapping("/actions")
    public ApiResponse<List<Map<String, Object>>> getActions(
            @RequestParam(required = false) String runId,
            @RequestParam(required = false) String targetModel,
            @RequestParam(required = false, defaultValue = "7") int days) {
        Long tenantId = MetaContext.getCurrentTenantId();
        return ApiResponse.success(runtimeDataService.listActions(tenantId, runId, targetModel, days));
    }

    /**
     * Get a single Action by PID.
     * GET /api/agent/actions/{pid}
     */
    @GetMapping("/actions/{pid}")
    public ApiResponse<Map<String, Object>> getAction(@PathVariable String pid) {
        Long tenantId = MetaContext.getCurrentTenantId();
        List<Map<String, Object>> rows = runtimeDataService.findAction(tenantId, pid);
        if (rows.isEmpty()) {
            return ApiResponse.error("Action not found: " + pid);
        }
        return ApiResponse.success(rows.get(0));
    }
}
