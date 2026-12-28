package com.auraboot.framework.agent.service;

import com.auraboot.framework.agent.dto.AgentToolDefinition;
import com.auraboot.framework.agent.trace.TraceContext;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** Host-only boundary. Routing, principal and catalog originate in the admitted run. */
@Service
@Slf4j
@RequiredArgsConstructor
public class GovernedAgentTools {
    private final ToolLoopService toolLoopService;
    private final AgentApprovalGateService approvalGate;
    private final ObjectMapper objectMapper;

    /** Parallel callers check approvals in original request order after joining. */
    String executeBatchMember(Long tenantId, String runPid, String taskPid, String agentCode,
                              String name, Map<String, Object> input, List<AgentToolDefinition> tools, TraceContext trace) {
        return toolLoopService.executeToolCall(tenantId, runPid, taskPid, agentCode, name, input, tools, trace);
    }

    public String execute(Long tenantId, String runPid, String taskPid, String agentCode,
                          String name, Map<String, Object> input, List<AgentToolDefinition> tools, TraceContext trace) {
        String result = executeBatchMember(tenantId, runPid, taskPid, agentCode, name, input, tools, trace);
        checkApproval(result, name, input, tenantId, runPid, taskPid, tools);
        return result;
    }

    /** Only the host may resume from a trusted persisted checkpoint. */
    public String resume(Long tenantId, String runPid, String taskPid, String agentCode,
                         String name, Map<String, Object> input, List<AgentToolDefinition> tools,
                         TraceContext trace, String approvalPid, String previewToken) {
        String result = previewToken != null && !previewToken.isBlank()
                ? toolLoopService.confirmAuraBotSkill(tenantId, runPid, taskPid, agentCode,
                        name, input, tools, previewToken, trace)
                : toolLoopService.executeApprovedToolCall(tenantId, runPid, taskPid, agentCode,
                        name, input, tools, trace, approvalPid);
        checkApproval(result, name, input, tenantId, runPid, taskPid, tools);
        return result;
    }

    void checkApproval(String rawResult, String toolName, Map<String, Object> input,
                       Long tenantId, String runPid, String taskPid,
                       List<AgentToolDefinition> tools) {
        if (rawResult == null || rawResult.isBlank()) {
            return;
        }
        String trimmed = rawResult.trim();
        if (!trimmed.startsWith("{")) {
            return;
        }
        try {
            Map<String, Object> parsed = objectMapper.readValue(trimmed, new TypeReference<>() {});
            if (!Boolean.TRUE.equals(parsed.get("approvalRequired"))) {
                return;
            }
            String message = String.valueOf(parsed.getOrDefault("message",
                    parsed.getOrDefault("error", "Tool requires human approval.")));
            Object rawPid = parsed.get("approvalPid");
            String approvalPid = rawPid != null ? String.valueOf(rawPid) : null;
            String previewToken = parsed.get("previewToken") instanceof String token ? token : null;
            Map<String, Object> review = new LinkedHashMap<>();
            AgentToolDefinition definition = tools.stream().filter(t -> toolName != null && toolName.equals(t.getName())).findFirst().orElse(null);
            if ((approvalPid == null || approvalPid.isBlank()) && previewToken != null && !previewToken.isBlank()
                    && definition != null && "AURABOT_SKILL".equals(definition.getToolType()) && input != null) {
                // Convert the already validated preview to the existing durable approval ledger.
                // The grant binds the exact original input; the preview is consumed only on resume.
                approvalPid = approvalGate.checkAndRequestApproval(tenantId, runPid, taskPid, toolName,
                        "Review skill operation", input, true);
                if (approvalPid == null || approvalPid.isBlank()) {
                    throw new IllegalStateException("Skill preview requires a pending durable approval");
                }
                review.put("_aurabot_skill", true);
                review.put("skillName", parsed.getOrDefault("skillName", toolName));
                review.put("riskLevel", parsed.getOrDefault("riskLevel", "HIGH"));
                Map<String, Object> preview = new LinkedHashMap<>();
                if (parsed.get("preview") instanceof Map<?, ?> fields) {
                    fields.forEach((key, value) -> preview.put(String.valueOf(key), value));
                }
                preview.put("input", input);
                review.put("preview", preview);
            }
            if (approvalPid == null || approvalPid.isBlank()) throw new IllegalStateException(message);
            throw new AgentApprovalPendingException(approvalPid, message, toolName, input, previewToken, review);
        } catch (com.fasterxml.jackson.core.JsonProcessingException invalid) {
            log.debug("Tool result is not a JSON approval envelope");
        }
    }
}
