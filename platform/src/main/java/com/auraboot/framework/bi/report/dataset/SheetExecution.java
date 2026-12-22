package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.dataset.DatasetValues.*;

import com.auraboot.framework.bi.report.compiler.ReportCompiler.*;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.node.ObjectNode;

import java.util.*;

/** Independent grouping, calendar and history state. The global DAG orders cross-sheet reads. */
final class SheetExecution {
    final Plan plan;
    final String name;
    final DatasetReducer reducer;
    final ReportCalendar calendar;
    final ReportInstances instances;
    final Set<String> reads = new LinkedHashSet<>();
    DatasetReducer.Result result;
    ReportCalendar.Grid grid;
    final List<String> ids = new ArrayList<>();

    SheetExecution(Plan book, JsonNode descriptor, Map<String, Object> params, int cap) {
        name = descriptor.path("name").asText();
        if (descriptor.isMissingNode()) {
            plan = book;
            for (var s : book.steps())
                if (s.op() == Op.READ) reads.add(s.spec().path("id").asText());
        } else {
            var steps = new ArrayList<Step>();
            var layout = book.steps().getLast();
            var root = (ObjectNode) layout.spec();
            var local = (ObjectNode) root.path("layout");
            local.remove(List.of("sheetPlans", "cellSources"));
            for (String k : List.of("dataset", "rows", "columns", "merges", "regions"))
                local.set(k, descriptor.get(k));
            reads.add(descriptor.path("dataset").asText());
            Set<String> owned = new HashSet<>();
            for (String k : List.of("cells", "axes", "relations", "bands"))
                descriptor.path(k).forEach(id -> owned.add(k + "/" + id.asText()));
            for (var s : book.steps()) {
                var group =
                        switch (s.op()) {
                            case GROUP -> "relations";
                            case AXIS -> "axes";
                            case BAND -> "bands";
                            case CELL, CHILD, WINDOW -> "cells";
                            default -> "";
                        };
                if (s.op() == Op.LAYOUT) continue;
                if (!group.isEmpty() && !owned.contains(group + "/" + s.spec().path("id").asText()))
                    continue;
                if (s.op() == Op.GROUP) reads.add(s.spec().path("dataset").asText());
                steps.add(s);
            }
            steps.add(
                    new Step(
                            layout.id(),
                            Op.LAYOUT,
                            steps.stream().map(Step::id).toList(),
                            layout.pointer(),
                            root));
            plan =
                    new Plan(
                            book.version(),
                            book.dsl(),
                            book.mode(),
                            book.digest(),
                            List.copyOf(steps));
        }
        for (var step : plan.steps()) if (isCell(step)) ids.add(step.spec().path("id").asText());
        reducer = new DatasetReducer(plan, Math.min(cap, DatasetReader.GROUP_CAP));
        calendar = new ReportCalendar(plan, params, reducer);
        instances = new ReportInstances(plan, reducer, params);
    }

    static List<SheetExecution> split(Plan book, Map<String, Object> params, int cap) {
        var descriptors = book.steps().getLast().spec().at("/layout/sheetPlans");
        var all = new ArrayList<SheetExecution>();
        if (descriptors.isMissingNode())
            all.add(new SheetExecution(book, descriptors, params, cap));
        else for (var sheet : descriptors) all.add(new SheetExecution(book, sheet, params, cap));
        return all;
    }

    private static boolean isCell(Step step) {
        return step.op() == Op.CELL || step.op() == Op.WINDOW || step.op() == Op.CHILD;
    }

    static List<ReportInstances.Cell> compute(
            Plan book, List<SheetExecution> sheets, FormulaRun run, ChildTable children) {
        var owners = new HashMap<String, ReportInstances>();
        var budget = new ChildTable.Budget();
        if (run != null) budget.lineage = run.lineage;
        for (var sheet : sheets) {
            sheet.ids.forEach(id -> owners.put(id, sheet.instances));
            sheet.result = sheet.reducer.finish();
            sheet.grid = sheet.calendar.finish();
            sheet.instances.prepare(sheet.result, sheet.grid, owners);
        }
        var layout = book.steps().getLast().spec();
        long cap =
                Math.min(
                        120000,
                        Math.min(
                                layout.at("/execution/maxStored").asLong(120000),
                                layout.at("/execution/maxLogical").asLong(120000)));
        int count = 0;
        for (var step : book.steps())
            if (isCell(step)) {
                String id = step.spec().path("id").asText();
                var engine = owners.get(id);
                int before = engine.count();
                engine.compute(id, run, children, 0, budget);
                count += engine.count() - before;
                check(count <= cap, "INSTANCE_LIMIT");
            }
        var out = new ArrayList<ReportInstances.Cell>();
        for (var sheet : sheets) out.addAll(sheet.instances.complete());
        return out;
    }
}
