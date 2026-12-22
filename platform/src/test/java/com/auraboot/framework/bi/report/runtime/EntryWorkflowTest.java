package com.auraboot.framework.bi.report.runtime;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.plugin.extension.WorkflowCapability.WorkflowResult;
import com.auraboot.framework.plugin.pf4j.WorkflowCapabilityRegistry;

import org.junit.jupiter.api.Test;

import java.util.*;

class EntryWorkflowTest {
    private final WorkflowCapabilityRegistry registry = mock(WorkflowCapabilityRegistry.class);
    private final EntryWorkflow workflow = new EntryWorkflow(registry);
    private final EntryWorkflow.Binding flow =
            new EntryWorkflow.Binding("review", "instance", null, null, null);

    private WorkflowResult status(String state) {
        return new WorkflowResult(
                Map.of(
                        "found",
                        true,
                        "instancePid",
                        "instance",
                        "processCode",
                        "review",
                        "status",
                        state));
    }

    private void run(Runnable test) {
        when(registry.available(anyString())).thenReturn(true);
        MetaContext.runWithSnapshot(
                new MetaContext.Snapshot(1L, 1L, "one", "user", Set.of(), 1L, 1L, null, null),
                test);
    }

    private void detail(String instance) {
        when(registry.execute(eq("task.approval-detail"), any()))
                .thenReturn(
                        new WorkflowResult(
                                Map.of("taskId", "task", "processInstanceId", instance)));
    }

    @Test
    void requireAssignedInstanceAndExplicitAction() {
        run(
                () -> {
                    when(registry.execute(eq("process.status"), any()))
                            .thenReturn(status("running"));
                    detail("different");
                    assertThrows(
                            RunProtocol.Problem.class,
                            () -> workflow.decide(flow, "task", true, ""));
                    assertThrows(
                            RunProtocol.Problem.class, () -> workflow.decide(flow, null, true, ""));
                    assertThrows(
                            RunProtocol.Problem.class,
                            () -> workflow.decide(flow, "task", false, " "));
                    verify(registry, never()).execute(eq("task.approve"), any());
                    verify(registry, never()).execute(eq("task.reject"), any());
                });
    }

    @Test
    void completionAloneNeverApproves() {
        run(
                () -> {
                    when(registry.execute(eq("process.status"), any()))
                            .thenReturn(status("completed"));
                    assertThrows(
                            RunProtocol.Problem.class,
                            () -> workflow.decide(flow, "task", true, ""));
                    assertEquals(
                            "REJECTED", workflow.decide(flow, null, false, "revise").decision());
                });
    }

    @Test
    void intermediateApprovalWaitsAndFinalDecisionControlsPosting() {
        run(
                () -> {
                    detail("instance");
                    when(registry.execute(eq("task.approve"), any()))
                            .thenReturn(WorkflowResult.empty());
                    when(registry.execute(eq("task.reject"), any()))
                            .thenReturn(WorkflowResult.empty());
                    when(registry.execute(eq("process.status"), any()))
                            .thenReturn(
                                    status("running"),
                                    status("running"),
                                    status("running"),
                                    status("completed"),
                                    status("running"),
                                    status("completed"));
                    assertEquals("PENDING", workflow.decide(flow, "task", true, "").decision());
                    assertEquals("APPROVED", workflow.decide(flow, "task", true, "").decision());
                    assertEquals(
                            "REJECTED", workflow.decide(flow, "task", false, "revise").decision());
                });
    }

    @Test
    void unavailableProviderAndUnconfirmedWithdrawalFailClosed() {
        run(
                () -> {
                    when(registry.available("start")).thenReturn(false);
                    assertEquals(
                            503,
                            assertThrows(
                                            RunProtocol.Problem.class,
                                            () ->
                                                    workflow.start(
                                                            "review",
                                                            UUID.randomUUID(),
                                                            1,
                                                            "report",
                                                            "2026-12"))
                                    .status);
                    when(registry.execute(eq("process.withdraw"), any()))
                            .thenReturn(WorkflowResult.empty());
                    when(registry.execute(eq("process.status"), any()))
                            .thenReturn(
                                    status("running"),
                                    status("running"),
                                    status("running"),
                                    status("withdrawn"));
                    assertThrows(RunProtocol.Problem.class, () -> workflow.withdraw(flow));
                    workflow.withdraw(flow);
                });
    }

    @Test
    void recoverOnlyWithConfirmedTerminalInstanceAndNeverApprove() {
        run(
                () -> {
                    for (var state :
                            List.of(
                                    "completed",
                                    "approved",
                                    "withdrawn",
                                    "cancelled",
                                    "rejected",
                                    "terminated")) {
                        when(registry.execute(eq("process.status"), any()))
                                .thenReturn(status(state));
                        assertEquals(EntryWorkflow.Phase.ENDED, workflow.phase(flow));
                        workflow.recover(flow);
                    }
                    for (var state : List.of("running", "suspended", "unknown")) {
                        when(registry.execute(eq("process.status"), any()))
                                .thenReturn(status(state));
                        assertThrows(RunProtocol.Problem.class, () -> workflow.recover(flow));
                    }
                    when(registry.execute(eq("process.status"), any()))
                            .thenReturn(new WorkflowResult(Map.of("found", false)));
                    assertEquals(EntryWorkflow.Phase.UNKNOWN, workflow.phase(flow));
                    assertThrows(RunProtocol.Problem.class, () -> workflow.recover(flow));
                    when(registry.available("process.status")).thenReturn(false);
                    assertThrows(RunProtocol.Problem.class, () -> workflow.recover(flow));
                    verify(registry, never()).execute(eq("task.approve"), any());
                    verify(registry, never()).execute(eq("task.reject"), any());
                });
    }
}
