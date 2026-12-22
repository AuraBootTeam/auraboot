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

import io.swagger.v3.oas.annotations.media.Schema;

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

    @Schema(name = "ReportPaperRequest")
    public record Request(DatasetEngine.Trial trial, PaperLayout.Options options, String digest) {}

    private PaperLayout.Plan plan(Request input, boolean preview) throws IOException {
        if (input == null || input.trial() == null)
            throw new BusinessException(ResponseCode.BadParam, "PAPER_INPUT");
        var trial = input.trial();
        if (preview
                && trial.dsl() != null
                && "block".equals(trial.dsl().at("/layout/kind").asText())) {
            if (trial.code() == null || !trial.code().matches("[A-Za-z][A-Za-z0-9_]{0,63}"))
                throw new BusinessException(ResponseCode.BadParam, "REPORT_CODE");
            var facts = engine.blocks(trial);
            var data = facts.preview();
            var digest =
                    sha(
                            json.writeValueAsBytes(
                                    Arrays.asList(
                                            data.digest(), data.sources(), trial.parameters(), input.options())));
            return BlockLayout.render(trial.dsl(), facts, digest, input.options());
        }
        var calculation = engine.calculate(trial);
        var data = calculation.preview();
        var digest =
                sha(
                        json.writeValueAsBytes(
                                Arrays.asList(
                                        data.digest(),
                                        data.sources(),
                                        data.instances(),
                                        input.options())));
        return PaperLayout.render(
                trial.dsl(),
                data.instances(),
                digest,
                input.options(),
                preview
                        ? ChartPreview.open(
                                trial.code(), trial.previous(), calculation.calculation().run())
                        : null);
    }

    @PostMapping
    @RequirePermission(MetaPermission.REPORT_DEFINITION_MANAGE)
    public ApiResponse<PaperLayout.Plan> preview(@RequestBody Request input) throws IOException {
        return ApiResponse.success(plan(input, true));
    }

    @PostMapping("/batch")
    @RequirePermission(MetaPermission.REPORT_EXPORT_EXECUTE)
    public ResponseEntity<byte[]> batch(@RequestBody List<Request> inputs) throws IOException {
        if (inputs == null || inputs.isEmpty() || inputs.size() > 12)
            throw new BusinessException(ResponseCode.BadParam, "PRINT_BATCH_SIZE");
        var plans = new ArrayList<PaperLayout.Plan>();
        int pages = 0;
        for (var input : inputs) {
            var plan = verified("pdf", input);
            pages += plan.pages().size();
            if (pages > 200)
                throw new BusinessException(ResponseCode.BadParam, "PRINT_BATCH_PAGES");
            plans.add(plan);
        }
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .contentType(MediaType.APPLICATION_PDF)
                .header(HttpHeaders.CONTENT_DISPOSITION, "attachment; filename=reports.pdf")
                .body(GridPdf.renderBatch(plans));
    }

    @PostMapping("/{format:pdf|xlsx}")
    @RequirePermission(MetaPermission.REPORT_EXPORT_EXECUTE)
    public ResponseEntity<byte[]> export(@PathVariable String format, @RequestBody Request input)
            throws IOException {
        var plan = verified(format, input);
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

    private PaperLayout.Plan verified(String format, Request input) throws IOException {
        if (!permissions.hasPermission(
                MetaContext.getCurrentUserId(), MetaPermission.REPORT_DEFINITION_MANAGE))
            throw new AccessDeniedException("Report management required");
        var plan = plan(input, false);
        boolean allowed = false;
        for (var value : input.trial.dsl().at("/policy/formats"))
            if (format.equals(value.asText())) allowed = true;
        if (!allowed) throw new BusinessException(ResponseCode.BadParam, "FORMAT_DISABLED");
        if (!plan.digest().equals(input.digest()))
            throw new BusinessException(ResponseCode.BadParam, "PAPER_CHANGED");
        return plan;
    }
}
