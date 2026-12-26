package com.auraboot.framework.bi.controller;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.require;

import com.auraboot.framework.bi.report.dataset.BlockFacts;
import com.auraboot.framework.bi.report.dataset.DatasetEngine;
import com.auraboot.framework.bi.report.dataset.TemplateControl;
import com.auraboot.framework.bi.report.runtime.BindingReview;
import com.auraboot.framework.bi.report.runtime.SharedDatasets;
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
    private final BindingReview upgrades;
    private final SharedDatasets catalog;

    public record TemplateCheck(TrialPair trials, String dimension) {}

    public record TemplateProof(
            java.util.List<DatasetEngine.Preview> results, TemplateControl control) {}

    @PostMapping("/api/report-definitions/template-proof")
    @RequirePermission(MetaPermission.REPORT_DEFINITION_MANAGE)
    @org.springframework.transaction.annotation.Transactional(
            isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ,
            timeout = 90)
    public ApiResponse<TemplateProof> verifyTemplate(@RequestBody TemplateCheck input) {
        var trials = input.trials();
        var doc = trials.before().dsl();
        var ds = doc.at("/datasets/0");
        var m = doc.at("/measures/0");
        require(
                "shared".equals(ds.at("/source/kind").asText())
                        && ds.path("filters").isEmpty()
                        && ds.equals(trials.after().dsl().at("/datasets/0"))
                        && "indicator".equals(m.path("id").asText())
                        && input.dimension() != null,
                422,
                "TEMPLATE_SOURCE");
        var previews = pairedReportTrial(trials).getData();
        var control =
                TemplateControl.check(
                        catalog.read(ds, 100000),
                        input.dimension(),
                        m.path("field").asText(),
                        m.path("op").asText(),
                        previews.getFirst());
        return ApiResponse.success(new TemplateProof(previews, control));
    }

    @PostMapping("/api/report-definitions/upgrade-review")
    @RequirePermission(MetaPermission.REPORT_DEFINITION_MANAGE)
    public ApiResponse<BindingReview.Review> reviewReportBinding(
            @RequestBody BindingReview.Upgrade input) {
        return ApiResponse.success(upgrades.check(input, trial -> previewTrial(trial).getData()));
    }

    @PostMapping("/api/report-datasets/explore")
    @RequirePermission(MetaPermission.REPORT_ANALYSIS_EXPLORE)
    public ApiResponse<DatasetEngine.Preview> explore(@RequestBody DatasetEngine.Trial input) {
        BlockFacts.requireExploration(input.dsl());
        return previewTrial(
                new DatasetEngine.Trial("Explore", input.dsl(), input.parameters(), null, null));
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
            if (facts.blocks().size() > 1 && !"chart".equals(block.path("kind").asText())) continue;
            var axes = BlockFacts.previewAxes(block);
            if (axes.isEmpty()) continue;
            var groups =
                    facts.groups(block.path("dataset").asText(), axes).entrySet().stream()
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

    public record TrialPair(DatasetEngine.Trial before, DatasetEngine.Trial after) {}

    @PostMapping("/api/report-definitions/paired-trial")
    @RequirePermission(MetaPermission.REPORT_DEFINITION_MANAGE)
    @org.springframework.transaction.annotation.Transactional(
            isolation = org.springframework.transaction.annotation.Isolation.REPEATABLE_READ,
            timeout = 60)
    public ApiResponse<java.util.List<DatasetEngine.Preview>> pairedReportTrial(
            @RequestBody TrialPair pair) {
        return ApiResponse.success(
                java.util.List.of(
                        previewTrial(pair.before()).getData(),
                        previewTrial(pair.after()).getData()));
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
