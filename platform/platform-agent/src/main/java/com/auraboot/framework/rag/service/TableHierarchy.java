package com.auraboot.framework.rag.service;

import com.auraboot.framework.rag.service.PdfParameterTables.Cell;
import java.util.*;
import java.util.regex.Pattern;

/** Derive complete records within a page. A common row never overrides a model-specific value. */
final class TableHierarchy {
    private TableHierarchy() {}
    private static final Pattern SERIES=Pattern.compile("(?i)^(.+?) *(?:系列|series)$");
    private static final Pattern COMMON=Pattern.compile("(?i)(?:一般|通用|公共|共同|基本|主要|产品|技术)(?:规格|参数|指标|特性)|(?:general|common) +specifications?");
    private static final Pattern LABEL=Pattern.compile("[\\p{IsHan}a-zA-Z][\\p{IsHan}a-zA-Z /（）()._-]{1,35}");
    private static final Pattern GROUP=Pattern.compile("(?i)^(CH[0-9]{1,3}|通道[0-9]{1,3}) *(输入|输出)?(?:特性|参数|规格)?$");
    private static final Pattern RISK=Pattern.compile("除非|除外|例外|仅限|另见|禁止|[＊*†`\\t]|(?i:\\b(?:unless|except|only)\\b)");
    private static final Pattern KV=Pattern.compile("^([^:：]{2,24})[:：](.{1,95})$");

    static void extract(List<List<Cell>> lines,int page,List<String> tables) {
        if (lines.size()>350 || tables.size()>=500) return;
        Set<String> series=new LinkedHashSet<>();
        for (var line:lines) for (var cell:line) {
            var m=SERIES.matcher(cell.text());
            if (m.matches() && SpecificationTable.validModel(m.group(1).strip())) series.add(m.group(1).strip());
        }
        String parent=series.size()==1 ? series.iterator().next() : null;
        Set<String> children=new LinkedHashSet<>();
        List<String> shared=new ArrayList<>();
        String location="PDF p."+page;
        for (int i=0;i<lines.size();i++) {
            var row=lines.get(i);
            if (row.size()==1 && COMMON.matcher(row.getFirst().text()).matches()) {
                if (parent!=null) for (String entry:common(lines,i)) shared.add(entry+" · "+parent+"系列");
                continue;
            }
            if (row.size()<3 || row.size()>10 || !LABEL.matcher(row.getFirst().text()).matches()) continue;
            var heads=row.subList(1,row.size());
            if (heads.stream().anyMatch(c->!SpecificationTable.validModel(c.text()) || ParameterAxis.isAxis(c.text()))) continue;
            if (heads.stream().map(c->c.text().toUpperCase(Locale.ROOT)).distinct().count()!=heads.size()) continue;
            float gap=Float.MAX_VALUE;
            for (int j=1;j<heads.size();j++) gap=Math.min(gap,heads.get(j).x()-heads.get(j-1).x());
            if (gap<40) continue;
            for (var h:heads) children.add(h.text());
            matrix(lines,i,heads,gap,location,parent,shared,tables);
        }
        if (parent==null || shared.isEmpty()) return;
        add(parent,location,shared,tables);
        // Only explicit common specifications apply to all children, never one model's private row.
        var commonRows=shared.stream().filter(s->s.endsWith(" · "+parent+"系列")).toList();
        for (String model:children) if (family(model).equals(family(parent))) add(model,location,commonRows,tables);
    }

    private static String family(String s) {
        return s.toUpperCase(Locale.ROOT).replaceFirst("[0-9].*$","");
    }

    private static void add(String id,String location,List<String> rows,List<String> tables) {
        if (!rows.isEmpty() && tables.size()<500) {
            String block=SpecificationTable.encode(id,location,rows);
            if (!tables.contains(block)) tables.add(block);
        }
    }

    private static List<String> common(List<List<Cell>> lines,int start) {
        List<String> result=new ArrayList<>();
        float x=-1;
        for (int j=start+1;j<lines.size() && j<=start+40;j++) {
            var row=lines.get(j);
            if (row.size()!=2 || row.getFirst().y()-lines.get(j-1).getFirst().y()>40) break;
            var a=row.getFirst(); var b=row.getLast();
            if (x<0) x=a.x();
            if (Math.abs(x-a.x())>7 || b.x()-x<35 || !LABEL.matcher(a.text()).matches()
                    || b.text().length()>135 || RISK.matcher(b.text()).find()) break;
            result.add(a.text()+"\t"+b.text());
            for (var pair:b.text().split("[；;]")) {
                var m=KV.matcher(pair.strip());
                if (m.matches() && LABEL.matcher(m.group(1)).matches())
                    result.add(m.group(1)+"\t"+m.group(2)+" · "+a.text());
            }
        }
        return result.size()>=2 ? result : List.of();
    }

    private static void matrix(List<List<Cell>> lines,int start,List<Cell> heads,float gap,String location,
                               String parent,List<String> shared,List<String> tables) {
        float left=lines.get(start).getFirst().x();
        var ordinary=new LinkedHashMap<String,List<String>>();
        for (Cell c:heads) ordinary.put(c.text(),new ArrayList<>());
        boolean grouped=false;
        for (int i=start+1;i<lines.size() && i<=start+100;i++) {
            var row=lines.get(i);
            var a=row.getFirst();
            if (a.y()-lines.get(i-1).getFirst().y()>42) break;
            if (row.size()==1) {
                if (Math.abs(a.x()-left)>8 || !a.text().matches("(?i).*(?:CH[0-9]|通道[0-9]).*")) break;
                grouped=true;
                var group=GROUP.matcher(a.text());
                if (group.matches()) span(lines,i,heads,gap,group.group(1),group.group(2),location,tables);
                continue;
            }
            if (Math.abs(a.x()-left)>8) continue;
            if (row.size()!=heads.size()+1 || !LABEL.matcher(a.text()).matches()) continue;
            var values=row.subList(1,row.size());
            if (!aligned(values,heads,gap)) continue;
            if (!grouped) {
                for (int j=0;j<heads.size();j++) ordinary.get(heads.get(j).text()).add(a.text()+"\t"+values.get(j).text());
            }
            if (parent!=null && heads.stream().allMatch(h->family(h.text()).equals(family(parent)))
                    && values.stream().map(Cell::text).distinct().count()==1 && !grouped)
                shared.add(a.text()+"\t"+values.getFirst().text()+" · "+String.join("/",ordinary.keySet()));
            if (grouped && parent!=null && heads.stream().allMatch(h->family(h.text()).equals(family(parent)))
                    && values.stream().map(Cell::text).distinct().count()==1
                    && !values.getFirst().text().matches(".*[0-9] *(?:[mμk]?[VAW]|%|Hz|℃).*")
                    && a.text().matches(".*(?:接口|协议|通信|通讯|连接器|颜色|材料|认证).*"))
                shared.add(a.text()+"\t"+values.getFirst().text()+" · "+String.join("/",ordinary.keySet()));
        }
        ordinary.forEach((id,rows)->{ if (rows.size()>=2) add(id,location,rows,tables); });
    }

    private static boolean aligned(List<Cell> values,List<Cell> heads,float gap) {
        if (values.size()!=heads.size()) return false;
        for (int j=0;j<values.size();j++) {
            var c=values.get(j);
            if (Math.abs(c.x()-heads.get(j).x())>=gap*.46 || c.text().length()>100 || RISK.matcher(c.text()).find()) return false;
        }
        return true;
    }

    private static void span(List<List<Cell>> lines,int anchor,List<Cell> heads,float gap,String axis,
                             String role,String location,List<String> tables) {
        List<List<Cell>> run=new ArrayList<>();
        for (int step:new int[]{-1,1}) {
            for (int i=anchor+step;i>=0 && i<lines.size() && Math.abs(i-anchor)<=10;i+=step) {
                var row=lines.get(i);
                if (Math.abs(row.getFirst().y()-lines.get(i-step).getFirst().y())>32 || !aligned(row,heads,gap)) break;
                if (row.stream().anyMatch(c->!KV.matcher(c.text()).matches())) break;
                if (step<0) run.addFirst(row); else run.add(row);
            }
        }
        if (run.size()<2 || Math.abs((run.getFirst().getFirst().y()+run.getLast().getFirst().y())/2
                -lines.get(anchor).getFirst().y())>3) return;
        var labels=new LinkedHashSet<String>();
        List<String> built=new ArrayList<>();
        for (var row:run) {
            String label=null;
            for (int j=0;j<heads.size();j++) {
                var pair=KV.matcher(row.get(j).text());
                if (!pair.matches()) return;
                if (label==null) label=pair.group(1);
                if (!label.equals(pair.group(1)) || !LABEL.matcher(label).matches()) return;
                String field=label, value=pair.group(2);
                if (label.matches("电压|电流|功率") && role!=null) {
                    if (!ParameterAxis.unitsMatch(label,value)) return;
                    field=role+label;
                }
                String encoded=field.equals(label) ? "§ "+axis+" "+field+" "+value+"\t—" : axis+" · "+field+"\t"+value;
                built.add(SpecificationTable.encode(heads.get(j).text(),location,List.of(encoded)));
            }
            if (!labels.add(label)) return;
        }
        if (tables.size()+built.size()<=500) tables.addAll(built);
    }
}
