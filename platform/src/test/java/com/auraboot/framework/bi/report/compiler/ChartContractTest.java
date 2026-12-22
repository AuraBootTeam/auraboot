package com.auraboot.framework.bi.report.compiler;

import static com.auraboot.framework.bi.report.compiler.ReportCompiler.*;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.node.ObjectNode;

import org.junit.jupiter.api.Test;

class ChartContractTest {
    private ObjectNode sample(String kind) throws Exception {
        try (var in = getClass().getResourceAsStream("/report/v2.1/charts." + kind + ".json")) {
            return (ObjectNode) JSON.readTree(in);
        }
    }

    @Test
    void regionLayersFollowDeclaredDimensionsAndRejectAmbiguousLabels() throws Exception {
        for (String kind : new String[] {"cellgrid", "block"}) {
            var d = sample(kind);
            var chart = (ObjectNode) d.at("/charts/0");
            chart.put("mark", "region");
            chart.remove("channels");
            var regions = chart.putArray("regions");
            var region =
                    regions.addObject()
                            .put("key", "330100")
                            .put("label", "Hangzhou")
                            .put("level", chart.at("/levels/0").asText());
            region.set("rings", JSON.readTree("[[[119,29],[120,29],[120,30],[119,29]]]"));
            regions.add(region.deepCopy());
            compile(d);
            region.put("level", "notDeclared");
            reject(d, "CHART_REGION_LEVEL");
            region.put("level", chart.at("/levels/0").asText());
            region.put("label", "Other");
            reject(d, "CHART_REGION_KEY");
        }
    }

    @Test
    void crossMode() throws Exception {
        for (String kind : new String[] {"cellgrid", "block"}) {
            var d = sample(kind);
            compile(d);
            var r = (ObjectNode) d.at("/panel/rules/0");
            r.put("event", "brush");
            compile(d);
            r.put("event", "drill");
            compile(d);
            r.put("source", "deletedChart");
            reject(d, "PANEL_SOURCE");
        }
    }

    @Test
    void gridVectors() throws Exception {
        try (var in = getClass().getResourceAsStream("/report/v2.1/figures.cellgrid.json")) {
            var doc = (ObjectNode) JSON.readTree(in);
            compile(doc);
            var chart = (ObjectNode) doc.at("/layout/cells/7/chart");
            chart.put("categoryEnd", doc.at("/layout/tabs/0/layout/cells/0/id").asText());
            reject(doc, "CHART_RANGE");
            chart.remove("categoryEnd");
            chart.put("titleCell", "gone");
            reject(doc, "CHART_TITLE");
        }
    }

    private void reject(ObjectNode d, String msg) {
        assertEquals(msg, assertThrows(Failure.class, () -> compile(d)).getMessage());
    }

    @Test
    void childBoundaryReferencesThePreviousLevel() throws Exception {
        var doc = sample("block");
        var chart = (ObjectNode) doc.at("/charts/0");
        chart.put("mark", "region");
        var regions = chart.putArray("regions");
        var parent =
                regions.addObject().put("key", "25").put("level", chart.at("/levels/0").asText());
        parent.set("rings", JSON.readTree("[[[1,2],[3,4],[1,3],[1,2]]]"));
        var child =
                parent.deepCopy()
                        .put("key", "25025")
                        .put("parent", "25")
                        .put("level", chart.at("/levels/1").asText());
        regions.add(child);
        compile(doc);
        child.put("parent", "44");
        reject(doc, "CHART_REGION_PARENT");
        child.put("parent", "25");
        parent.put("parent", "25");
        reject(doc, "CHART_REGION_PARENT");
    }

    @Test
    void scopeAndType() throws Exception {
        var d = sample("block");
        var c = (ObjectNode) d.at("/charts/0");
        c.put("field", "e2et_order_remark");
        reject(d, "CHART_NUMBER");
        c.put("aggregate", "count");
        reject(d, "CHART_COUNT");
        c.remove("field");
        compile(d);
        c.putArray("levels").add("invisibleField");
        reject(d, "CHART_LEVEL");
        c.put("dataset", "unknown");
        reject(d, "CHART_DATASET");
    }

    @Test
    void disjointNamesAndBudgets() throws Exception {
        var d = sample("cellgrid");
        var c = (ObjectNode) d.at("/charts/0");
        c.put("id", "share");
        reject(d, "CHART_ID");
        d.put("chartRefreshSeconds", 1);
        reject(d, "SCHEMA");
        d.put("chartRefreshSeconds", 60);
        c.putArray("levels").add("x").add("x");
        reject(d, "SCHEMA");
    }

    @Test
    void cellArtworkAndNativeChartsHaveDistinctSources() throws Exception {
        var doc = sample("cellgrid");
        var cell = (ObjectNode) doc.at("/layout/cells/0");
        var target = doc.at("/layout/cells/1/id").asText();
        var chart = cell.putObject("chart");
        chart.put("category", cell.path("id").asText());
        chart.putArray("series").addObject().put("source", target).put("label", "Orders")
                .put("axis", "left").put("mark", "line").put("color", "#123456");
        var nodes = ResultLineage.draft(doc).nodes();
        var artwork = nodes.stream().filter(n -> "GRID_CHART".equals(n.kind())).findFirst().orElseThrow();
        assertEquals(2, artwork.inputs().size());
        assertTrue(artwork.inputs().stream().map(nodes::get).anyMatch(n -> target.equals(n.target())));
        var nativeChart = nodes.stream().filter(n -> "CHART".equals(n.kind())).findFirst().orElseThrow();
        assertTrue(nativeChart.inputs().stream().map(nodes::get).anyMatch(n -> "FIELD".equals(n.kind())));
    }
}
