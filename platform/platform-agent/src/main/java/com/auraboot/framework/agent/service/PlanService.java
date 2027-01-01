package com.auraboot.framework.agent.service;

import com.auraboot.framework.agent.dto.AgentPlanStep;
import com.auraboot.framework.agent.dto.AgentToolDefinition;
import com.auraboot.framework.agent.dto.LlmChatRequest;
import com.auraboot.framework.agent.dto.LlmChatResponse;
import com.auraboot.framework.agent.provider.LlmProvider;
import com.auraboot.framework.agent.provider.LlmProviderFactory;
import com.auraboot.framework.agent.provider.StubLlmProvider;
import com.auraboot.framework.agent.runtime.LlmResponseGuard;
import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.stereotype.Service;

import java.time.LocalDateTime;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;

@Slf4j
@Service
@RequiredArgsConstructor
public class PlanService {

    private final DynamicDataMapper dynamicDataMapper;
    private final ObjectMapper objectMapper;
    private final AgentApprovalGateService approvalGate;

    /**
     * Generate an execution plan via LLM.
     */
    List<AgentPlanStep> generatePlan(LlmProvider provider, LlmProviderFactory.ProviderConfig config,
                                      String model, String systemPrompt, String userMessage,
                                      List<AgentToolDefinition> tools) {
        if (config != null && StubLlmProvider.PROVIDER_CODE.equals(config.getProviderCode())) {
            return List.of(new AgentPlanStep(0, "Execute task directly"));
        }
        String toolCatalog = buildToolCatalog(tools);
        String planningPrompt = systemPrompt + "\n\n## Planning Phase\n"
                + "You are in PLANNING mode. Analyze the task and create a step-by-step execution plan.\n"
                + "Respond with a JSON array of steps. Each step has:\n"
                + "- \"description\": what this step does (concise)\n"
                + "- \"toolCode\": which tool to use (from available tools), or null for reasoning-only steps\n"
                + "- \"requiresApproval\": true only for reasoning-only checkpoints that need human sign-off;\n"
                + "  tool-specific approval is enforced separately at execution time, "
                + "so ordinary tool steps should use false\n\n"
                + "Tool selection rules:\n"
                + "- Use toolCode values exactly as listed. Never invent, translate, or rewrite tool codes.\n"
                + "- Prefer purpose-built DSL/query/custom tools when one matches the task.\n"
                + "- Use platform.execute_sql only when no listed DSL/query/custom tool can satisfy the task.\n\n"
                + "Tool catalog:\n" + toolCatalog + "\n"
                + "Respond ONLY with the JSON array. Example:\n"
                + "[{\"description\":\"Search for data\","
                + "\"toolCode\":\"nq_active_projects\",\"requiresApproval\":false}]\n"
                + "If the task is simple enough for one step, return a single-element array.";

        LlmChatRequest planReq = LlmChatRequest.builder()
                .model(model)
                .systemPrompt(planningPrompt)
                .messages(List.of(LlmChatRequest.Message.builder().role("user").content(userMessage).build()))
                .maxTokens(2000)
                .build();

        try {
            LlmChatResponse planResp = LlmResponseGuard.requireCompleteContent(
                    provider.chat(planReq, config.getApiKey(), config.getBaseUrl()),
                    "plan generation");
            String content = planResp.getContent().stream()
                    .filter(b -> "text".equals(b.getType()))
                    .map(LlmChatResponse.ContentBlock::getText)
                    .collect(Collectors.joining());

            String jsonStr = extractJsonArray(content);
            if (jsonStr != null) {
                List<Map<String, Object>> rawSteps = objectMapper.readValue(jsonStr, new TypeReference<>() {});
                List<AgentPlanStep> steps = new ArrayList<>();
                for (int i = 0; i < rawSteps.size(); i++) {
                    Map<String, Object> raw = rawSteps.get(i);
                    AgentPlanStep step = new AgentPlanStep(i, (String) raw.get("description"));
                    step.setToolCode((String) raw.get("toolCode"));
                    step.setRequiresApproval(Boolean.TRUE.equals(raw.get("requiresApproval")));
                    steps.add(step);
                }
                if (!steps.isEmpty()) {
                    return steps;
                }
            }
        } catch (Exception e) {
            throw new IllegalStateException("Plan generation failed: " + e.getMessage(), e);
        }
        throw new IllegalStateException("Plan generation failed: provider did not return a valid JSON plan");
    }

    private String buildToolCatalog(List<AgentToolDefinition> tools) {
        if (tools == null || tools.isEmpty()) {
            return "- (none)\n";
        }
        StringBuilder sb = new StringBuilder(tools.size() * 128);
        for (AgentToolDefinition tool : tools) {
            appendToolCatalogEntry(sb, tool);
        }
        return sb.toString();
    }

    private void appendToolCatalogEntry(StringBuilder sb, AgentToolDefinition tool) {
        if (tool == null || tool.getName() == null || tool.getName().isBlank()) {
            return;
        }
        sb.append("- ").append(tool.getName());
        List<String> metadata = toolMetadata(tool);
        if (!metadata.isEmpty()) {
            sb.append(" (").append(String.join(", ", metadata)).append(')');
        }
        String description = oneLine(tool.getDescription());
        if (description != null) {
            sb.append("\n  description: ").append(description);
        }
        sb.append('\n');
    }

    private List<String> toolMetadata(AgentToolDefinition tool) {
        List<String> metadata = new ArrayList<>();
        if (tool.getToolType() != null && !tool.getToolType().isBlank()) {
            metadata.add("type: " + tool.getToolType());
        }
        if (tool.getRiskLevel() != null && !tool.getRiskLevel().isBlank()) {
            metadata.add("risk: " + tool.getRiskLevel());
        }
        if (tool.isRequiresApproval()) {
            metadata.add("approval: required");
        } else if (tool.isRequiresConfirmation()) {
            metadata.add("confirmation: required");
        }
        return metadata;
    }

    private String oneLine(String value) {
        if (value == null || value.isBlank()) {
            return null;
        }
        return value.replaceAll("\\s+", " ").trim();
    }

    /**
     * Validate a generated plan before execution.
     * - Check all toolCodes exist in loaded tools
     * - Check for high-risk steps that need plan-level approval
     * - Reject plans with hallucinated tool codes
     */
    void validatePlan(List<AgentPlanStep> plan, List<AgentToolDefinition> tools, String runPid) {
        Set<String> validToolCodes = tools.stream()
                .map(AgentToolDefinition::getName)
                .collect(Collectors.toSet());

        int invalidCount = 0;
        boolean hasHighRisk = false;

        for (AgentPlanStep step : plan) {
            String toolCode = step.getToolCode();
            boolean requestedPlanApproval = step.isRequiresApproval();
            if (toolCode != null && !toolCode.isBlank() && !validToolCodes.contains(toolCode)) {
                log.warn("Plan validation: step {} references non-existent tool '{}', clearing",
                        step.getStepIndex(), toolCode);
                step.setRequiredOperation("tool");
                step.setToolCode(null); // Require evidence from an available alternative
                invalidCount++;
                toolCode = null;
            }

            // Approval is enforced at tool execution time. Do not let the plan layer introduce
            // non-deterministic extra approval gates for ordinary steps.
            step.setRequiresApproval(false);

            if (requestedPlanApproval) {
                if (toolCode != null) {
                    log.info("Plan step {} requested approval for tool '{}'; deferring to tool-level approval",
                            step.getStepIndex(), toolCode);
                } else {
                    log.info("Plan step {} requested plan-level approval without a tool; "
                                    + "ignoring to keep runtime deterministic",
                            step.getStepIndex());
                }
            }

            if (toolCode != null) {
                final String validatedToolCode = toolCode;
                tools.stream()
                        .filter(t -> t.getName().equals(validatedToolCode))
                        .findFirst()
                        .ifPresent(t -> {
                            if ("high".equals(t.getRiskLevel())) {
                                log.info("Plan step {} uses high-risk tool '{}'; "
                                                + "approval will be enforced at tool execution time",
                                        step.getStepIndex(), validatedToolCode);
                            }
                        });
            }
        }

        if (invalidCount > 0) {
            log.info("Plan validation: {} hallucinated tool codes cleared for run {}", invalidCount, runPid);
        }

        // Check if any step has HIGH risk → mark for plan-level warning
        for (AgentPlanStep step : plan) {
            if (step.isRequiresApproval()) {
                hasHighRisk = true;
                break;
            }
        }

        if (hasHighRisk) {
            log.info("Plan contains high-risk steps requiring approval for run {}", runPid);
        }
    }

    /**
     * Save plan to ab_agent_run.execution_plan.
     */
    void persistPlan(Long tenantId, String runPid, List<AgentPlanStep> plan, int currentStep) {
        try {
            String planJson = objectMapper.writeValueAsString(plan);
            Map<String, Object> data = new HashMap<>();
            data.put("execution_plan", planJson);
            data.put("current_step", currentStep);
            data.put("updated_at", LocalDateTime.now());
            int updated = dynamicDataMapper.updateWithJsonb("ab_agent_run", data,
                    Map.of("tenant_id", tenantId, "pid", runPid, "run_status", "running"),
                    Set.of("execution_plan"));
            if (updated <= 0) {
                throw new IllegalStateException(
                        "Plan persistence failed for runPid=" + runPid + ": run row was not updated");
            }
        } catch (IllegalStateException e) {
            throw e;
        } catch (Exception e) {
            throw new IllegalStateException("Plan persistence failed for runPid=" + runPid, e);
        }
    }

    /**
     * Load plan from a previous run.
     */
    List<AgentPlanStep> loadPlanFromRun(String runPid) {
        try {
            String sql = "SELECT execution_plan FROM ab_agent_run WHERE pid = #{params.runPid}";
            List<Map<String, Object>> rows = dynamicDataMapper.selectByQuery(sql, Map.of("runPid", runPid));
            if (rows.isEmpty()) {
                throw new IllegalStateException("Plan load failed for runPid=" + runPid + ": run row not found");
            }
            Object raw = rows.get(0).get("execution_plan");
            // A JSONB column read via the generic query comes back as a driver
            // PGobject (no entity type-handler applies). Mirror the canonical
            // pattern in StepLoopService.parseExecutionConfig: PGobject.toString()
            // yields the JSON text — whereas objectMapper.writeValueAsString(raw)
            // would serialize the PGobject *wrapper* ({"type":"jsonb","value":..})
            // and break deserialization. A Map/List means a handler already parsed it.
            String planJson;
            if (raw instanceof String s) {
                planJson = s;
            } else if (raw == null) {
                planJson = null;
            } else if (raw instanceof Map || raw instanceof List) {
                planJson = objectMapper.writeValueAsString(raw);
            } else {
                planJson = raw.toString();
            }
            if (planJson == null || planJson.isBlank()) {
                throw new IllegalStateException("Plan load failed for runPid=" + runPid + ": execution_plan is empty");
            }
            List<AgentPlanStep> plan = objectMapper.readValue(planJson, new TypeReference<>() {});
            if (plan == null || plan.isEmpty()) {
                throw new IllegalStateException("Plan load failed for runPid=" + runPid + ": execution_plan is empty");
            }
            return plan;
        } catch (IllegalStateException e) {
            throw e;
        } catch (Exception e) {
            throw new IllegalStateException("Plan load failed for runPid=" + runPid, e);
        }
    }

    /**
     * Find first pending step for resume.
     */
    int findFirstPendingStep(List<AgentPlanStep> plan) {
        for (int i = 0; i < plan.size(); i++) {
            if (!plan.get(i).isTerminal()) {
                return i;
            }
        }
        return plan.size();
    }

    /**
     * Parse JSON array from LLM output (handles markdown code blocks).
     */
    String extractJsonArray(String text) {
        if (text == null) {
            return null;
        }
        int codeStart = text.indexOf("```json");
        if (codeStart >= 0) {
            int jsonStart = text.indexOf('[', codeStart);
            int jsonEnd = text.lastIndexOf(']');
            if (jsonStart >= 0 && jsonEnd > jsonStart) {
                return text.substring(jsonStart, jsonEnd + 1);
            }
        }
        int start = text.indexOf('[');
        int end = text.lastIndexOf(']');
        if (start >= 0 && end > start) {
            return text.substring(start, end + 1);
        }
        return null;
    }

    /**
     * Safe JSON parsing — returns null on failure.
     */
    @SuppressWarnings("unchecked")
    Map<String, Object> parseJsonSafe(String json) {
        if (json == null || json.isBlank()) {
            return null;
        }
        try {
            return objectMapper.readValue(json, Map.class);
        } catch (Exception e) {
            return null;
        }
    }
}
