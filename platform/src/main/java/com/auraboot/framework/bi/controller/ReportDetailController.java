package com.auraboot.framework.bi.controller;

import com.auraboot.framework.bi.report.dataset.ReportDetailJobs;
import com.auraboot.framework.bi.report.dataset.ReportSpool.Status;
import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.permission.annotation.RequirePermission;
import com.auraboot.framework.permission.constants.MetaPermission;
import com.fasterxml.jackson.databind.JsonNode;

import jakarta.servlet.http.HttpServletResponse;

import lombok.RequiredArgsConstructor;

import org.springframework.web.bind.annotation.*;

import java.io.IOException;
import java.util.Map;

@RestController
@RequiredArgsConstructor
public class ReportDetailController {
    private final ReportDetailJobs jobs;

    @GetMapping("/api/report-detail-exports/available")
    @RequirePermission(MetaPermission.REPORT_DEFINITION_MANAGE)
    public ApiResponse<Boolean> available() {
        return ApiResponse.success(jobs.enabled());
    }

    @PostMapping("/api/report-definitions/{pid}/datasets/{dataset}/exports")
    @RequirePermission(MetaPermission.REPORT_EXPORT_EXECUTE)
    public ApiResponse<Status> submit(
            @PathVariable String pid,
            @PathVariable String dataset,
            @RequestBody Map<String, JsonNode> parameters)
            throws IOException {
        return ApiResponse.success(jobs.submit(pid, dataset, parameters));
    }

    @GetMapping("/api/report-detail-exports/{id}")
    @RequirePermission(MetaPermission.REPORT_EXPORT_EXECUTE)
    public ApiResponse<Status> status(@PathVariable String id) throws IOException {
        return ApiResponse.success(jobs.status(id));
    }

    @PostMapping("/api/report-detail-exports/{id}/pause")
    @RequirePermission(MetaPermission.REPORT_EXPORT_EXECUTE)
    public ApiResponse<Status> pause(@PathVariable String id) throws IOException {
        return ApiResponse.success(jobs.pause(id));
    }

    @PostMapping("/api/report-detail-exports/{id}/resume")
    @RequirePermission(MetaPermission.REPORT_EXPORT_EXECUTE)
    public ApiResponse<Status> resume(@PathVariable String id) throws IOException {
        return ApiResponse.success(jobs.resume(id));
    }

    @DeleteMapping("/api/report-detail-exports/{id}")
    @RequirePermission(MetaPermission.REPORT_EXPORT_EXECUTE)
    public ApiResponse<Boolean> delete(@PathVariable String id) throws IOException {
        jobs.delete(id);
        return ApiResponse.success(true);
    }

    @GetMapping("/api/report-detail-exports/{id}/download")
    @RequirePermission(MetaPermission.REPORT_EXPORT_EXECUTE)
    public void download(@PathVariable String id, HttpServletResponse response) throws IOException {
        response.setContentType("application/json");
        response.setHeader("Cache-Control", "private, no-store");
        response.setHeader("Content-Disposition", "attachment; filename=details.json");
        jobs.download(id, response.getOutputStream());
    }
}
