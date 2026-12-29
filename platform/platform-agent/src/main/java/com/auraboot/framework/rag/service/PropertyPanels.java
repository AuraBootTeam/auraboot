package com.auraboot.framework.rag.service;

import com.auraboot.framework.rag.service.PdfParameterTables.Cell;
import java.util.*;
import java.util.regex.Pattern;

/** Repeated label/value lanes below adjacent section titles, with one explicit page model. */
final class PropertyPanels {
    private PropertyPanels() {}
    private static final Pattern HEADING=Pattern.compile("[\\p{IsHan}]{1,8}(?:规格|参数|特性|指标)");
    private static final Pattern LABEL=Pattern.compile("[\\p{IsHan}a-zA-Z]{2,18}");
    private static final Pattern VALUE=Pattern.compile("[<>≤≥±+−0-9-][0-9.(）()（~～—±+/%μµΩ℃°×a-zA-Z@ -]{0,50}");

    static void extract(List<List<Cell>> lines,int page,List<String> tables) {
        if (lines.size()<5 || lines.size()>220 || tables.size()>=500) return;
        var starts=lines.stream().limit(6).filter(row->row.size()>=2 && row.size()<=4
                && row.stream().allMatch(c->HEADING.matcher(c.text()).matches())).findFirst();
        if (starts.isEmpty()) return;
        var lanes=starts.get();
        var keys=lines.stream().flatMap(List::stream).filter(c->SpecificationTable.modelLabel(c.text())).toList();
        if (keys.size()!=1 || keys.getFirst().y()<lanes.getFirst().y() || keys.getFirst().y()>lanes.getFirst().y()+60) return;
        Map<Cell,Float> anchors=new HashMap<>();
        String model=null;
        List<String> rows=new ArrayList<>();
        for (var line:lines) {
            if (line.getFirst().y()<=lanes.getFirst().y()) continue;
            if (line.getFirst().y()>lanes.getFirst().y()+320) break;
            for (int j=0;j<lanes.size();j++) {
                Cell lane=lanes.get(j);
                float end=j+1<lanes.size()?lanes.get(j+1).x()-5:Float.MAX_VALUE;
                var region=line.stream().filter(c->c.x()>=lane.x()-4 && c.x()<end).toList();
                if (region.size()<2 || region.size()>4 || region.getFirst().x()>lane.x()+16) continue;
                String label=region.getFirst().text();
                var value=region.get(1);
                if (!LABEL.matcher(label).matches() || value.x()-lane.x()<32) continue;
                if (SpecificationTable.modelLabel(label)) {
                    if (region.size()!=2 || !SpecificationTable.validModel(value.text())) return;
                    model=value.text();
                    continue;
                }
                if (model==null || label.matches(".*(?:条件|除外|例外|注意|备注|仅限).*")) continue;
                String v=value.text();
                if (region.size()>2) {
                    String joined=String.join("",region.subList(1,region.size()).stream().map(Cell::text).toList()).replace(" ","");
                    if (!joined.matches("[-+0-9.]+°C[~～—][-+0-9.]+°C")) continue;
                    v=joined;
                }
                if (!VALUE.matcher(v).matches()) continue;
                float x=anchors.computeIfAbsent(lane,k->value.x());
                if (Math.abs(x-value.x())>7) continue;
                v=v.replaceAll(" +@ *","(@");
                if (v.contains("(@") && !v.endsWith(")")) v+=")";
                rows.add(label+"\t"+v);
            }
        }
        if (rows.size()>=4 && anchors.size()>=2 && rows.size()<60)
            tables.add(SpecificationTable.encode(model,"PDF p."+page,rows));
    }
}
