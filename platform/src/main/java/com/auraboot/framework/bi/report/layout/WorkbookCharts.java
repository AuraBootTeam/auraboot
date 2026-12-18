package com.auraboot.framework.bi.report.layout;

import org.apache.poi.ss.usermodel.Workbook;
import org.apache.poi.ss.util.CellRangeAddress;
import org.apache.poi.xddf.usermodel.*;
import org.apache.poi.xddf.usermodel.chart.*;
import org.apache.poi.xssf.usermodel.*;

import java.util.*;

/** Resolve references after all sheets have received their physical addresses. */
final class WorkbookCharts {
    private record Pending(XSSFSheet sheet, GridArtwork.Placement placement) {}

    private final List<Pending> pending = new ArrayList<>();
    private final Map<GridArtwork.Source, XSSFCell> cells = new HashMap<>();
    private final Set<GridArtwork.Source> repeated = new HashSet<>();

    void register(PaperLayout.Box b, XSSFCell c) {
        var key = new GridArtwork.Source(b.id(), b.row(), b.column());
        if (cells.putIfAbsent(key, c) != null) repeated.add(key);
    }

    void collect(XSSFSheet sheet, PaperLayout.Page page) {
        for (var p : GridArtwork.ordered(page)) pending.add(new Pending(sheet, p));
    }

    private String ref(List<GridArtwork.Source> ids) {
        XSSFCell start = null, last = null;
        for (var id : ids) {
            var c = cells.get(id);
            if (c == null || repeated.contains(id)) return null;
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
            var refs = f.sources().stream().map(this::ref).toList();
            if (refs.stream().anyMatch(Objects::isNull)) {
                drawing.createPicture(
                        anchor,
                        book.addPicture(
                                Base64.getDecoder().decode(f.png()), Workbook.PICTURE_TYPE_PNG));
                continue;
            }
            var chart = drawing.createChart(anchor);
            chart.setTitleText(f.title());
            chart.setTitleOverlay(false);
            chart.getOrAddLegend().setPosition(LegendPosition.BOTTOM);
            var categories =
                    XDDFDataSourcesFactory.fromArray(
                            f.categories().toArray(String[]::new), refs.getFirst());
            var axis = chart.createCategoryAxis(AxisPosition.BOTTOM);
            for (String side : List.of("left", "right")) {
                if (f.series().stream().noneMatch(s -> s.axis().equals(side))) continue;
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
                    if (data != null) chart.plot(data);
                }
            }
        }
    }
}
