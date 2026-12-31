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

import io.swagger.v3.oas.annotations.media.Schema;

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

    /** Reuse parameter resolution without exporting any literal or default value. */
    public Set<String> boundParameterNames(JsonNode doc, Map<String, JsonNode> supplied) {
        return Set.copyOf(
                parameters(doc.path("parameters"), supplied == null ? Map.of() : supplied)
                        .keySet());
    }

    public ScaledGroup.Output grouped(
            JsonNode doc, JsonNode step, boolean preview, Integer through) {
        var tenant = MetaContext.getCurrentTenantId();
        ReportCompilation.bindDocument(
                "datasetPreview", doc, code -> storage.findByCode(tenant, code));
        parameters(doc.path("parameters"), Map.of());
        return reader.grouped(doc, step, preview, through);
    }

    @Schema(name = "DatasetEngineSource")
    public record Source(String id, String strategy, long rows, String resource) {}

    @Schema(name = "DatasetEngineRow")
    public record Row(List<Object> key, Map<String, BigDecimal> values) {}

    public record SheetPreview(String name, List<Row> groups, ReportCalendar.Grid calendar) {}

    @Schema(name = "DatasetEnginePreview")
    public record Preview(
            String digest,
            int revision,
            List<Source> sources,
            Map<String, BigDecimal> totals,
            List<Row> groups,
            ReportCalendar.Grid calendar,
            List<ReportInstances.Cell> instances,
            List<SheetPreview> sheets) {}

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

    /** Trial-only measurements include row consumption. Never persist timings in a sealed preview. */
    public record ReportReadTiming(
            String sheet, String dataset, boolean history, long scanned, long elapsedMicros) {}

    public record Calculation(
            Preview preview, FormulaRun.Stats calculation, List<ReportReadTiming> reads) {}

    private static void measured(
            List<ReportReadTiming> reads,
            String sheet,
            String dataset,
            boolean history,
            long scanned,
            long start) {
        if (reads != null)
            reads.add(
                    new ReportReadTiming(
                            sheet, dataset, history, scanned, (System.nanoTime() - start) / 1000));
    }

    /** The surrounding publication transaction holds the revision lock at READ_COMMITTED.
     * Read model fields and rows in a separate, coherent snapshot using the same actor. */
    @Transactional(
            propagation = org.springframework.transaction.annotation.Propagation.REQUIRES_NEW,
            isolation = Isolation.REPEATABLE_READ,
            timeout = 30)
    public List<ReportInstances.Cell> publicationValues(String code, JsonNode candidate, Map<String, JsonNode> parameters) {
        return calculate(new Trial(code, candidate, parameters, null, null)).preview().instances();
    }

    @Transactional(isolation = Isolation.REPEATABLE_READ, timeout = 30)
    public Calculation calculate(Trial trial) {
        return calculate(trial, null);
    }

    @Transactional(isolation = Isolation.REPEATABLE_READ, timeout = 30)
    public Calculation calculate(Trial trial, InstanceLineage lineage) {
        return calculate(trial, lineage, null);
    }

    Calculation calculate(Trial trial, InstanceLineage lineage, RepairEvidence evidence) {
        check(
                trial.code() != null && trial.code().matches("[A-Za-z][A-Za-z0-9_]{0,63}"),
                "REPORT_CODE");
        var tenant = MetaContext.getCurrentTenantId();
        var doc = trial.dsl();
        check(doc != null && "cellGrid".equals(doc.at("/layout/kind").asText()), "GRID_REQUIRED");
        var run = FormulaRun.open(trial.code(), lineage == null ? trial.previous() : null, trial.trace());
        run.lineage = lineage;
        try {
            var binding =
                    ReportCompilation.bindDocument(
                            trial.code(), doc, k -> storage.findByCode(tenant, k));
            var timings = new ArrayList<ReportReadTiming>();
            var result =
                    execute(
                            new Definition(doc, binding, 0),
                            trial.parameters() == null ? Map.of() : trial.parameters(),
                            run,
                            null,
                            timings, evidence);
            return new Calculation(result, run.finish(), List.copyOf(timings));
        } catch (ReportCompiler.Failure e) {
            throw new BusinessException(ResponseCode.BadParam, e.error.code());
        }
    }

    private Preview execute(Definition definition, Map<String, JsonNode> supplied, FormulaRun run) {
        return execute(definition, supplied, run, null, null, null);
    }

    @Transactional(isolation = Isolation.REPEATABLE_READ, timeout = 30)
    public BlockFacts blocks(Trial trial) {
        return blocks(trial, null);
    }

    BlockFacts blocks(Trial trial, RepairEvidence evidence) {
        check("block".equals(trial.dsl().at("/layout/kind").asText()), "BLOCK_REQUIRED");
        var tenant = MetaContext.getCurrentTenantId();
        var binding =
                ReportCompilation.bindDocument(
                        trial.code(), trial.dsl(), code -> storage.findByCode(tenant, code));
        Map<String, JsonNode> args = trial.parameters() == null ? Map.of() : trial.parameters();
        var facts =
                new BlockFacts(binding.plan(), parameters(trial.dsl().path("parameters"), args));
        facts.attach(execute(new Definition(trial.dsl(), binding, 0), args, null, facts, null, evidence));
        return facts;
    }

    private Preview execute(
            Definition definition,
            Map<String, JsonNode> supplied,
            FormulaRun run,
            BlockFacts facts,
            List<ReportReadTiming> timings, RepairEvidence evidence) {
        var binding = definition.binding();
        var doc = definition.doc();
        var book = binding.plan();
        var batch = batches.open(doc);
        var params = parameters(doc.path("parameters"), supplied);
        int budget =
                Math.min(
                        DatasetReader.ROW_CAP,
                        doc.at("/execution/maxStored").asInt(DatasetReader.ROW_CAP));
        var sheets = SheetExecution.split(book, params, budget);
        long cells = 1000000;
        var sources = new ArrayList<Source>();
        for (var sheet : sheets) {
            var plan = sheet.plan;
            var reducer = sheet.reducer;
            var calendar = sheet.calendar;
            var instances = sheet.instances;
            instances.evidence = evidence;
            var reads =
                    plan.steps().stream()
                            .filter(
                                    s ->
                                            s.op() == ReportCompiler.Op.READ
                                                    && sheet.reads.contains(
                                                            s.spec().path("id").asText()))
                            .sorted(
                                    Comparator.comparing(
                                            s -> reducer.detail(s.spec().path("id").asText())))
                            .toList();
            check(reads.size() <= 32, "SOURCE_LIMIT");
            for (var read : reads) {
                var ds = read.spec();
                String id = ds.path("id").asText();
                var grain = names(ds.path("grain"), null);
                var width = ds.path("fields").size();
                check(width > 0, "DATASET_SHAPE");
                SemanticLevels projections = null;
                if ("semantic".equals(ds.at("/source/kind").asText()))
                    projections =
                            facts != null ? facts.levels(id, grain) : instances.levels(id, grain);
                long start = System.nanoTime();
                var sample = ReportAudit.start(grain);
                // A repair must compare detail with detail even when only one side can push SUM.
                boolean forceDetail =
                        evidence != null && "namedQuery".equals(ds.at("/source/kind").asText());
                var buckets =
                        doc.has("analysisBuckets") || doc.path("analysisOrder").has("remainder")
                                ? new AnalysisBuckets(doc)
                                : null;
                var proof =
                        reader.read(
                                ds,
                                reducer.measures(id),
                                params,
                                forceDetail || buckets != null ? null : reducer,
                                projections,
                                batch,
                                (int) Math.min(budget, cells / width),
                                row -> {
                                    if (evidence != null) evidence.add(sheet.name, id, false, row);
                                    if (sample != null) sample.accept(row);
                                    if (buckets != null) {
                                        reducer.checkGrain(id, grain, row);
                                        buckets.add(row);
                                        return;
                                    }
                                    reducer.accept(id, grain, row);
                                    calendar.accept(id, row, false);
                                    if (facts != null) facts.add(id, row);
                                    else instances.add(id, row);
                                });
                if (buckets != null) {
                    for (var row : buckets.finish(reducer, id)) {
                        reducer.aggregate(id, row);
                        calendar.accept(id, row, false);
                        if (facts != null) facts.add(id, row);
                        else instances.add(id, row);
                    }
                }
                ReportAudit.finish(sheet.name, doc, id, false, proof, start);
                measured(timings, sheet.name, id, false, proof.scanned(), start);
                budget -= Math.toIntExact(proof.scanned());
                cells -= proof.scanned() * width;
                var history = calendar.history(id, params);
                if (!history.isEmpty()) {
                    var isolated = new DatasetReducer(plan, DatasetReader.GROUP_CAP);
                    start = System.nanoTime();
                    var historical = ReportAudit.start(grain);
                    var prior =
                            reader.read(
                                    ds,
                                    isolated.measures(id),
                                    history,
                                    forceDetail ? null : isolated,
                                    batch,
                                    (int) Math.min(budget, cells / width),
                                    row -> {
                                        if (evidence != null) evidence.add(sheet.name, id, true, row);
                                        if (historical != null) historical.accept(row);
                                        isolated.accept(id, grain, row);
                                        calendar.accept(id, row, true);
                                    });
                    ReportAudit.finish(sheet.name, doc, id, true, prior, start);
                    measured(timings, sheet.name, id, true, prior.scanned(), start);
                    check(Objects.equals(proof.resource(), prior.resource()), "HISTORY_REVISION");
                    budget -= Math.toIntExact(prior.scanned());
                    cells -= prior.scanned() * width;
                }
                sources.add(new Source(id, proof.strategy(), proof.scanned(), proof.resource()));
            }
        }
        if (batch != null) batch.valid();
        var computed = SheetExecution.compute(book, sheets, run, run == null ? null : children);
        var result = sheets.getFirst().result;
        var grid = sheets.getFirst().grid;
        var totals = new LinkedHashMap<String, BigDecimal>();
        for (var sheet : sheets)
            sheet.result
                    .totals()
                    .forEach(
                            (id, value) -> {
                                if (value != null || !totals.containsKey(id)) totals.put(id, value);
                            });
        return new Preview(
                binding.digest(),
                definition.revision(),
                sources,
                totals,
                result.groups().stream().map(g -> new Row(g.key(), g.values())).toList(),
                grid,
                computed,
                sheets.stream()
                        .filter(s -> !s.name.isEmpty())
                        .map(
                                s ->
                                        new SheetPreview(
                                                s.name,
                                                s.result.groups().stream()
                                                        .map(g -> new Row(g.key(), g.values()))
                                                        .toList(),
                                                s.grid))
                        .toList());
    }

    public GridAnalysis.Result analyze(
            String code, JsonNode doc, Map<String, JsonNode> supplied, GridAnalysis.Query query) {
        return analyze(code, doc, supplied, query, false);
    }

    public GridAnalysis.Result analyze(
            String code, JsonNode doc, Map<String, JsonNode> supplied,
            GridAnalysis.Query query, boolean exporting) {
        var tenant = MetaContext.getCurrentTenantId();
        var plan =
                ReportCompilation.bindDocument(code, doc, k -> storage.findByCode(tenant, k))
                        .plan();
        var params = parameters(doc.path("parameters"), supplied == null ? Map.of() : supplied);
        var sheets = SheetExecution.split(plan, params, DatasetReader.ROW_CAP);
        int index = query.sheet();
        check(index >= 0 && index < sheets.size(), "ANALYSIS_SHEET");
        var layout =
                com.auraboot.framework.bi.report.compiler.WorkbookGrid.ordered(doc)
                        .get(index)
                        .path("layout");
        check(layout.has("analysis"), "ANALYSIS_DISABLED");
        var ds =
                sheets.get(index).plan.steps().stream()
                        .filter(
                                s ->
                                        s.op() == ReportCompiler.Op.READ
                                                && s.spec()
                                                        .path("id")
                                                        .equals(layout.path("dataset")))
                        .findFirst()
                        .orElseThrow()
                        .spec();
        check(!"semantic".equals(ds.at("/source/kind").asText()), "NO_DETAIL_FALLBACK");
        var output = new GridAnalysis(ds, layout.path("analysis"), query, exporting);
        var batch = batches.open(doc);
        int limit =
                Math.min(
                        doc.at("/execution/maxStored").asInt(DatasetReader.ROW_CAP),
                        Math.min(DatasetReader.ROW_CAP, 1000000 / ds.path("fields").size()));
        reader.read(ds, List.of(), params, sheets.get(index).reducer, batch, limit, output::accept);
        if (batch != null) batch.valid();
        return output.result();
    }

    public record Cursor(String label, String value) {}

    public record Lookup(
            String parameter, List<String> parents, String search, int page, Cursor after) {}

    @Schema(name = "DatasetEngineChoice")
    public record Choice(String value, String label, String parent) {}

    @Schema(name = "DatasetEngineOptions")
    public record Options(List<Choice> rows, boolean more) {}

    public Options options(String code, JsonNode doc, Lookup q) {
        String search = Objects.toString(q.search(), "").trim().toLowerCase(Locale.ROOT);
        var parents = q.parents() == null ? List.<String>of() : q.parents();
        check(
                q.page() >= 0
                        && q.page() < DatasetReader.ROW_CAP / OptionPage.SIZE
                        && search.length() <= 100
                        && parents.size() <= 100
                        && parents.stream().allMatch(x -> x != null && x.length() <= 512),
                "LOOKUP_QUERY");
        var tenant = MetaContext.getCurrentTenantId();
        var plan =
                ReportCompilation.bindDocument(code, doc, k -> storage.findByCode(tenant, k))
                        .plan();
        JsonNode spec = null;
        for (var c : doc.at("/panel/controls"))
            if (c.path("parameter").asText().equals(q.parameter()) && c.has("lookup"))
                spec = c.path("lookup");
        check(spec != null, "LOOKUP_CONFIG");
        if (spec.has("dependsOn") && parents.isEmpty()) return new Options(List.of(), false);
        var dsId = spec.path("dataset").asText();
        var ds =
                plan.steps().stream()
                        .filter(
                                s ->
                                        s.op() == ReportCompiler.Op.READ
                                                && s.spec().path("id").asText().equals(dsId))
                        .findFirst()
                        .orElseThrow()
                        .spec();
        var params = new HashMap<String, Object>();
        for (var param : doc.path("parameters")) {
            if ("user".equals(param.path("input").asText()) && !param.path("readOnly").asBoolean())
                continue;
            params.putAll(
                    parameters(
                            com.fasterxml.jackson.databind.node.JsonNodeFactory.instance
                                    .arrayNode()
                                    .add(param),
                            Map.of()));
        }
        String key = spec.path("valueField").asText(),
                label = spec.path("labelField").asText(),
                parent = spec.path("parentField").asText(""),
                filter = spec.path("filterField").asText("");
        var choices = new OptionPage(q.page(), q.after(), key.equals(label) && parent.isEmpty());
        var allowed = new HashSet<>(parents);
        var batch = batches.open(doc);
        int limit =
                Math.min(
                        DatasetReader.ROW_CAP,
                        Math.min(
                                doc.at("/execution/maxStored").asInt(DatasetReader.ROW_CAP),
                                1000000 / Math.max(1, ds.path("fields").size())));
        if (batch == null) {
            var window = reader.options(ds, params, spec, q, search, parents, limit);
            if (window != null) return window;
        }
        reader.project(
                ds,
                params,
                batch,
                limit,
                row -> {
                    if (!filter.isEmpty()
                            && !allowed.contains(Objects.toString(row.get(filter), ""))) return;
                    var id = Objects.toString(row.get(key), "").trim();
                    var name = Objects.toString(row.get(label), "").trim();
                    if (id.isEmpty()
                            || name.isEmpty()
                            || id.length() > 512
                            || name.length() > 512
                            || !(name + " " + id).toLowerCase(Locale.ROOT).contains(search)) return;
                    var option =
                            new Choice(
                                    id,
                                    name,
                                    parent.isEmpty()
                                            ? null
                                            : Objects.toString(row.get(parent), null));
                    choices.accept(option);
                });
        if (batch != null) batch.valid();
        return choices.result();
    }

    // One projection pass per referenced dataset, independent of the number of views.
    public ChartProjection.Board charts(String code, JsonNode doc, Map<String, JsonNode> supplied) {
        var specs = doc.path("charts");
        if (specs.isEmpty()) return new ChartProjection.Board(0, List.of(), null);
        var tenant = MetaContext.getCurrentTenantId();
        var plan =
                ReportCompilation.bindDocument(code, doc, k -> storage.findByCode(tenant, k))
                        .plan();
        var params = parameters(doc.path("parameters"), supplied == null ? Map.of() : supplied);
        var batch = batches.open(doc);
        int remaining =
                Math.min(
                        DatasetReader.ROW_CAP,
                        doc.at("/execution/maxStored").asInt(DatasetReader.ROW_CAP));
        long cells = 1000000;

        var bindings = ChartProjection.bindings(plan);
        var outputs = new HashMap<String, ChartProjection.Chart>();
        for (var step : plan.steps()) {
            if (step.op() != ReportCompiler.Op.READ) continue;
            var ds = step.spec();
            var list = new ArrayList<ChartProjection>();
            for (var spec : specs)
                if (spec.path("dataset").equals(ds.path("id")))
                    list.add(new ChartProjection(spec, ds));
            if (list.isEmpty()) continue;
            int width = ds.path("fields").size();
            int limit = (int) Math.min(remaining, cells / Math.max(width, 1));
            check(limit > 0, "CHART_ROW_LIMIT");
            var proof =
                    reader.project(
                            ds,
                            params,
                            batch,
                            limit,
                            row -> list.forEach(chart -> chart.accept(row)));
            remaining -= Math.toIntExact(proof.scanned());
            cells -= width * proof.scanned();
            for (var chart : list) {
                var result = chart.result(bindings);
                outputs.put(result.spec().path("id").asText(), result);
            }
        }
        if (batch != null) batch.valid();
        var ordered = new ArrayList<ChartProjection.Chart>();
        for (var spec : specs) {
            var chart = outputs.get(spec.path("id").asText());
            check(chart != null, "CHART_SOURCE");
            ordered.add(chart);
        }
        return new ChartProjection.Board(
                doc.path("chartRefreshSeconds").asInt(0), ordered, doc.get("stage"));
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
