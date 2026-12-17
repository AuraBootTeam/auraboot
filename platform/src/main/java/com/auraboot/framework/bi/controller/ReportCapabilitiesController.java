package com.auraboot.framework.bi.controller;

import com.auraboot.framework.bi.report.runtime.ReportTemplateProvider;
import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.permission.annotation.RequirePermission;
import com.auraboot.framework.permission.constants.MetaPermission;

import org.springframework.beans.factory.ObjectProvider;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.List;
import java.util.Map;
import java.util.TreeMap;

@RestController
public class ReportCapabilitiesController {
    private final Map<String, List<String>> engines = new TreeMap<>();

    public ReportCapabilitiesController(ObjectProvider<ReportTemplateProvider> providers) {
        providers
                .orderedStream()
                .filter(p -> p.apiVersion() == 1)
                .forEach(
                        provider -> {
                            if (engines.putIfAbsent(
                                            provider.engine(),
                                            provider.formats().stream().sorted().toList())
                                    != null)
                                throw new IllegalStateException(
                                        "Duplicate report engine: " + provider.engine());
                        });
    }

    @GetMapping("/api/report-definitions/capabilities")
    @RequirePermission(MetaPermission.REPORT_DEFINITION_MANAGE)
    public ApiResponse<Map<String, List<String>>> capabilities() {
        return ApiResponse.success(Map.copyOf(engines));
    }
}
