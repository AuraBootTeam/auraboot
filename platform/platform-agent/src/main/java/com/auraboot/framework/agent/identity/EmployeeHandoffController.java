package com.auraboot.framework.agent.identity;

import com.auraboot.framework.automation.workflow.AutomationWorkflowRuntime.AutomationWorkflowRunException;
import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.permission.annotation.RequirePermission;
import com.auraboot.framework.permission.constants.MetaPermission;
import java.sql.SQLException;
import lombok.RequiredArgsConstructor;
import org.springframework.dao.DataAccessException;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/automations")
@RequiredArgsConstructor
public class EmployeeHandoffController {
    private final EmployeeHandoffRecovery recovery;

    @GetMapping("/handoffs/history")
    @RequirePermission(MetaPermission.AUTOMATION_ADMIN)
    public ApiResponse<EmployeeHandoffRecovery.HistoryPage> history(
            @RequestParam(defaultValue = "0") int page,
            @RequestParam(required = false) String taskPid,
            @RequestParam(required = false) String failurePid,
            @RequestParam(required = false) java.time.Instant beforeAt,
            @RequestParam(required = false) String beforePid) {
        return ApiResponse.success(recovery.history(page, taskPid, failurePid, beforeAt, beforePid));
    }

    @GetMapping("/handoffs")
    @RequirePermission(MetaPermission.AUTOMATION_ADMIN)
    public ApiResponse<EmployeeHandoffRecovery.QueuePage> handoffs(
            @RequestParam(defaultValue = "false") boolean completed,
            @RequestParam(defaultValue = "0") int page) {
        return ApiResponse.success(recovery.list(completed, page));
    }

    @PostMapping("/logs/{failurePid}/recover-handoff")
    @RequirePermission(MetaPermission.AUTOMATION_ADMIN)
    public ResponseEntity<ApiResponse<String>> recover(@PathVariable String failurePid) {
        try {
            return ResponseEntity.ok(ApiResponse.success(recovery.replay(failurePid)));
        } catch (DataAccessException failure) {
            // PostgreSQL NOWAIT may surface as an uncategorized JDBC exception.
            if (failure.getMostSpecificCause() instanceof SQLException sql
                    && ("55P03".equals(sql.getSQLState()) || "40001".equals(sql.getSQLState()))) {
                return ResponseEntity.status(409).body(ApiResponse.error(409, "Check the existing recovery receipt"));
            }
            throw failure;
        } catch (ExecutionPrincipalResolutionException denied) {
            return ResponseEntity.status(403).body(ApiResponse.error(403, "Employee authority is unavailable"));
        } catch (AutomationWorkflowRunException failure) {
            return ResponseEntity.status(503).body(ApiResponse.error(503, "Handoff rolled back. Check the workflow before retrying"));
        }
    }
}
