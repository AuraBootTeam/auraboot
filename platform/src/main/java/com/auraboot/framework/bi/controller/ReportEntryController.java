package com.auraboot.framework.bi.controller;

import com.auraboot.framework.bi.report.runtime.ReportEntries;
import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.permission.annotation.RequirePermission;
import com.auraboot.framework.permission.constants.MetaPermission;

import lombok.RequiredArgsConstructor;

import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;

@RestController
@RequiredArgsConstructor
public class ReportEntryController {
    private final ReportEntries entries;

    @ExceptionHandler({
        org.springframework.dao.ConcurrencyFailureException.class,
        org.springframework.dao.DuplicateKeyException.class
    })
    public ResponseEntity<ApiResponse<Void>> conflict() {
        return ResponseEntity.status(409)
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.error(409, "ENTRY_REVISION"));
    }

    @PostMapping("/api/report-entries")
    @RequirePermission(MetaPermission.REPORT_DEFINITION_VIEW)
    public ResponseEntity<ApiResponse<ReportEntries.View>> change(
            @RequestBody ReportEntries.Request request) {
        ReportEntries.View result;
        try {
            result = entries.execute(request);
        } catch (org.springframework.dao.ConcurrencyFailureException
                | org.springframework.dao.DuplicateKeyException conflict) {
            if (request.requestId() == null || !"SUBMIT".equals(request.action())) throw conflict;
            result = entries.replay(request);
        }
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.success(result));
    }
}
