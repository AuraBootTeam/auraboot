package com.auraboot.framework.bi.report.layout;

import org.apache.poi.ss.usermodel.Workbook;
import org.apache.poi.ss.util.CellRangeAddress;
import org.apache.poi.ss.util.CellReference;
import org.apache.poi.xddf.usermodel.*;
import org.apache.poi.xddf.usermodel.chart.*;
import org.apache.poi.xssf.usermodel.*;

import java.util.*;

/** Resolve references after all sheets have received their physical addresses. */
final class WorkbookCharts {
    private record Pending(XSSFSheet sheet, GridArtwork.Placement placement) {}

    private final List<Pending> pending = new ArrayList<>();
    private final Map<GridArtwork.Source, XSSFCell> cells = new HashMap<>();
    private final Map<XSSFSheet, Integer> nextColumn = new IdentityHashMap<>();
    private final Map<String, String> aliases = new HashMap<>();
    private final Set<GridArtwork.Source> repeated = new HashSet<>();

    void register(PaperLayout.Box b, XSSFCell c) {
        var key = new GridArtwork.Source(b.id(), b.row(), b.column());
        if (cells.putIfAbsent(key, c) != null) repeated.add(key);
    }

    void collect(XSSFSheet sheet, PaperLayout.Page page) {
        nextColumn.put(sheet, page.widths().size());
        // Imported helper formulas are outside the print area. Recover the
        // original source for another export, but never flatten arithmetic.
        if (page.frame() != null)
            page.frame()
                    .formulas()
                    .forEach(
                            (id, expr) -> {
                                if ("cell".equals(expr.path("kind").asText())
                                        && !expr.path("spill").asBoolean())
                                    aliases.put(id, expr.path("cell").asText());
                            });
        for (var p : GridArtwork.ordered(page)) pending.add(new Pending(sheet, p));
    }

    private XSSFCell sourceCell(GridArtwork.Source source) {
        if (!cells.containsKey(source) && source.row().isEmpty() && source.col().isEmpty()) {
            String original = aliases.get(source.id());
            if (original != null) source = new GridArtwork.Source(original, List.of(), List.of());
        }
        return repeated.contains(source) ? null : cells.get(source);
    }

    private String ref(List<GridArtwork.Source> ids) {
        XSSFCell start = null, last = null;
        for (var id : ids) {
            var c = sourceCell(id);
            if (c == null) return null;
            if (start == null) start = c;
            else if (start.getSheet() != c.getSheet()
                    || !(start.getColumnIndex() == c.getColumnIndex()
                                    && c.getRowIndex() == last.getRowIndex() + 1
                            || start.getRowIndex() == c.getRowIndex()
                                    && c.getColumnIndex() == last.getColumnIndex() + 1))
                return null;
            last = c;
        }
        return start == null
                ? null
                : new CellRangeAddress(
                                start.getRowIndex(),
                                last.getRowIndex(),
                                start.getColumnIndex(),
                                last.getColumnIndex())
                        .formatAsString(start.getSheet().getSheetName(), true);
    }

    // A chart vector must address one rectangle. Only project the broken vectors;
    // direct references stay editable and do not consume extra columns.
    private String project(
            XSSFSheet sheet,
            List<GridArtwork.Source> sources,
            List<String> values,
            boolean category) {
        int col = nextColumn.get(sheet);
        PaperLayout.require(col < 16384, "CHART_LIMIT");
        nextColumn.put(sheet, col + 1);
        sheet.setColumnHidden(col, true);
        for (int i = 0; i < sources.size(); i++) {
            var row = sheet.getRow(i);
            if (row == null) row = sheet.createRow(i);
            var cell = row.createCell(col);
            var source = sources.get(i);
            String raw = values.get(i);
            // Never turn an absent measurement into Excel's zero for a blank reference.
            if (raw == null) continue;
            var target = sourceCell(source);
            if (target != null) {
                cell.setCellFormula(
                        new CellReference(
                                        target.getSheet().getSheetName(),
                                        target.getRowIndex(),
                                        target.getColumnIndex(),
                                        true,
                                        true)
                                .formatAsString());
            }
            // Repeated addresses and values outside the print area have no unique
            // workbook address. Keep only the value already visible in the figure.
            if (category) cell.setCellValue(raw);
            else cell.setCellValue(Double.parseDouble(raw));
        }
        return new CellRangeAddress(0, sources.size() - 1, col, col)
                .formatAsString(sheet.getSheetName(), true);
    }

    void write(XSSFWorkbook book) {
        for (var item : pending) {
            var p = item.placement;
            var f = p.figure();
            var anchor =
                    new XSSFClientAnchor(
                            0,
                            0,
                            0,
                            0,
                            p.col(),
                            p.row(),
                            p.col() + f.columns(),
                            p.row() + f.rows());
            var drawing = item.sheet.createDrawingPatriarch();
            if (f.categories().isEmpty()) {
                drawing.createPicture(
                        anchor,
                        book.addPicture(
                                Base64.getDecoder().decode(f.png()), Workbook.PICTURE_TYPE_PNG));
                continue;
            }
            var refs = new ArrayList<String>();
            boolean projected = false;
            for (int i = 0; i < f.sources().size(); i++) {
                var sources = f.sources().get(i);
                var ref = ref(sources);
                if (ref == null) {
                    projected = true;
                    ref =
                            project(
                                    item.sheet,
                                    sources,
                                    i == 0 ? f.categories() : f.series().get(i - 1).values(),
                                    i == 0);
                }
                refs.add(ref);
            }
            var chart = drawing.createChart(anchor);
            if (projected) chart.setPlotOnlyVisibleCells(false);
            chart.setTitleText(f.title());
            chart.setTitleOverlay(false);
            chart.getOrAddLegend().setPosition(LegendPosition.TOP);
            var text = chart.getCTChartSpace().addNewTxPr();
            text.addNewBodyPr();
            text.addNewLstStyle();
            var font = text.addNewP().addNewPPr().addNewDefRPr();
            font.addNewLatin().setTypeface("Noto Sans SC");
            font.addNewEa().setTypeface("Noto Sans SC");
            var categories =
                    XDDFDataSourcesFactory.fromArray(
                            f.categories().toArray(String[]::new), refs.getFirst());
            var axis = chart.createCategoryAxis(AxisPosition.BOTTOM);
            for (String side : List.of("left", "right")) {
                String limit = side.equals("left") ? f.threshold() : f.rightThreshold();
                if (limit == null && f.series().stream().noneMatch(s -> s.axis().equals(side)))
                    continue;
                boolean right = side.equals("right");
                var vertical =
                        chart.createValueAxis(right ? AxisPosition.RIGHT : AxisPosition.LEFT);
                vertical.setCrosses(right ? AxisCrosses.MAX : AxisCrosses.AUTO_ZERO);
                vertical.crossAxis(axis);
                if (!right || chart.getAxes().size() == 2) axis.crossAxis(vertical);
                for (String mark : List.of("bar", "line")) {
                    XDDFChartData data = null;
                    for (int i = 0; i < f.series().size(); i++) {
                        var s = f.series().get(i);
                        if (!s.mark().equals(mark) || !s.axis().equals(side)) continue;
                        if (data == null) {
                            data =
                                    chart.createData(
                                            mark.equals("line") ? ChartTypes.LINE : ChartTypes.BAR,
                                            axis,
                                            vertical);
                            if (data instanceof XDDFBarChartData bar) {
                                bar.setBarDirection(BarDirection.COL);
                                bar.setBarGrouping(
                                        switch (f.stack()) {
                                            case "percent" -> BarGrouping.PERCENT_STACKED;
                                            case "stacked" -> BarGrouping.STACKED;
                                            default -> BarGrouping.CLUSTERED;
                                        });
                                if (!f.stack().equals("none")) bar.setOverlap((byte) 100);
                            }
                        }
                        var values =
                                XDDFDataSourcesFactory.fromArray(
                                        s.values().stream()
                                                .map(v -> v == null ? null : Double.valueOf(v))
                                                .toArray(Double[]::new),
                                        refs.get(i + 1));
                        var entry = data.addSeries(categories, values);
                        entry.setTitle(s.label(), null);
                        var fill =
                                new XDDFSolidFillProperties(
                                        XDDFColor.from(
                                                HexFormat.of().parseHex(s.color().substring(1))));
                        var style = new XDDFShapeProperties();
                        if (mark.equals("line")) {
                            var line = new XDDFLineProperties();
                            line.setFillProperties(fill);
                            style.setLineProperties(line);
                        } else style.setFillProperties(fill);
                        entry.setShapeProperties(style);
                    }
                    if (data != null) {
                        chart.plot(data);
                        if (f.labels()) {
                            var plot = chart.getCTChart().getPlotArea();
                            if (mark.equals("line"))
                                plot.getLineChartArray(plot.sizeOfLineChartArray() - 1)
                                        .addNewDLbls()
                                        .addNewShowVal()
                                        .setVal(true);
                            else
                                plot.getBarChartArray(plot.sizeOfBarChartArray() - 1)
                                        .addNewDLbls()
                                        .addNewShowVal()
                                        .setVal(true);
                        }
                    }
                }
                if (limit != null) {
                    var guide =
                            (XDDFLineChartData) chart.createData(ChartTypes.LINE, axis, vertical);
                    boolean percent =
                            f.stack().equals("percent")
                                    && f.series().stream()
                                            .anyMatch(
                                                    s ->
                                                            s.axis().equals(side)
                                                                    && s.mark().equals("bar"));
                    double value = Double.parseDouble(limit) / (percent ? 100 : 1);
                    var entry =
                            (XDDFLineChartData.Series)
                                    guide.addSeries(
                                            categories,
                                            XDDFDataSourcesFactory.fromArray(
                                                    Collections.nCopies(
                                                                    f.categories().size(), value)
                                                            .toArray(Double[]::new)));
                    entry.setTitle((right ? "R · " : "L · ") + limit, null);
                    entry.setMarkerStyle(
                            f.categories().size() == 1 ? MarkerStyle.DASH : MarkerStyle.NONE);
                    var line = new XDDFLineProperties();
                    line.setFillProperties(
                            new XDDFSolidFillProperties(
                                    XDDFColor.from(
                                            HexFormat.of().parseHex(right ? "7e22ce" : "be123c"))));
                    line.setPresetDash(new XDDFPresetLineDash(PresetLineDash.DASH));
                    var style = new XDDFShapeProperties();
                    style.setLineProperties(line);
                    entry.setShapeProperties(style);
                    chart.plot(guide);
                }
            }
        }
    }
}
