package com.auraboot.framework.rag.service;

import java.util.*;
import com.auraboot.framework.rag.service.PdfParameterTables.Cell;

/** Recover vertically centered labels in min/max matrices. Never infer a missing bound. */
final class RangeMatrix {
    private RangeMatrix() {}
    private record Row(float y,String lo,String hi,Set<String> models) {}
    private static boolean number(String s) {
        return s.matches("[+−–-]?[0-9]{1,12}([.][0-9]{1,8})?");
    }
    private static String signed(String s) { return s.replace('–','-').replace('−','-'); }

    static void project(int page,List<List<Cell>> lines,List<String> out) {
        if (lines.size()>500) return;
        for(int i=0;i<lines.size();i++) {
            var h=lines.get(i);
            int n=h.size();
            if(n<3 || !h.get(n-3).text().matches("(?i)最小值?|min[.]?")
                    || !h.get(n-2).text().matches("(?i)最大值?|max[.]?")
                    || !h.getLast().text().matches("(?i)单位|units?")) continue;
            float min=h.get(n-3).x(),max=h.get(n-2).x(),unit=h.getLast().x();
            if(max-min<24 || unit-max<22) continue;
            String scope="";
            for(int j=Math.max(0,i-4);j<i;j++) {
                var title=lines.get(j).getFirst().text().replaceFirst("^[0-9. ]+","");
                if(title.matches("[一-龥]{1,10}(?:条件|额定值|极限值)")) scope="(@"+title+")";
            }
            var rows=new ArrayList<Row>();
            var labels=new ArrayList<Cell>();
            var ids=new ArrayList<Cell>();
            float last=h.getFirst().y();
            for(int j=i+1;j<lines.size() && j<i+150;j++) {
                var line=lines.get(j);
                if(line.getFirst().y()-last>30 || line.getFirst().text().matches("[0-9]+[.][0-9]+ +[^0-9].*")) break;
                last=line.getFirst().y();
                if(line.stream().anyMatch(c->!KnowledgeScope.allowTableProjection(c.text())
                        || c.text().matches(".*(?:例外|除外|仅限|[*†]|不适用|禁止).*"))) { rows.clear(); break; }
                var values=line.stream().filter(c->c.x()>=min-12 && c.x()<unit-5).toList();
                if(!values.isEmpty()) {
                    if(values.size()!=2 || Math.abs(values.getFirst().x()-min)>21
                            || Math.abs(values.getLast().x()-max)>21
                            || !values.stream().allMatch(c->number(c.text()))) {
                        emit(page,out,rows,labels,ids,unit,scope);
                        rows.clear();labels.clear();ids.clear();continue;
                    }
                    var a=signed(values.getFirst().text());
                    var b=signed(values.getLast().text());
                    if(Double.parseDouble(a)>Double.parseDouble(b)) {rows.clear();break;}
                    rows.add(new Row(last,a,b,new LinkedHashSet<>()));
                }
                for(var c:line) {
                    if(c.x()<min-12 && Arrays.stream(c.text().split("[、,，]")).allMatch(x->SpecificationTable.validModel(x.strip())))
                        ids.add(c);
                    else if(c.x()<min-12 || Math.abs(c.x()-unit)<15) labels.add(c);
                }
            }
            emit(page,out,rows,labels,ids,unit,scope);
        }
    }

    private static void emit(int page,List<String> out,List<Row> rows,List<Cell> labels,List<Cell> ids,float unit,String scope) {
        if(rows.isEmpty() || ids.isEmpty()) return;
        var seen=new HashSet<String>();
        for(var id:ids) {
            var near=rows.stream().filter(r->Math.abs(r.y-id.y())<=6).toList();
            if(near.size()!=1) return;
            for(String m:id.text().split("[、,，]")) {
                if(!seen.add(m.strip())) return;
                near.getFirst().models.add(m.strip());
            }
        }
        if(rows.stream().anyMatch(r->r.models.isEmpty())) return;
        var units=labels.stream().filter(c->Math.abs(c.x()-unit)<15 && c.text().matches("[°℃%µμA-Za-zΩ/]{1,8}")).toList();
        for(var u:units) {
            var fields=labels.stream().filter(c->c.x()<ids.getFirst().x()-15 && Math.abs(c.y()-u.y())<=2
                    && c.text().matches("[一-龥]{2,32}([，,].*)?|[A-Za-z][A-Za-z ]{3,32}")).toList();
            if(fields.size()!=1) continue;
            var group=rows.stream().filter(r->units.stream().noneMatch(v->v!=u && Math.abs(r.y-v.y())<=Math.abs(r.y-u.y()))).toList();
            if(group.isEmpty() || Math.abs((group.getFirst().y+group.getLast().y)/2-u.y())>5) continue;
            String field=fields.getFirst().text().split("[，,]")[0];
            String suffix=u.text().replace("°C","℃");
            for(var row:group) for(String model:row.models) {
                if(out.size()>=500) return;
                out.add(SpecificationTable.encode(model,"PDF p."+page,List.of(field+"\t"+row.lo+suffix+"~"+row.hi+suffix+scope)));
            }
        }
    }
}
