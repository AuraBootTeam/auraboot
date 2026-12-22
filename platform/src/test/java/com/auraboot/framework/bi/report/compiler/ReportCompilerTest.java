package com.auraboot.framework.bi.report.compiler;

import static com.auraboot.framework.bi.report.compiler.ReportCompiler.*;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.bi.dao.entity.ReportEntity;
import com.auraboot.framework.exception.BusinessException;
import com.fasterxml.jackson.databind.node.ObjectNode;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.io.IOException;
import java.util.List;

class ReportCompilerTest {
    private ObjectNode read(String name) throws IOException {
        try (var in = getClass().getResourceAsStream("/report/v2.1/" + name + ".json")) {
            return (ObjectNode) JSON.readTree(in);
        }
    }

    @Test
    void projectDeliverySeedPassesDefinitionWriteValidation() throws IOException {
        var path = java.nio.file.Path.of(
                "../plugins/project-management/examples/customer-delivery-brief.report-template.json");
        var template = JSON.readTree(path.toFile());
        var report = new ReportEntity();
        report.setCode("customer_delivery_brief");
        report.setDsl(template.required("dsl").toString());
        ReportCompilation.validateWrite(report, null, code -> null);
    }

    @ParameterizedTest
    @ValueSource(
            strings = {
                "operations.block",
                "orderList.block",
                "budget.cellgrid",
                "reconciliation.cellgrid"
            })
    void deterministicAndTopological(String file) throws Exception {
        var doc = read(file);
        var p = compile(doc);
        assertEquals(p, compile(canonical(doc)));
        assertEquals(Op.LAYOUT, p.steps().getLast().op());
        assertEquals(p.steps().size(), schedule(p).stream().mapToInt(s -> s.tasks().size()).sum());
        if (file.startsWith("reconciliation")) {
            assertEquals(46, p.steps().size());
            assertEquals(179, p.steps().stream().mapToInt(s -> s.inputs().size()).sum());
            assertEquals(
                    "27051b09fb341fe6640d0361565f22dc3e63d1559b3a57f6a2eb00e8403b6526", p.digest());
        }
        var template =
                JSON.createObjectNode().put("format", "auraboot.report-template").put("version", 2);
        template.set("dsl", doc);
        assertEquals(doc, ReportContract.unpack(template));
        template.put("version", 1);
        assertThrows(Failure.class, () -> ReportContract.unpack(template));
    }

    @Test
    void rejectInvalidChanges() throws Exception {
        var doc = read("budget.cellgrid");
        for (var c : doc.at("/layout/cells"))
            if (str(c, "id").equals("person"))
                ((ObjectNode) c.at("/scope/left")).put("cell", "person");
        var r = ReportCompilation.preview("budget", doc, k -> null);
        assertEquals("person", r.sourceId());
        assertEquals("LEFT_PARENT", r.diagnostic().code());
        var old = new ReportEntity();
        old.setDsl(doc.toString());
        var patch = new ReportEntity();
        patch.setDsl("{}");
        assertThrows(
                BusinessException.class,
                () -> ReportCompilation.validateWrite(patch, old, k -> null));
        for (String key : List.of("$schema", "version", "unknown")) {
            var invalid = read("operations.block").put(key, "invalid");
            assertThrows(Failure.class, () -> compile(invalid));
        }
    }

    @Test
    void childRevisionAndCycles() throws Exception {
        var doc = read("reconciliation.cellgrid");
        var child = new ReportEntity();
        child.setVersion(2);
        child.setDsl(read("orderList.block").toString());
        assertEquals(
                "CHILD_REVISION",
                ReportCompilation.preview("root", doc, k -> child).diagnostic().code());
        child.setVersion(1);
        assertNull(ReportCompilation.preview("root", doc, k -> child).diagnostic());
        child.setDsl(doc.toString());
        assertEquals(
                "CHILD_CYCLE",
                ReportCompilation.preview("root", doc, k -> child).diagnostic().code());
    }

    @Test
    void rangeIncludesInteriorAndRejectsHiddenSelfReference() throws Exception {
        var doc = read("budget.cellgrid");
        var cells = doc.at("/layout/cells");
        var total =
                (ObjectNode)
                        cells.findParents("id").stream()
                                .filter(c -> "allSales".equals(c.path("id").asText()))
                                .findFirst()
                                .orElseThrow();
        var expr =
                total.putObject("content")
                        .put("kind", "formula")
                        .putObject("expr")
                        .put("kind", "reduce")
                        .put("op", "sum");
        var range = expr.putObject("over").put("kind", "range");
        range.putObject("start")
                .put("kind", "cell")
                .put("cell", "sellerPlan")
                .put("columnMode", "relative")
                .put("rowMode", "relative");
        range.putObject("end")
                .put("kind", "cell")
                .put("cell", "sales")
                .put("columnMode", "relative")
                .put("rowMode", "relative");
        var grid = new GridIndex(doc.path("layout"), cells);
        assertEquals(List.of("sales", "sellerTotal", "sellerPlan"), grid.range(range, "/test"));
        var plan = compile(doc);
        assertTrue(
                plan.steps().stream()
                        .anyMatch(
                                step ->
                                        step.id().equals("cell/allSales")
                                                && step.inputs().contains("cell/sellerTotal")));
        var inner =
                (ObjectNode)
                        cells.findParents("id").stream()
                                .filter(c -> "sellerTotal".equals(c.path("id").asText()))
                                .findFirst()
                                .orElseThrow();
        inner.set("content", total.get("content").deepCopy());
        assertEquals("CYCLE", assertThrows(Failure.class, () -> compile(doc)).getMessage());
    }

    @Test
    void automaticParentsAreDependenciesOnBothTracks() throws Exception {
        var doc = read("budget.cellgrid");
        var value =
                (ObjectNode)
                        doc.at("/layout/cells").findParents("id").stream()
                                .filter(c -> "sales".equals(c.path("id").asText()))
                                .findFirst()
                                .orElseThrow();
        var scope = value.putObject("scope");
        scope.putObject("left").put("mode", "auto");
        scope.putObject("top").put("mode", "auto");
        var cell =
                compile(doc).steps().stream()
                        .filter(s -> s.id().equals("cell/sales"))
                        .findFirst()
                        .orElseThrow();
        assertTrue(cell.inputs().containsAll(List.of("cell/person", "cell/month")));
    }

    @ParameterizedTest
    @ValueSource(strings = {"{}", "{\"version\":\"1.0.0\",\"body\":[]}", "{\"version\":\"2.0.0\"}"})
    void rejectsObsoleteDefinitionsOnFirstWrite(String body) {
        var report = new ReportEntity();
        report.setCode("old");
        report.setDsl(body);
        assertThrows(
                BusinessException.class,
                () -> ReportCompilation.validateWrite(report, null, k -> null));
    }

    @ParameterizedTest
    @ValueSource(strings = {"operations.block", "orderList.block", "budget.cellgrid", "reconciliation.cellgrid"})
    void lineageKeepsOnlyStructuralDependenciesForReaders(String file) throws Exception {
        var doc = read(file);
        var reader = ResultLineage.build(doc, false, 8, 3, java.util.Set.of());
        var designer = ResultLineage.build(doc, true, 8, 3, java.util.Set.of());
        assertEquals(8, reader.revision());
        assertEquals(3, reader.publication());
        assertEquals(designer.nodes().size(), reader.nodes().size());
        assertTrue(designer.nodes().stream().anyMatch(n -> n.field() != null));
        for (int i = 0; i < reader.nodes().size(); i++) {
            var n = reader.nodes().get(i);
            assertNull(n.shared());
            assertNull(n.field());
            assertNull(n.target());
            assertTrue(n.label() == null || n.label().matches("([0-9]+![A-Z]+)?[0-9]+"));
            assertEquals(designer.nodes().get(i).inputs(), n.inputs());
            for (int input : n.inputs()) assertTrue(0 <= input && input < i);
        }
        for (var step : compile(doc).steps()) {
            if (step.op() == Op.LAYOUT || step.op() == Op.READ) continue;
            var node = designer.nodes().stream().filter(n -> step.op().name().equals(n.kind())
                    && step.spec().path("id").asText().equals(n.target())).findFirst().orElseThrow();
            for (String edge : step.inputs())
                if (!edge.startsWith("read/"))
                    assertTrue(node.inputs().stream().map(designer.nodes()::get).anyMatch(n ->
                            edge.equals(n.kind().toLowerCase(java.util.Locale.ROOT) + "/" + n.target())));
        }
    }

    @Test
    void lineageDistinguishesConfiguredFromAppliedPredicates() throws Exception {
        var doc = read("operations.block");
        var configured = ResultLineage.draft(doc);
        var withoutRegion = ResultLineage.build(doc, true, 1, null, java.util.Set.of("period"));
        var withRegion = ResultLineage.build(doc, true, 1, null, java.util.Set.of("period", "region"));
        assertEquals(configured.nodes(), withRegion.nodes());
        assertEquals(1, withoutRegion.nodes().stream().filter(n -> n.kind().equals("FILTER")).count());
        assertEquals(2, withRegion.nodes().stream().filter(n -> n.kind().equals("FILTER")).count());
        assertTrue(withRegion.nodes().stream().anyMatch(n -> "regionId · @region".equals(n.label())));
        assertFalse(withoutRegion.nodes().stream().anyMatch(n -> "regionId · @region".equals(n.label())));
    }
}
