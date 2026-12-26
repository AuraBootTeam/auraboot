package com.auraboot.framework.agent.service;

import com.auraboot.framework.agent.dto.AgentPlanStep;
import com.auraboot.framework.agent.dto.AgentToolDefinition;
import com.auraboot.framework.agent.dto.BusinessIntentFrame;
import java.util.List;
import java.util.Set;

/** Use a single checkpoint for grounded reads and unambiguous low-risk writes. */
final class PlanningPolicy {
    private PlanningPolicy() {}

    static AgentPlanStep direct(BusinessIntentFrame frame, String qualityIssue,
                                List<AgentToolDefinition> tools, String request) {
        if (qualityIssue != null || frame == null || frame.getIntent() == null || tools.isEmpty()
                || request == null || request.length() > 1200
                || request.matches("(?isu).*(计划|步骤|审批|批量|预览|定时|流程|排程|plan|preview|bulk|batch|schedule|workflow).*")) {
            return null;
        }
        String intent = frame.getIntent();
        if ("read_only".equals(frame.getActionability()) && Set.of("query", "analyze").contains(intent)
                && tools.stream().allMatch(t -> "dsl_query".equals(t.getToolType()))) {
            var step = new AgentPlanStep(0, "Use the authorized queries to answer the task");
            step.setRequiredOperation("query");
            return step;
        }
        if (!Set.of("create", "update").contains(intent) || !"execute".equals(frame.getActionability())
                || tools.size() != 1 || frame.getObject() == null) return null;
        var tool = tools.get(0);
        if (!intent.equals(tool.getOperationKind()) || !frame.getObject().equals(tool.getModelCode())
                || !"dsl_command".equals(tool.getToolType()) || !"L1".equals(tool.getRiskLevel())
                || tool.isRequiresApproval() || tool.isRequiresConfirmation()) return null;
        if ("update".equals(intent) && !(frame.getScope() != null
                && frame.getScope().get("recordPids") instanceof List<?> pids && pids.size() == 1)) return null;
        var step = new AgentPlanStep(0, "Execute the requested single-record operation");
        step.setToolCode(tool.getName());
        return step;
    }
}
