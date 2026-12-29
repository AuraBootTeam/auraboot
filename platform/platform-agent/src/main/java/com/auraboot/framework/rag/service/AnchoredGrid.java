package com.auraboot.framework.rag.service;

import com.auraboot.framework.rag.service.PdfParameterTables.Cell;
import java.util.*;
import java.util.regex.Pattern;

/** Project model columns by position. A missing cell must never shift subsequent columns. */
final class AnchoredGrid {
    private AnchoredGrid() {}
    private static final Pattern VALUE=Pattern.compile("[±+−<>≤≥-]?[0-9][0-9.,~～–—±×+/%μµΩ℃°a-zA-Z -]{0,58}");
    private static final Pattern LABEL=Pattern.compile("[\\p{IsHan}a-zA-Z][\\p{IsHan}a-zA-Z /（）()_-]{1,32}");

    static void extract(List<List<Cell>> lines,int page,List<String> tables) {
        if (lines.size()>350) return;
        for (int i=0;i<lines.size();i++) {
            var head=lines.get(i);
            if (head.size()<3 || head.size()>25 || !SpecificationTable.header(head.getFirst().text())) continue;
            var columns=head.subList(1,head.size());
            if (columns.stream().anyMatch(c->!SpecificationTable.validModel(c.text()) || ParameterAxis.isAxis(c.text()))
                    || columns.stream().map(c->c.text().toUpperCase(Locale.ROOT)).distinct().count()!=columns.size()) continue;
            float gap=Float.MAX_VALUE;
            for (int k=1;k<columns.size();k++) gap=Math.min(gap,columns.get(k).x()-columns.get(k-1).x());
            if (gap<24) continue;
            var facts=new LinkedHashMap<String,List<String>>();
            float labelX=-1;
            int full=0;
            for (int j=i+1;j<lines.size() && j<=i+90;j++) {
                var row=lines.get(j);
                var left=row.getFirst();
                if (left.y()-lines.get(j-1).getFirst().y()>40 || SpecificationTable.header(left.text())) break;
                // A separate gutter label spans rows. Do not treat conditions or footnotes as labels.
                if (row.size()==1 && left.x()<labelX-12 && left.text().matches("输入|输出|机械|环境|保护|电气")) continue;
                if (row.size()==head.size() && left.text().matches(".+备注 *[0-9]+")
                        && Math.abs(left.x()-labelX)<8) continue;
                if (row.size()<3 || row.size()>head.size() || !LABEL.matcher(left.text()).matches()
                        || left.text().matches(".*(?:例外|除外|条件|仅限|若|注|工况).*")) break;
                if (labelX<0) labelX=left.x();
                if (Math.abs(left.x()-labelX)>8 || labelX>=columns.getFirst().x()-15) break;
                Map<String,String> bound=new LinkedHashMap<>();
                for (Cell cell:row.subList(1,row.size())) {
                    if (!VALUE.matcher(cell.text()).matches()) break;
                    Cell anchor=columns.stream().min(Comparator.comparingDouble(c->Math.abs(c.x()-cell.x()))).orElseThrow();
                    if (Math.abs(anchor.x()-cell.x())>gap*0.36 || bound.put(anchor.text(),cell.text())!=null) break;
                }
                if (bound.size()!=row.size()-1) break;
                if (bound.size()==columns.size()) full++;
                bound.forEach((id,value)->facts.computeIfAbsent(id,k->new ArrayList<>()).add(left.text()+"\t"+value));
            }
            if (full<2 || tables.size()+facts.size()>500) continue;
            String location="PDF p."+page;
            facts.forEach((model,rows)->{
                String prefix=SpecificationTable.encode(model,location,List.of());
                var existing=new HashSet<String>();
                tables.stream().filter(t->t.startsWith(prefix)).forEach(t->t.lines().forEach(existing::add));
                rows.removeIf(existing::contains);
                if (!rows.isEmpty()) tables.add(SpecificationTable.encode(model,location,rows));
            });
        }
    }
}
