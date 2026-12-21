package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;

import com.auraboot.framework.plugin.extension.WorkflowCapability.WorkflowRequest;
import com.auraboot.framework.plugin.pf4j.WorkflowCapabilityRegistry;

import lombok.RequiredArgsConstructor;

import org.springframework.stereotype.Service;

import java.util.*;

/**
 * Only the plugin holds task authority. The entry owns the instance binding and final posting gate.
 */
@Service
@RequiredArgsConstructor
public class EntryWorkflow {
    private final WorkflowCapabilityRegistry registry;

    public record Binding(
            String key, String instance, String task, String decision, String comment) {}

    private Map<String, Object> call(String operation, Map<String, Object> payload) {
        var a = actor();
        require(registry.available(operation), 503, "ENTRY_WORKFLOW_UNAVAILABLE");
        try {
            return registry.execute(
                            operation, new WorkflowRequest(a.tenantId(), a.userId(), payload))
                    .payload();
        } catch (RuntimeException unavailable) {
            throw new Problem(409, "ENTRY_WORKFLOW_CONFLICT");
        }
    }

    boolean canExecute() {
        if (!registry.available("approval.access.v1")) return false;
        return Boolean.TRUE.equals(call("approval.access.v1", Map.of("action", "access", "input", Map.of())).get("execute"));
    }

    Binding start(String key, UUID entry, int revision, String pid, String period) {
        String business = "report_" + entry.toString().replace("-", "") + "_" + revision;
        var created =
                call(
                        "start",
                        Map.of(
                                "processDefinitionKey",
                                key,
                                "businessKey",
                                business,
                                "title",
                                "Report · " + period,
                                "variables",
                                Map.of(
                                        "reportPid",
                                        pid,
                                        "period",
                                        period,
                                        "entryRevision",
                                        revision)));
        Object id = created.get("processInstanceId");
        require(id instanceof String s && !s.isBlank(), 409, "ENTRY_WORKFLOW_CONFLICT");
        var binding = new Binding(key, (String) id, null, null, null);
        require("running".equals(status(binding)), 409, "ENTRY_WORKFLOW_INACTIVE");
        return binding;
    }

    private String status(Binding binding) {
        var state = call("process.status", Map.of("processInstanceId", binding.instance()));
        require(
                Boolean.TRUE.equals(state.get("found"))
                        && binding.instance().equals(state.get("instancePid"))
                        && binding.key().equals(state.get("processCode")),
                409,
                "ENTRY_WORKFLOW_CONFLICT");
        return Objects.toString(state.get("status"), "");
    }

    enum Phase {
        RUNNING,
        ENDED,
        UNKNOWN
    }

    // A terminal BPM status alone is not proof of a report approval.
    Phase phase(Binding binding) {
        try {
            return switch (status(binding)) {
                case "running" -> Phase.RUNNING;
                case "completed", "approved", "rejected", "terminated", "cancelled", "withdrawn" ->
                        Phase.ENDED;
                default -> Phase.UNKNOWN;
            };
        } catch (Problem unavailable) {
            return Phase.UNKNOWN;
        }
    }

    void recover(Binding binding) {
        require(phase(binding) == Phase.ENDED, 409, "ENTRY_WORKFLOW_NOT_ENDED");
    }

    void withdraw(Binding binding) {
        var state = status(binding);
        if ("running".equals(state)) {
            call(
                    "process.withdraw",
                    Map.of(
                            "processInstanceId",
                            binding.instance(),
                            "reason",
                            "Report submission withdrawn"));
            state = status(binding);
        }
        require(
                Set.of("terminated", "withdrawn", "cancelled", "rejected").contains(state),
                409,
                "ENTRY_WORKFLOW_INACTIVE");
    }

    Binding decide(Binding binding, String task, boolean approve, String comment) {
        String reason = Objects.toString(comment, "").strip();
        require(
                reason.length() <= 500 && (approve || !reason.isBlank()),
                422,
                "ENTRY_WORKFLOW_REASON");
        String state = status(binding);
        // An externally finished process cannot confer approval. A reviewer may return it for
        // correction.
        if (!approve
                && Set.of("completed", "terminated", "withdrawn", "cancelled", "rejected")
                        .contains(state)) {
            return new Binding(binding.key(), binding.instance(), null, "REJECTED", reason);
        }
        require("running".equals(state), 409, "ENTRY_WORKFLOW_INACTIVE");
        require(
                task != null && !task.isBlank() && task.length() <= 128,
                403,
                "ENTRY_WORKFLOW_TASK");
        var detail = call("task.approval-detail", Map.of("taskId", task));
        require(
                task.equals(detail.get("taskId"))
                        && binding.instance().equals(detail.get("processInstanceId")),
                403,
                "ENTRY_WORKFLOW_TASK");
        call(
                approve ? "task.approve" : "task.reject",
                Map.of("taskId", task, "comment", reason, "variables", Map.of()));
        var after = status(binding);
        boolean done = Set.of("completed", "approved").contains(after);
        require(
                approve
                        ? done || "running".equals(after)
                        : done || Set.of("terminated", "rejected").contains(after),
                409,
                "ENTRY_WORKFLOW_ROUTE");
        return new Binding(
                binding.key(),
                binding.instance(),
                task,
                approve ? (done ? "APPROVED" : "PENDING") : "REJECTED",
                reason);
    }
}
