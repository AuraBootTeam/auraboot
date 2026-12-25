package com.auraboot.framework.bi.controller;

import com.auraboot.framework.bi.report.dataset.BlockFacts;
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

    @PostMapping("/api/report-datasets/explore")
    @RequirePermission(MetaPermission.REPORT_ANALYSIS_EXPLORE)
    public ApiResponse<DatasetEngine.Preview> explore(@RequestBody DatasetEngine.Trial input) {
        BlockFacts.requireExploration(input.dsl());
        return previewTrial(new DatasetEngine.Trial("Explore", input.dsl(), input.parameters(), null, null));
    }

    @PostMapping("/api/report-definitions/trial")
    @RequirePermission(MetaPermission.REPORT_DEFINITION_MANAGE)
    public ApiResponse<DatasetEngine.Preview> trial(@RequestBody DatasetEngine.Trial draft) {
        return previewTrial(draft);
    }

    private ApiResponse<DatasetEngine.Preview> previewTrial(DatasetEngine.Trial draft) {
        if (draft.code() == null
                || !draft.code().matches("[A-Za-z][A-Za-z0-9_]{0,63}")
                || draft.dsl() == null)
            throw new com.auraboot.framework.exception.BusinessException(
                    com.auraboot.framework.common.constant.ResponseCode.BadParam, "REPORT_INPUT");
        if (!"block".equals(draft.dsl().at("/layout/kind").asText())) {
            return ApiResponse.success(engine.calculate(draft).preview());
        }
        var facts = engine.blocks(draft);
        var result = facts.preview();
        for (var block : facts.blocks()) {
            if (facts.blocks().size() > 1 && !"chart".equals(block.path("kind").asText()))
                continue;
            var axes = BlockFacts.previewAxes(block);
            if (axes.isEmpty()) continue;
            var groups =
                    facts.groups(block.path("dataset").asText(), axes)
                            .entrySet()
                            .stream()
                            .map(e -> new DatasetEngine.Row(e.getKey(), e.getValue()))
                            .toList();
            return ApiResponse.success(
                    new DatasetEngine.Preview(
                            result.digest(),
                            result.revision(),
                            result.sources(),
                            result.totals(),
                            groups,
                            result.calendar(),
                            result.instances(),
                            result.sheets()));
        }
        return ApiResponse.success(result);
    }

    public record TrialPair(DatasetEngine.Trial before,DatasetEngine.Trial after) {}

    @PostMapping("/api/report-definitions/paired-trial")
    @RequirePermission(MetaPermission.REPORT_DEFINITION_MANAGE)
    @org.springframework.transaction.annotation.Transactional(isolation=org.springframework.transaction.annotation.Isolation.REPEATABLE_READ,timeout=60)
    public ApiResponse<java.util.List<DatasetEngine.Preview>> pairedReportTrial(@RequestBody TrialPair pair) {
        return ApiResponse.success(java.util.List.of(previewTrial(pair.before()).getData(),previewTrial(pair.after()).getData()));
    }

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
