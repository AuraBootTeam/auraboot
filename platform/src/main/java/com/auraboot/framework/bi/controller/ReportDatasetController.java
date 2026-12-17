package com.auraboot.framework.bi.controller;

import com.auraboot.framework.bi.report.dataset.DatasetEngine;
import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.permission.annotation.RequirePermission;
import com.auraboot.framework.permission.constants.MetaPermission;
import com.fasterxml.jackson.databind.JsonNode;

import lombok.RequiredArgsConstructor;

import org.springframework.web.bind.annotation.*;

import java.util.Map;

@RestController
@RequiredArgsConstructor
public class ReportDatasetController {
    private final DatasetEngine engine;

    @PostMapping("/api/report-definitions/calculate")
    @RequirePermission(MetaPermission.REPORT_DEFINITION_MANAGE)
    public ApiResponse<DatasetEngine.Calculation> calculate(
            @RequestBody DatasetEngine.Trial draft) {
        return ApiResponse.success(engine.calculate(draft));
    }

    @PostMapping("/api/report-definitions/{pid}/datasets/preview")
    @RequirePermission(MetaPermission.REPORT_DEFINITION_MANAGE)
    public ApiResponse<DatasetEngine.Preview> preview(
            @PathVariable String pid, @RequestBody Map<String, JsonNode> parameters) {
        return ApiResponse.success(engine.preview(pid, parameters));
    }
}
