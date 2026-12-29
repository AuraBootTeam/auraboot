package com.auraboot.framework.rag.service;

import com.auraboot.framework.rag.service.PdfParameterTables.Cell;
import java.util.*;
import java.util.regex.Pattern;
import org.apache.pdfbox.text.TextPosition;

/** Read grouped model columns from physical glyph positions, independently of PDF drawing order. */
final class ModelColumns {
    private static final Pattern GROUP=Pattern.compile("(?i)(?:通道|channels?)?CH[0-9]+(?:[&、,，/](?:CH)?[0-9]+)*");
    private static final Pattern PAIR=Pattern.compile("([\\p{IsHan}]{2,8})[:：](.+)");
    private static final Pattern NUMBER=Pattern.compile("[≤≥±<>+−0-9.-][0-9.±+~～至%μµΩ℃a-zA-Z−-]{0,48}");
    private final List<Cell> cells=new ArrayList<>();

    void add(List<TextPosition> positions) {
        if (cells.size()>3000) return;
        TextPosition start=null,prev=null;
        StringBuilder run=new StringBuilder();
        for (var p:positions) {
            if (p.getUnicode()==null) continue;
            if (prev!=null && (Math.abs(p.getYDirAdj()-prev.getYDirAdj())>2
                    || Math.abs(p.getXDirAdj()-prev.getXDirAdj()-prev.getWidthDirAdj())>9)) {
                flush(start,run);
                if (cells.size()>3000) return;
                start=null;
            }
            if (start==null) start=p;
            run.append(p.getUnicode());
            prev=p;
        }
        flush(start,run);
    }

    private void flush(TextPosition start,StringBuilder run) {
        if (start!=null && !run.toString().isBlank())
            cells.add(new Cell(start.getXDirAdj(),start.getYDirAdj(),run.toString().strip()));
        run.setLength(0);
    }

    void finish(int page,List<String> tables) {
        if (cells.size()<=3000 && tables.size()<500) {
            cells.sort(Comparator.comparingDouble(Cell::y).thenComparingDouble(Cell::x));
            List<List<Cell>> lines=new ArrayList<>();
            for (var c:cells) {
                if (lines.isEmpty() || c.y()-lines.getLast().getFirst().y()>2) lines.add(new ArrayList<>());
                lines.getLast().add(c);
            }
            for (var line:lines) line.sort(Comparator.comparingDouble(Cell::x));
            extract(lines,page,tables);
            TableHierarchy.extract(lines,page,tables);
            UnitGrid.extract(lines,page,tables);
            AnchoredGrid.extract(lines,page,tables);
            RowRegions.extract(lines,page,tables);
            PropertyPanels.extract(lines,page,tables);
        }
        cells.clear();
    }

    static void extract(List<List<Cell>> lines,int page,List<String> tables) {
        for (int i=0;i+3<lines.size();i++) {
            var header=lines.get(i);
            if (header.size()<3 || header.size()>9 || lines.get(i+1).size()!=1) continue;
            String group=lines.get(i+1).getFirst().text().replace(" ","");
            if (!GROUP.matcher(group).matches()) continue;
            var models=header.subList(1,header.size());
            if (models.stream().anyMatch(c->!SpecificationTable.validModel(c.text()) || ParameterAxis.isAxis(c.text()))
                    || models.stream().map(c->c.text().toUpperCase(Locale.ROOT)).distinct().count()!=models.size()) continue;
            float gap=Float.MAX_VALUE;
            for (int k=1;k<models.size();k++) gap=Math.min(gap,models.get(k).x()-models.get(k-1).x());
            if (gap<50 || header.getFirst().x()+20>=models.getFirst().x()) continue;
            var batch=new ArrayList<String>();
            for (int j=i+2;j<lines.size() && j<=i+60;j++) {
                var row=lines.get(j);
                if (Math.abs(row.getFirst().x()-header.getFirst().x())>6
                        || row.getFirst().y()-lines.get(j-1).getFirst().y()>35) break;
                String label=row.getFirst().text();
                if (!label.matches("[\\p{IsHan}a-zA-Z]{2,20}(?:[（(][^（）()]{1,30}[）)])?")) break;
                int width=(row.size()-1)/models.size();
                if (width<1 || width>3 || row.size()!=1+models.size()*width) break;
                var line=new ArrayList<String>();
                var fields=new ArrayList<String>();
                for (int m=0;m<models.size();m++) {
                    Cell model=models.get(m);
                    for (int k=0;k<width;k++) {
                        Cell cell=row.get(1+m*width+k);
                        if (Math.abs(cell.x()-model.x())>=gap*0.48) break;
                        String value=cell.text().replace(" ","");
                        var pair=PAIR.matcher(value);
                        String dimension="";
                        if (pair.matches()) { dimension=pair.group(1); value=pair.group(2); }
                        if (width>1 && dimension.isEmpty() || !NUMBER.matcher(value).matches()) break;
                        if (m==0) fields.add(dimension);
                        else if (fields.size()!=width || !fields.get(k).equals(dimension)) break;
                        String entry="§ "+group+" "+dimension+label+" "+value+"\t—";
                        if (width==1 && dimension.isEmpty() && ParameterAxis.qualified(label,"")!=null
                                && ParameterAxis.unitsMatch(label,value)) {
                            line.add(SpecificationTable.encode(model.text(),"PDF p."+page,List.of(
                                    label+"\t"+value+" · "+group,entry)));
                            continue;
                        }
                        line.add(SpecificationTable.encode(model.text(),"PDF p."+page,List.of(entry)));
                    }
                }
                if (line.size()==row.size()-1 && new HashSet<>(fields).size()==width) batch.addAll(line);
            }
            if (batch.size()>=2*models.size() && tables.size()+batch.size()<=500) tables.addAll(batch);
        }
    }
}
