package com.auraboot.framework.bi.controller;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.bi.report.dataset.DatasetEngine;
import com.auraboot.framework.bi.report.layout.*;
import com.auraboot.framework.common.constant.ResponseCode;
import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.exception.BusinessException;
import com.auraboot.framework.permission.annotation.RequirePermission;
import com.auraboot.framework.permission.constants.MetaPermission;
import com.auraboot.framework.permission.service.UserPermissionService;
import com.fasterxml.jackson.databind.ObjectMapper;

import lombok.RequiredArgsConstructor;

import org.springframework.http.*;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.web.bind.annotation.*;

import java.io.IOException;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.*;

@RestController
@RequiredArgsConstructor
@RequestMapping("/api/report-definitions/paper")
public class ReportPaperController {
    private final DatasetEngine engine;
    private final ObjectMapper json;
    private final UserPermissionService permissions;

    private static String sha(byte[] bytes) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(bytes));
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }

    public record Request(DatasetEngine.Trial trial, PaperLayout.Options options, String digest) {}

    private PaperLayout.Plan plan(Request input) throws IOException {
        if (input == null || input.trial() == null)
            throw new BusinessException(ResponseCode.BadParam, "PAPER_INPUT");
        var trial = input.trial();
        var data = engine.calculate(trial).preview();
        var digest =
                sha(
                        json.writeValueAsBytes(
                                Arrays.asList(
                                        data.digest(),
                                        data.sources(),
                                        data.instances(),
                                        input.options())));
        return PaperLayout.render(trial.dsl(), data.instances(), digest, input.options());
    }

    @PostMapping
    @RequirePermission(MetaPermission.REPORT_DEFINITION_MANAGE)
    public ApiResponse<PaperLayout.Plan> preview(@RequestBody Request input) throws IOException {
        return ApiResponse.success(plan(input));
    }

    @PostMapping("/{format:pdf|xlsx}")
    @RequirePermission(MetaPermission.REPORT_EXPORT_EXECUTE)
    public ResponseEntity<byte[]> export(@PathVariable String format, @RequestBody Request input)
            throws IOException {
        if (!permissions.hasPermission(
                MetaContext.getCurrentUserId(), MetaPermission.REPORT_DEFINITION_MANAGE))
            throw new AccessDeniedException("Report management required");
        var plan = plan(input);
        boolean allowed = false;
        for (var value : input.trial.dsl().at("/policy/formats"))
            if (format.equals(value.asText())) allowed = true;
        if (!allowed) throw new BusinessException(ResponseCode.BadParam, "FORMAT_DISABLED");
        if (!plan.digest().equals(input.digest()))
            throw new BusinessException(ResponseCode.BadParam, "PAPER_CHANGED");
        boolean pdf = "pdf".equals(format);
        var bytes = pdf ? GridPdf.render(plan) : GridWorkbook.render(plan);
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .contentType(
                        pdf
                                ? MediaType.APPLICATION_PDF
                                : MediaType.parseMediaType(
                                        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"))
                .header(
                        HttpHeaders.CONTENT_DISPOSITION,
                        "attachment; filename=\"report." + format + "\"")
                .body(bytes);
    }
}
