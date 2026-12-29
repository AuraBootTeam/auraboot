package com.auraboot.framework.rag.service;

import java.io.IOException;
import java.util.*;
import org.apache.pdfbox.pdmodel.PDPage;
import org.apache.pdfbox.text.PDFTextStripper;
import org.apache.pdfbox.text.TextPosition;

/** Preserve the normal PDF text stream. Reconstruct only unambiguous, aligned parameter tables. */
final class PdfParameterTables extends PDFTextStripper {
    private record Cell(float x, float y, String text) {}
    private final List<Cell> cells = new ArrayList<>();
    private final List<String> tables = new ArrayList<>();

    PdfParameterTables() throws IOException { super(); }

    @Override
    protected void writeString(String text, List<TextPosition> positions) throws IOException {
        super.writeString(text,positions);
        if (!positions.isEmpty() && cells.size()<=3000 && !text.isBlank()) {
            var first = positions.getFirst();
            cells.add(new Cell(first.getXDirAdj(),first.getYDirAdj(),text.strip()));
        }
    }

    @Override
    protected void endPage(PDPage page) throws IOException {
        super.endPage(page);
        if (cells.size()<=3000 && tables.size()<500) extract();
        cells.clear();
    }

    List<String> tables() { return List.copyOf(tables); }

    private void extract() {
        cells.sort(Comparator.comparingDouble(Cell::y));
        List<List<Cell>> lines = new ArrayList<>();
        for (Cell cell : cells) {
            if (lines.isEmpty() || cell.y()-lines.getLast().getFirst().y()>2) lines.add(new ArrayList<>());
            lines.getLast().add(cell);
        }
        for (var line : lines) line.sort(Comparator.comparingDouble(Cell::x));
        for (int i=0;i<lines.size();i++) {
            var header = lines.get(i);
            if (header.size()<2 || header.size()>8 || !SpecificationTable.header(header.getFirst().text())) continue;
            List<List<String>> rows = new ArrayList<>();
            List<Cell> prior = header;
            for (int j=i+1;j<lines.size() && rows.size()<100;j++) {
                var row = lines.get(j);
                if (row.size()!=header.size() || row.getFirst().y()-prior.getFirst().y()>48
                        || SpecificationTable.header(row.getFirst().text())) break;
                boolean aligned = true;
                for (int c=0;c<row.size();c++) {
                    if (c>0 && row.get(c).x()-row.get(c-1).x()<20) aligned=false;
                    if (Math.abs(prior.get(c).x()-row.get(c).x())>(prior==header?90:16)) aligned=false;
                }
                if (!aligned) break;
                rows.add(row.stream().map(Cell::text).toList());
                prior=row;
            }
            if (rows.size()<2) continue;
            if (SpecificationTable.modelLabel(header.getFirst().text())
                    && rows.stream().allMatch(row -> SpecificationTable.validModel(row.getFirst()))) {
                for (var row : rows) {
                    List<String> entries = new ArrayList<>();
                    for (int column=1;column<header.size();column++)
                        entries.add(header.get(column).text()+"\t"+row.get(column));
                    if (tables.size()<500)
                        tables.add(SpecificationTable.encode(row.getFirst(),"PDF p."+getCurrentPageNo(),entries));
                }
                continue;
            }
            if (rows.stream().filter(r -> SpecificationTable.modelLabel(r.getFirst())).count()>1) continue;
            for (int column=1;column<header.size();column++) {
                String subject=header.get(column).text();
                List<String> entries = new ArrayList<>();
                for (var row : rows) {
                    if (SpecificationTable.modelLabel(row.getFirst())) subject=row.get(column);
                    else entries.add(row.getFirst()+"\t"+row.get(column));
                }
                if (entries.size()>=1 && SpecificationTable.validModel(subject) && tables.size()<500)
                    tables.add(SpecificationTable.encode(subject,"PDF p."+getCurrentPageNo(),entries));
            }
        }
    }
}
