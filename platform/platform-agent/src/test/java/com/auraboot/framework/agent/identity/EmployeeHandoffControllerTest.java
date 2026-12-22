package com.auraboot.framework.agent.identity;

import com.auraboot.framework.automation.workflow.AutomationWorkflowRuntime.AutomationWorkflowRunException;
import java.sql.SQLException;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.UncategorizedSQLException;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class EmployeeHandoffControllerTest {
    private final EmployeeHandoffRecovery service = mock(EmployeeHandoffRecovery.class);
    private final EmployeeHandoffController controller = new EmployeeHandoffController(service);

    @Test void contentionHasAnExplicitConflictResult() {
        for (String state : List.of("55P03", "40001")) {
            when(service.replay(state)).thenThrow(new UncategorizedSQLException(
                    "lock", "select", new SQLException("busy", state)));
            assertThat(controller.recover(state).getStatusCode().value()).isEqualTo(409);
        }
    }

    @Test void unrelatedErrorsAreNotMisreportedAsDuplicateRequests() {
        var failure = new UncategorizedSQLException("read", "select", new SQLException("unavailable", "08006"));
        when(service.replay("failed")).thenThrow(failure);
        assertThatThrownBy(() -> controller.recover("failed")).isSameAs(failure);
    }

    @Test void revokedAuthorityAndAbortedWorkflowCannotReturnAReceipt() {
        when(service.replay("revoked")).thenThrow(new ExecutionPrincipalResolutionException("revoked"));
        when(service.replay("abort")).thenThrow(new AutomationWorkflowRunException("aborted", null, List.of()));
        assertThat(controller.recover("revoked").getStatusCode().value()).isEqualTo(403);
        assertThat(controller.recover("abort").getStatusCode().value()).isEqualTo(503);
    }
}
