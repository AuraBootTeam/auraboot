package com.auraboot.framework.bi.controller;

import com.auraboot.framework.bi.report.runtime.DependencyReview;
import com.auraboot.framework.bi.report.runtime.EntryInbox;
import com.auraboot.framework.bi.report.runtime.ReportActions;
import com.auraboot.framework.bi.report.runtime.ReportPortal;
import com.auraboot.framework.bi.report.runtime.RunProtocol;
import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.permission.annotation.RequirePermission;
import com.auraboot.framework.permission.constants.MetaPermission;

import lombok.RequiredArgsConstructor;

import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;

import java.util.*;

@RestController
@RequiredArgsConstructor
@RequestMapping("/api/report-portal")
public class ReportPortalController {
    private final EntryInbox inbox;
    private final ReportActions actions;
    private final ReportPortal portal;
    private final DependencyReview dependencies;

    @PostMapping("/stewards/dependencies")
    @RequirePermission(MetaPermission.REPORT_DEFINITION_MANAGE)
    public ResponseEntity<ApiResponse<DependencyReview.DependencyResult>> reviewReportDependencies(
            @RequestBody DependencyReview.DependencyDecision input) {
        return result(dependencies.review(input));
    }

    @ExceptionHandler(RunProtocol.Problem.class)
    public ResponseEntity<ApiResponse<Void>> operationFailed(RunProtocol.Problem error) {
        return ResponseEntity.status(error.status)
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.error(error.status, error.getMessage()));
    }

    @PostMapping("/follow-up")
    @RequirePermission(MetaPermission.REPORT_DEFINITION_MANAGE)
    public ResponseEntity<ApiResponse<List<Map<String, Object>>>> followUp(
            @RequestBody ReportActions.FollowUp input) {
        return result(actions.follow(input));
    }

    @PostMapping("/explore/follow-up")
    @RequirePermission(MetaPermission.REPORT_ANALYSIS_EXPLORE)
    public ResponseEntity<ApiResponse<List<Map<String, Object>>>> exploreFollowUp(
            @RequestBody ReportActions.FollowUp input) {
        return result(actions.follow(input));
    }

    @GetMapping("/stewards/mine")
    @RequirePermission(MetaPermission.REPORT_DEFINITION_VIEW)
    public ResponseEntity<ApiResponse<ReportActions.ResponsibilityPage>> reportResponsibilities(
            @RequestParam(defaultValue = "") String cursor,
            @RequestParam(defaultValue = "") String query,
            @RequestParam(defaultValue = "24") int size) {
        return result(actions.responsibilities(cursor, query, size));
    }

    @GetMapping("/stewards")
    @RequirePermission(MetaPermission.REPORT_DEFINITION_MANAGE)
    public ResponseEntity<ApiResponse<List<Map<String, Object>>>> reportStewards(
            @RequestParam(defaultValue = "") String cursor,
            @RequestParam(defaultValue = "") String query,
            @RequestParam(defaultValue = "") String scope) {
        return result(actions.assets(cursor, query, scope));
    }

    @PostMapping("/stewards")
    @RequirePermission(MetaPermission.REPORT_DEFINITION_MANAGE)
    public ResponseEntity<ApiResponse<Boolean>> transferReport(
            @RequestBody ReportActions.Transfer input) {
        return result(actions.transfer(input));
    }

    private <T> ResponseEntity<ApiResponse<T>> result(T value) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.success(value));
    }

    @GetMapping
    @RequirePermission(MetaPermission.REPORT_DEFINITION_VIEW)
    public ResponseEntity<ApiResponse<List<ReportPortal.Personal>>> personal() {
        return result(portal.personal());
    }

    @GetMapping("/entries")
    @RequirePermission(MetaPermission.REPORT_DEFINITION_VIEW)
    public ResponseEntity<ApiResponse<EntryInbox.Page>> entries(
            @RequestParam String kind,
            @RequestParam(defaultValue = "") String query,
            @RequestParam(defaultValue = "0") int offset) {
        return result(inbox.list(kind, query, offset));
    }

    private final com.auraboot.framework.bi.report.runtime.RunLedger ledger;

    @PostMapping("/tasks/{job}/retry")
    @RequirePermission(MetaPermission.REPORT_SCHEDULE_MANAGE)
    public ResponseEntity<ApiResponse<UUID>> retryDelivery(@PathVariable UUID job) {
        return result(ledger.retryDelivery(job));
    }

    @GetMapping("/tasks")
    @RequirePermission(MetaPermission.REPORT_DEFINITION_VIEW)
    public ResponseEntity<ApiResponse<ReportPortal.Tasks>> tasks(
            @RequestParam String kind,
            @RequestParam(defaultValue = "") String query,
            @RequestParam(defaultValue = "0") int offset) {
        return result(portal.tasks(kind, query, offset));
    }

    @PostMapping
    @RequirePermission(MetaPermission.REPORT_DEFINITION_VIEW)
    public ResponseEntity<ApiResponse<Boolean>> visit(@RequestBody ReportPortal.Change action) {
        return result(portal.visit(action));
    }

    @GetMapping("/admin")
    @RequirePermission(MetaPermission.REPORT_DEFINITION_MANAGE)
    public ResponseEntity<ApiResponse<Map<String, Object>>> admin() {
        return result(portal.admin());
    }

    public record Confirm(String token) {}

    @PostMapping("/retention")
    @RequirePermission(MetaPermission.REPORT_DEFINITION_MANAGE)
    public ResponseEntity<
                    ApiResponse<com.auraboot.framework.bi.report.runtime.ReportRetention.Manifest>>
            pruneReportFiles(@RequestBody Confirm input) {
        return result(portal.prune(input.token()));
    }

    @PostMapping("/admin")
    @RequirePermission(MetaPermission.REPORT_DEFINITION_MANAGE)
    public ResponseEntity<ApiResponse<Boolean>> change(@RequestBody ReportPortal.Change action) {
        return result(portal.configure(action));
    }
}
