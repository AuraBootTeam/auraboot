package com.auraboot.framework.rag.service;

import java.io.IOException;
import java.util.*;
import org.apache.pdfbox.pdmodel.PDPage;
import org.apache.pdfbox.text.PDFTextStripper;
import org.apache.pdfbox.text.TextPosition;

/** Preserve the normal PDF text stream. Reconstruct only unambiguous, aligned parameter tables. */
final class PdfParameterTables extends PDFTextStripper {
    record Cell(float x, float y, String text) {}
    private final AlignedTableCursor aligned=new AlignedTableCursor();
    private final CoordinateTable geometry=new CoordinateTable();
    private final ModelColumns columns=new ModelColumns();
    private final List<Cell> cells = new ArrayList<>();
    private final List<String> tables = new ArrayList<>();

    private final List<PdfPageAnalysis.Page> pages=new ArrayList<>();
    private int offset;
    private static final org.slf4j.Logger LOG=org.slf4j.LoggerFactory.getLogger(PdfParameterTables.class);
    String analyze(org.apache.pdfbox.pdmodel.PDDocument doc) throws IOException {
        var buffer=new java.io.StringWriter();
        writeText(doc,buffer);
        return PdfPageAnalysis.apply(doc,buffer.toString(),pages,tables);
    }

    PdfParameterTables() throws IOException { super(); }

    @Override
    protected void writeString(String text, List<TextPosition> positions) throws IOException {
        super.writeString(text,positions);
        columns.add(positions);
        geometry.add(positions);
        if (!positions.isEmpty() && positions.getFirst().getDir()==0 && cells.size()<=3000 && !text.isBlank()) {
            // A PDF content stream may concatenate the rightmost unit and the next model.
            if (positions.size()==text.length()) {
                for(int i=1;i<positions.size();i++) {
                    var part=positions.get(i);
                    if (part.getXDirAdj()+30<positions.get(i-1).getXDirAdj()) {
                        var start=positions.getFirst();
                        cells.add(new Cell(start.getXDirAdj(),start.getYDirAdj(),text.substring(0,i).strip()));
                        cells.add(new Cell(part.getXDirAdj(),part.getYDirAdj(),text.substring(i).strip()));
                        return;
                    }
                }
            }
            var first = positions.getFirst();
            cells.add(new Cell(first.getXDirAdj(),first.getYDirAdj(),text.strip()));
        }
    }

    @Override
    protected void endPage(PDPage page) throws IOException {
        super.endPage(page);
        int count=tables.size();
        if (cells.size()<=3000 && tables.size()<500) extract(page);
        else aligned.page(getCurrentPageNo(),List.of(),tables);
        columns.finish(getCurrentPageNo(),tables);
        if (output instanceof java.io.StringWriter writer) {
            String layer=writer.getBuffer().substring(offset);
            geometry.finish(getCurrentPageNo(),layer,tables);
            if (tables.size()>count) LOG.debug("Native PDF page {} projected {} blocks",getCurrentPageNo(),tables.size()-count);
            pages.add(PdfPageAnalysis.describe(getCurrentPageNo(),offset,layer,tables.size()>count));
            offset+=layer.length();
        }
        cells.clear();
    }

    List<String> tables() { return List.copyOf(tables); }

    /** A single label can be vertically centered next to an aligned list of model:value cells. */
    private void extractSpanningLabels() {
        List<Cell> run = new ArrayList<>();
        for (Cell cell : cells) {
            int colon = separator(cell.text());
            if (colon<1 || !SpecificationTable.validModel(cell.text().substring(0,colon).strip())) continue;
            if (!run.isEmpty()) {
                float gap=cell.y()-run.getLast().y();
                if (Math.abs(cell.x()-run.getFirst().x())>3 || gap<4 || gap>36
                        || (run.size()>1 && Math.abs(gap-(run.get(1).y()-run.getFirst().y()))>2)) {
                    projectRun(run);
                    run.clear();
                }
            }
            run.add(cell);
        }
        projectRun(run);
    }

    private static int separator(String s) {
        int index=s.indexOf(':');
        return index<0 ? s.indexOf('：') : index;
    }

    private void projectRun(List<Cell> run) {
        if (run.size()<3 || run.size()>50 || tables.size()+run.size()>500) return;
        Cell first=run.getFirst(), last=run.getLast();
        float center=(first.y()+last.y())/2;
        String label=null;
        for (Cell candidate:cells) {
            if (candidate.y()<first.y()-1 || candidate.y()>last.y()+1 || run.contains(candidate)) continue;
            if (label!=null || first.x()-candidate.x()<24 || Math.abs(candidate.y()-center)>2
                    || !candidate.text().matches("[\\p{IsHan}a-zA-Z][\\p{IsHan}a-zA-Z /()（）.-]{1,35}")) return;
            label=candidate.text();
        }
        if (label==null) return;
        Map<String,String> values=new LinkedHashMap<>();
        for (Cell cell:run) {
            int index=separator(cell.text());
            String model=cell.text().substring(0,index).strip();
            String value=cell.text().substring(index+1).strip();
            if (!value.matches("[±+−-]?[0-9].{0,65}") || values.putIfAbsent(model,value)!=null) return;
        }
        for (var entry:values.entrySet()) {
            tables.add(SpecificationTable.encode(entry.getKey(),"PDF p."+getCurrentPageNo(),
                    List.of(label+"\t"+entry.getValue())));
        }
    }

    private void extract(PDPage page) {
        cells.sort(Comparator.comparingDouble(Cell::y));
        extractSpanningLabels();
        List<List<Cell>> lines = new ArrayList<>();
        for (Cell cell : cells) {
            if (lines.isEmpty() || cell.y()-lines.getLast().getFirst().y()>2) lines.add(new ArrayList<>());
            lines.getLast().add(cell);
        }
        for (var line : lines) line.sort(Comparator.comparingDouble(Cell::x));
        RangeMatrix.project(getCurrentPageNo(),lines,tables);
        aligned.page(getCurrentPageNo(),lines,tables);
        NativeFactGrid.project(page,getCurrentPageNo(),lines,tables);
        ChannelGrid.extract(lines,getCurrentPageNo(),tables);
        PageSpecs.extract(lines,getCurrentPageNo(),tables);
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
