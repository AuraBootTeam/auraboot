package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.dataset.DatasetValues.*;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.bi.report.compiler.ReportCompilation;
import com.auraboot.framework.bi.report.compiler.ReportCompiler;
import com.auraboot.framework.bi.service.ReportStorageService;
import com.auraboot.framework.common.constant.ResponseCode;
import com.auraboot.framework.exception.BusinessException;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;

import lombok.RequiredArgsConstructor;

import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Isolation;
import org.springframework.transaction.annotation.Transactional;

import java.math.BigDecimal;
import java.util.*;

@Service
@RequiredArgsConstructor
public class DatasetEngine {
    private final ReportStorageService storage;
    private final DatasetReader reader;
    private final ReportBatchCatalog batches;
    private final ObjectMapper json;
    private final ChildTable children;

    public ScaledGroup.Output grouped(
            JsonNode doc, JsonNode step, boolean preview, Integer through) {
        var tenant = MetaContext.getCurrentTenantId();
        ReportCompilation.bindDocument(
                "datasetPreview", doc, code -> storage.findByCode(tenant, code));
        parameters(doc.path("parameters"), Map.of());
        return reader.grouped(doc, step, preview, through);
    }

    public record Source(String id, String strategy, long rows, String resource) {}

    public record Row(List<Object> key, Map<String, BigDecimal> values) {}

    public record Preview(
            String digest,
            int revision,
            List<Source> sources,
            Map<String, BigDecimal> totals,
            List<Row> groups,
            ReportCalendar.Grid calendar,
            List<ReportInstances.Cell> instances) {}

    @Transactional(isolation = Isolation.REPEATABLE_READ, timeout = 30)
    public Preview preview(String pid, Map<String, JsonNode> supplied) {
        return execute(definition(pid), supplied, null);
    }

    public record Trial(
            String code,
            JsonNode dsl,
            Map<String, JsonNode> parameters,
            String previous,
            String trace) {}

    public record Calculation(Preview preview, FormulaRun.Stats calculation) {}

    @Transactional(isolation = Isolation.REPEATABLE_READ, timeout = 30)
    public Calculation calculate(Trial trial) {
        check(
                trial.code() != null && trial.code().matches("[A-Za-z][A-Za-z0-9_]{0,63}"),
                "REPORT_CODE");
        var tenant = MetaContext.getCurrentTenantId();
        var doc = trial.dsl();
        check(doc != null && "cellGrid".equals(doc.at("/layout/kind").asText()), "GRID_REQUIRED");
        var run = FormulaRun.open(trial.code(), trial.previous(), trial.trace());
        try {
            var binding =
                    ReportCompilation.bindDocument(
                            trial.code(), doc, k -> storage.findByCode(tenant, k));
            var result =
                    execute(
                            new Definition(doc, binding, 0),
                            trial.parameters() == null ? Map.of() : trial.parameters(),
                            run);
            return new Calculation(result, run.finish());
        } catch (ReportCompiler.Failure e) {
            throw new BusinessException(ResponseCode.BadParam, e.error.code());
        }
    }

    private Preview execute(Definition definition, Map<String, JsonNode> supplied, FormulaRun run) {
        return execute(definition, supplied, run, null);
    }

    @Transactional(isolation = Isolation.REPEATABLE_READ, timeout = 30)
    public BlockFacts blocks(Trial trial) {
        check("block".equals(trial.dsl().at("/layout/kind").asText()), "BLOCK_REQUIRED");
        var tenant = MetaContext.getCurrentTenantId();
        var binding =
                ReportCompilation.bindDocument(
                        trial.code(), trial.dsl(), code -> storage.findByCode(tenant, code));
        Map<String, JsonNode> args = trial.parameters() == null ? Map.of() : trial.parameters();
        var facts =
                new BlockFacts(binding.plan(), parameters(trial.dsl().path("parameters"), args));
        facts.attach(execute(new Definition(trial.dsl(), binding, 0), args, null, facts));
        return facts;
    }

    private Preview execute(
            Definition definition,
            Map<String, JsonNode> supplied,
            FormulaRun run,
            BlockFacts facts) {
        var binding = definition.binding();
        var doc = definition.doc();
        var plan = binding.plan();
        var batch = batches.open(doc);
        var params = parameters(doc.path("parameters"), supplied);
        int budget =
                Math.min(
                        DatasetReader.ROW_CAP,
                        doc.at("/execution/maxStored").asInt(DatasetReader.ROW_CAP));
        var reducer = new DatasetReducer(plan, Math.min(budget, DatasetReader.GROUP_CAP));
        var calendar = new ReportCalendar(plan, params, reducer);
        var instances = new ReportInstances(plan, reducer, params);
        var reads =
                plan.steps().stream()
                        .filter(s -> s.op() == ReportCompiler.Op.READ)
                        .sorted(
                                Comparator.comparing(
                                        s -> reducer.detail(s.spec().path("id").asText())))
                        .toList();
        var sources = new ArrayList<Source>();
        check(reads.size() <= 32, "SOURCE_LIMIT");
        long cells = 1000000;
        for (var read : reads) {
            var ds = read.spec();
            String id = ds.path("id").asText();
            var grain = names(ds.path("grain"), null);
            var width = ds.path("fields").size();
            check(width > 0, "DATASET_SHAPE");
            var proof =
                    reader.read(
                            ds,
                            reducer.measures(id),
                            params,
                            reducer,
                            batch,
                            (int) Math.min(budget, cells / width),
                            row -> {
                                reducer.accept(id, grain, row);
                                calendar.accept(id, row, false);
                                if (facts != null) facts.add(id, row);
                                else instances.add(id, row);
                            });
            budget -= Math.toIntExact(proof.scanned());
            cells -= proof.scanned() * width;
            var history = calendar.history(id, params);
            if (!history.isEmpty()) {
                var isolated = new DatasetReducer(plan, DatasetReader.GROUP_CAP);
                var prior =
                        reader.read(
                                ds,
                                isolated.measures(id),
                                history,
                                isolated,
                                batch,
                                (int) Math.min(budget, cells / width),
                                row -> {
                                    isolated.accept(id, grain, row);
                                    calendar.accept(id, row, true);
                                });
                check(Objects.equals(proof.resource(), prior.resource()), "HISTORY_REVISION");
                budget -= Math.toIntExact(prior.scanned());
                cells -= prior.scanned() * width;
            }
            sources.add(new Source(id, proof.strategy(), proof.scanned(), proof.resource()));
        }
        if (batch != null) batch.valid();
        var result = reducer.finish();
        var grid = calendar.finish();
        return new Preview(
                binding.digest(),
                definition.revision(),
                sources,
                result.totals(),
                result.groups().stream().map(g -> new Row(g.key(), g.values())).toList(),
                grid,
                instances.finish(result, grid, run, run == null ? null : children));
    }

    record Definition(JsonNode doc, ReportCompilation.Bound binding, int revision) {}

    Definition definition(String pid) {
        var report = storage.findByPid(pid);
        Long tenant = MetaContext.getCurrentTenantId();
        if (tenant == null || report == null || !tenant.equals(report.getTenantId()))
            throw new BusinessException(ResponseCode.NOT_FOUND, "Report not found");
        JsonNode doc;
        try {
            doc = json.readTree(report.getDsl());
        } catch (JsonProcessingException ex) {
            throw new BusinessException(ResponseCode.BadParam, "REPORT_JSON", ex);
        }
        ReportCompilation.Bound binding;
        try {
            binding =
                    ReportCompilation.bindDocument(
                            report.getCode(), doc, k -> storage.findByCode(tenant, k));
        } catch (ReportCompiler.Failure ex) {
            throw new BusinessException(ResponseCode.BadParam, ex.error.code());
        }
        return new Definition(doc, binding, report.getVersion());
    }
}
