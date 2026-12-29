package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;

import com.auraboot.framework.bi.report.compiler.ResultLineage;
import com.auraboot.framework.bi.report.compiler.WorkbookGrid;
import com.auraboot.framework.bi.report.dataset.ChartProjection;
import com.auraboot.framework.bi.report.dataset.DatasetEngine;
import com.auraboot.framework.bi.report.dataset.GridAnalysis;
import com.auraboot.framework.bi.report.dataset.RunDrill;
import com.auraboot.framework.bi.service.ReportStorageService;
import com.fasterxml.jackson.databind.JsonNode;

import io.swagger.v3.oas.annotations.media.Schema;

import lombok.RequiredArgsConstructor;

import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.*;

import java.util.*;

@Service
@RequiredArgsConstructor
public class RunAnalysis {
    @Transactional(isolation = Isolation.REPEATABLE_READ, timeout = 30)
    public ResultLineage.LineageGraph lineage(UUID id) {
        var scope = resolve(id);
        var graph = ResultLineage.build(scope.doc(), security.mayInspectDefinition(),
                scope.cmd().revision(), scope.cmd().publication(),
                engine.boundParameterNames(scope.doc(), scope.cmd().parameters()));
        return graph.detailed() ? graph.sealed(ledger.read(actor().tenantId(), id).instances()) : graph;
    }

    private final RunDrill drill;
    private final RunLedger ledger;

    @Transactional(isolation = Isolation.REPEATABLE_READ, timeout = 30)
    public List<RunDrill.RunMetric> metrics(UUID id) {
        return drill.catalog(resolve(id).doc());
    }

    @Transactional(isolation = Isolation.REPEATABLE_READ, timeout = 30)
    public RunDrill.RunDrillResult drill(UUID id, RunDrill.RunDrillQuery query) {
        var scope = resolve(id);
        return drill.query(scope.doc(), scope.cmd().parameters(), query);
    }

    private final RunSecurity security;
    private final ReportStorageService storage;
    private final DatasetEngine engine;
    private final ReportPublications publications;
    private final JdbcTemplate db;

    @Transactional(isolation = Isolation.REPEATABLE_READ, timeout = 30)
    public DatasetEngine.Options options(Command cmd, DatasetEngine.Lookup query, boolean draft) {
        require(
                cmd != null && (cmd.publication() == null) == draft && query != null,
                400,
                "PUBLISHED_LOOKUP");
        security.capture(cmd, "view");
        var entity = storage.findByPid(cmd.pid());
        require(
                entity != null && Objects.equals(entity.getTenantId(), actor().tenantId()),
                404,
                "REPORT");
        var doc =
                security.parse(
                        draft
                                ? entity.getDsl()
                                : (String) ReportPublications.resolve(db, cmd, true).get("body"),
                        JsonNode.class);
        return engine.options(entity.getCode(), doc, query);
    }

    @Schema(name = "RunAnalysisTarget")
    public record Target(
            String title,
            String pid,
            int revision,
            int publication,
            Map<String, String> parameters) {}

    @Schema(name = "RunAnalysisOutput")
    public record Output(
            List<GridAnalysis.Tab> tabs, GridAnalysis.Result data, Target target, String metric) {}

    @Transactional(isolation = Isolation.REPEATABLE_READ, timeout = 30)
    public Output query(UUID id, GridAnalysis.Query query) {
        var scope = resolve(id);
        var doc = scope.doc();
        var cmd = scope.cmd();
        var dataCode = scope.code();
        return analyze(doc, cmd, dataCode, query);
    }

    @Transactional(isolation = Isolation.REPEATABLE_READ, timeout = 30)
    public ChartProjection.Board charts(UUID id) {
        var scope = resolve(id);
        return engine.charts(scope.code(), scope.doc(), scope.cmd().parameters());
    }

    // Do not pin the inbox writer snapshot before its advisory lock.
    @Transactional(isolation = Isolation.REPEATABLE_READ, timeout = 30,
            propagation = org.springframework.transaction.annotation.Propagation.REQUIRES_NEW)
    public List<Map<String, Object>> documents(JsonNode ref, int page,
            com.auraboot.framework.bi.report.dataset.DatasetReader reader,
            java.util.function.Consumer<JsonNode> checkProjection) {
        UUID id;
        try {
            id = UUID.fromString(ref.path("run").asText());
        } catch (IllegalArgumentException badId) {
            throw new Problem(422, "DRILL_INPUT");
        }
        var scope = resolve(id);
        return com.auraboot.framework.bi.report.dataset.DrillRecords.page(
                scope.doc(), scope.cmd().parameters(), ref, page, reader, checkProjection);
    }

    JsonNode traceDataset(JsonNode ref) {
        require(security.mayInspectDefinition(), 403, "TRACE_INSTANCE");
        UUID id;
        try {
            id = UUID.fromString(ref.path("run").asText());
        } catch (IllegalArgumentException badId) {
            throw new Problem(422, "TRACE_INSTANCE");
        }
        var scope = resolve(id);
        return TraceInstance.resolve(scope.doc(), ledger.read(actor().tenantId(), id), ref);
    }

    private record Scope(String code, JsonNode doc, Command cmd) {}

    @Transactional(isolation = Isolation.REPEATABLE_READ, timeout = 30)
    public GridAnalysis.Result exportDetails(UUID id, GridAnalysis.Query query) {
        var scope = resolve(id, true);
        return engine.analyze(
                scope.code(), scope.doc(), scope.cmd().parameters(), query, true);
    }

    private Scope resolve(UUID id) {
        return resolve(id, false);
    }

    private Scope resolve(UUID id, boolean export) {
        var view = ledger.status(id);
        require(view.runId().equals(id) && "SUCCEEDED".equals(view.state()), 409, "NOT_SEALED");
        var cmd = ledger.access(view, export || view.subscriptionId() != null).input();
        var entity = storage.findByPid(cmd.pid());
        require(
                entity != null
                        && Objects.equals(entity.getTenantId(), actor().tenantId())
                        && (cmd.publication() != null || entity.getVersion() == cmd.revision()),
                409,
                "REVISION_CHANGED");
        var doc =
                security.parse(
                        cmd.publication() == null
                                ? entity.getDsl()
                                : (String) ReportPublications.resolve(db, cmd, false).get("body"),
                        JsonNode.class);
        return new Scope(entity.getCode(), doc, cmd);
    }

    private Output analyze(JsonNode doc, Command cmd, String dataCode, GridAnalysis.Query query) {
        var sheets = WorkbookGrid.ordered(doc);
        var tabs = new ArrayList<GridAnalysis.Tab>();
        for (int i = 0; i < sheets.size(); i++) {
            var grid = sheets.get(i).path("layout");
            if (grid.has("analysis"))
                tabs.add(
                        new GridAnalysis.Tab(
                                i,
                                grid.at("/sheet/name").asText("Sheet1"),
                                grid.at("/analysis/trigger").asText(null)));
        }
        if (query.sheet() == -1) return new Output(tabs, null, null, null);
        require(tabs.stream().anyMatch(t -> t.index() == query.sheet()), 422, "ANALYSIS_SHEET");
        var grid = sheets.get(query.sheet()).path("layout");
        var spec = grid.path("analysis");
        var data = engine.analyze(dataCode, doc, cmd.parameters(), query);
        String metric = null;
        for (var ds : doc.path("datasets"))
            if (ds.path("id").equals(grid.path("dataset")))
                for (var f : ds.path("fields"))
                    if (f.path("id").equals(spec.path("amount"))) metric = f.path("label").asText();
        var target = spec.has("jump") && data.count() > 0 ? target(spec, query.path()) : null;
        return new Output(tabs, data, target, metric);
    }

    private Target target(JsonNode spec, List<String> path) {
        if (path == null || path.isEmpty()) return null;
        var levels = new ArrayList<String>();
        spec.path("levels").forEach(n -> levels.add(n.asText()));
        var values = new LinkedHashMap<String, String>();
        for (var m : spec.at("/jump/mapping")) {
            int index = levels.indexOf(m.path("field").asText());
            if (index < 0 || index >= path.size() || path.get(index) == null) return null;
            values.put(m.path("parameter").asText(), path.get(index));
        }
        var available = publications.catalog(spec.at("/jump/pid").asText());
        if (available.size() != 1) return null;
        var report = available.getFirst();
        var allowed = new HashSet<String>();
        for (var param : report.parameters())
            if (!"dateRange".equals(param.path("kind").asText()))
                allowed.add(param.path("id").asText());
        if (!allowed.containsAll(values.keySet())) return null;
        return new Target(
                report.title(), report.pid(), report.revision(), report.generation(), values);
    }
}
