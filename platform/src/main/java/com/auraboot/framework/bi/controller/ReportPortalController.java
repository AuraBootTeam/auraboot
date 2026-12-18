package com.auraboot.framework.bi.controller;

import com.auraboot.framework.bi.report.runtime.EntryInbox;
import com.auraboot.framework.bi.report.runtime.ReportPortal;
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
    private final ReportPortal portal;
    private final EntryInbox inbox;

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

    @PostMapping("/admin")
    @RequirePermission(MetaPermission.REPORT_DEFINITION_MANAGE)
    public ResponseEntity<ApiResponse<Boolean>> change(@RequestBody ReportPortal.Change action) {
        return result(portal.configure(action));
    }
}
