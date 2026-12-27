package com.auraboot.framework.bi.controller;

import com.auraboot.framework.bi.report.runtime.*;
import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.permission.annotation.RequirePermission;
import com.auraboot.framework.permission.constants.MetaPermission;

import lombok.RequiredArgsConstructor;

import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;

import java.util.*;

@RestController
@RequiredArgsConstructor
@RequestMapping("/api/report-analysis")
public class AnalysisDraftController {
    private final AnalysisDrafts drafts;
    private final AnalysisConversion conversion;

    @ExceptionHandler(RunProtocol.Problem.class)
    public ResponseEntity<ApiResponse<Void>> invalid(RunProtocol.Problem e) {
        return ResponseEntity.status(e.status)
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.error(e.status, e.getMessage()));
    }

    private <T> ResponseEntity<ApiResponse<T>> ok(T value) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.success(value));
    }

    @RequirePermission(MetaPermission.REPORT_ANALYSIS_DRAFT)
    @GetMapping("/readers")
    public ResponseEntity<ApiResponse<List<AnalysisDrafts.ReaderChoice>>> requestedReaderRoles(
            @RequestParam(defaultValue = "") String query,
            @RequestParam(defaultValue = "0") int page) {
        return ok(drafts.readers(query, page));
    }

    @RequirePermission(MetaPermission.REPORT_ANALYSIS_DRAFT)
    @GetMapping("/drafts")
    public ResponseEntity<ApiResponse<List<AnalysisDrafts.Item>>> personalReportDrafts(
            @RequestParam(defaultValue = "0") int offset) {
        return ok(drafts.list(false, offset));
    }

    @RequirePermission(MetaPermission.REPORT_ANALYSIS_DRAFT)
    @GetMapping("/drafts/{id}")
    public ResponseEntity<ApiResponse<AnalysisDrafts.Open>> openPersonalDraft(
            @PathVariable UUID id, @RequestParam int revision) {
        return ok(drafts.open(false, id, revision));
    }

    @RequirePermission(MetaPermission.REPORT_ANALYSIS_DRAFT)
    @PostMapping("/drafts")
    public ResponseEntity<ApiResponse<AnalysisDrafts.Item>> changePersonalDraft(
            @RequestBody AnalysisDrafts.Change input) {
        return ok(drafts.change(input, false));
    }

    @RequirePermission(MetaPermission.REPORT_DEFINITION_MANAGE)
    @GetMapping("/intent/{pid}")
    public ResponseEntity<ApiResponse<java.util.Map<String, AnalysisDrafts.ReaderIntent>>> readerIntent(
            @PathVariable String pid) {
        return ok(drafts.intent(pid));
    }

    @RequirePermission(MetaPermission.REPORT_DEFINITION_MANAGE)
    @GetMapping("/reviews")
    public ResponseEntity<ApiResponse<List<AnalysisDrafts.Item>>> pendingAnalysisReviews(
            @RequestParam(defaultValue = "0") int offset) {
        return ok(drafts.list(true, offset));
    }

    @RequirePermission(MetaPermission.REPORT_DEFINITION_MANAGE)
    @GetMapping("/reviews/{id}")
    public ResponseEntity<ApiResponse<AnalysisDrafts.Open>> readAnalysisReview(
            @PathVariable UUID id, @RequestParam int revision) {
        return ok(drafts.open(true, id, revision));
    }

    @RequirePermission(MetaPermission.REPORT_DEFINITION_MANAGE)
    @PostMapping("/reviews")
    public ResponseEntity<ApiResponse<AnalysisDrafts.Item>> returnAnalysisReview(
            @RequestBody AnalysisDrafts.Change input) {
        return ok(drafts.change(input, true));
    }

    @RequirePermission(MetaPermission.REPORT_DEFINITION_MANAGE)
    @PostMapping("/convert")
    public ResponseEntity<ApiResponse<AnalysisConversion.Comparison>> reconcileAnalysis(
            @RequestBody AnalysisConversion.Conversion input) {
        return ok(conversion.convert(input));
    }
}
