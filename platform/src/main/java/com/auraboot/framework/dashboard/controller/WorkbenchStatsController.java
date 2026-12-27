package com.auraboot.framework.dashboard.controller;

import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.dashboard.dto.WorkbenchStatsDTO;
import com.auraboot.framework.dashboard.service.WorkbenchStatsService;
import com.auraboot.framework.permission.annotation.AuthenticatedAccess;
import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.Parameter;
import io.swagger.v3.oas.annotations.tags.Tag;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.web.bind.annotation.*;

import java.util.List;

/**
 * Workbench Statistics Controller.
 * Provides aggregated statistics for the workbench dashboard.
 */
@Slf4j
@RestController
@RequestMapping("/api/workbench")
@RequiredArgsConstructor
@Tag(name = "Workbench", description = "Workbench dashboard statistics")
@AuthenticatedAccess("read-only aggregated statistics for the authenticated workbench dashboard")
public class WorkbenchStatsController {

    private final WorkbenchStatsService workbenchStatsService;

    @org.springframework.beans.factory.annotation.Autowired
    private com.auraboot.framework.engagement.service.UserEngagementService engagement;

    public record WorkbenchInitial(WorkbenchStatsDTO statistics,
            List<com.auraboot.framework.engagement.dto.UserEngagementDTO> engagements) {}

    @GetMapping("/initial")
    @Operation(summary = "Read inbox statistics and personal workbench shortcuts")
    public ApiResponse<WorkbenchInitial> initial(jakarta.servlet.http.HttpServletResponse response) {
        response.setHeader("Cache-Control", "private, no-store");
        var user = com.auraboot.framework.application.tenant.MetaContext.getCurrentUserId();
        var tenant = com.auraboot.framework.application.tenant.MetaContext.getCurrentTenantId();
        return ApiResponse.success(new WorkbenchInitial(
                workbenchStatsService.getStats(List.of("inbox_pending", "inbox_urgent")),
                engagement.workbench(user, tenant)));
    }

    @GetMapping("/stats")
    @Operation(summary = "Get workbench statistics",
            description = "Returns aggregated statistics for the workbench dashboard. " +
                    "Optionally filter by specific stat keys.")
    public ApiResponse<WorkbenchStatsDTO> getStats(
            @Parameter(description = "Optional list of stat keys to return. " +
                    "If not provided, returns all default keys.")
            @RequestParam(required = false) List<String> keys) {
        log.info("Getting workbench stats: keys={}", keys);

        WorkbenchStatsDTO stats = workbenchStatsService.getStats(keys);

        log.info("Workbench stats retrieved: {} items", stats.getStats().size());
        return ApiResponse.success(stats);
    }

}
