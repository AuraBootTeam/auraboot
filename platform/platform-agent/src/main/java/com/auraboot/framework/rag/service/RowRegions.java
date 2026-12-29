package com.auraboot.framework.rag.service;

import com.auraboot.framework.rag.service.PdfParameterTables.Cell;
import java.util.*;
import java.util.regex.Pattern;

/** Local row-oriented regions in a page containing other tables or drawings. */
final class RowRegions {
    private RowRegions() {}
    private static final Pattern MODEL=Pattern.compile("(?i)[\\p{IsHan}]{0,12}型号|model(?: no[.]?)?");
    private static final Pattern FIELD=Pattern.compile("[\\p{IsHan}a-zA-Z][\\p{IsHan}a-zA-Z /_-]{1,25}");
    private static final Pattern MEASURE=Pattern.compile("[+±≤≥<>−0-9-][0-9.,~～±×+/%μµΩ℃°a-zA-Z -]{0,45}");
    private static final Pattern UNIT=Pattern.compile("([a-zA-Z\\p{IsHan}]{2,25})[(（]([μµΩ℃a-zA-Z%]{1,8})[)）](?:[(（](max|min|typ)[)）])?");
    private static final Pattern QUALIFIED=Pattern.compile("([a-zA-Z\\p{IsHan}]{2,25})[(（]([^()（）]{3,45})[）)]");
    private record Column(float x,String field,String unit) {}

    static void extract(List<List<Cell>> rows,int page,List<String> tables) {
        if (rows.size()>450) return;
        var all=rows.stream().flatMap(List::stream).toList();
        var keys=all.stream().filter(c->MODEL.matcher(c.text()).matches()).toList();
        if (keys.size()>12) return;
        for (var key:keys) {
            float end=(float)keys.stream().filter(c->Math.abs(c.y()-key.y())<22 && c.x()>key.x()+35)
                    .mapToDouble(c->c.x()-20).min().orElse(Float.MAX_VALUE);
            // Stop the header at the first data baseline, even on compact catalogs.
            float firstData=(float)all.stream().filter(c->c.y()>key.y()+5 && Math.abs(c.x()-key.x())<12
                    && SpecificationTable.validModel(c.text())).mapToDouble(Cell::y).min().orElse(Float.MAX_VALUE);
            var cols=new ArrayList<Column>();
            var split=new ArrayList<Column>();
            for (var c:all) {
                if (c.y()>=firstData-2 || c.x()>=end || c.x()<key.x()+28 || Math.abs(c.y()-key.y())>10) continue;
                var stack=all.stream().filter(v->v.y()<firstData-2 && Math.abs(v.x()-c.x())<14 && Math.abs(v.y()-key.y())<11).toList();
                if (stack.size()>2 || stack.getFirst()!=c) continue;
                var unit=UNIT.matcher(String.join("",stack.stream().map(Cell::text).toList()).replace(" ",""));
                if (unit.matches()) {
                    String role=switch(Objects.toString(unit.group(3),"")) {
                        case "max" -> "最大";
                        case "min" -> "最小";
                        case "typ" -> "典型";
                        default -> "";
                    };
                    // Standalone split units are already handled by UnitGrid.
                    if (stack.size()==2 && stack.getLast().text().startsWith("(") && role.isEmpty()) {
                        split.add(new Column(stack.getLast().x(),unit.group(1),unit.group(2)));
                        continue;
                    }
                    cols.add(new Column(stack.getLast().x(),role+unit.group(1),unit.group(2)));
                } else if (stack.size()==1 && FIELD.matcher(c.text()).matches() && Math.abs(c.y()-key.y())<2)
                    cols.add(new Column(c.x(),c.text(),""));
            }
            if (cols.size()<2 || cols.size()>18 || cols.stream().map(Column::field).distinct().count()!=cols.size()) continue;
            if (cols.stream().anyMatch(c->cols.stream().anyMatch(v->v!=c && Math.abs(c.x-v.x)<26))) continue;
            var records=new LinkedHashMap<String,List<String>>();
            float last=key.y();
            for (var line:rows) {
                if (line.getFirst().y()<=key.y()+6) continue;
                if (line.getFirst().y()-last>36 || records.size()>100) break;
                var ids=line.stream().filter(c->Math.abs(c.x()-key.x())<12).toList();
                if (line.stream().anyMatch(c->c.x()>=key.x()-16 && c.x()<end
                        && c.text().matches(".*(?:工况|条件|除外|若|例外|仅限|仅适用|[*＊†]注).*"))) break;
                if (ids.isEmpty()) continue;
                if (ids.size()!=1 || !SpecificationTable.validModel(ids.getFirst().text()) || ParameterAxis.isAxis(ids.getFirst().text())) break;
                String id=ids.getFirst().text();
                if (records.containsKey(id)) { records.clear(); break; }
                var entries=new ArrayList<String>();
                for (var col:cols) {
                    var hits=line.stream().filter(c->Math.abs(c.x()-col.x)<12).toList();
                    if (hits.size()!=1) continue;
                    String v=hits.getFirst().text();
                    if (col.unit.isEmpty() ? !MEASURE.matcher(v).matches() : !v.matches("[+−-]?[0-9]+(?:[.][0-9]+)?(?:[*×][0-9]+)?")) continue;
                    if (col.unit.isEmpty() && v.matches("[0-9.]+")) continue;
                    entries.add(col.field+"\t"+v+col.unit);
                }
                if (entries.size()<2) break;
                records.put(id,entries);
                last=ids.getFirst().y();
            }
            if (records.size()<2 || tables.size()+records.size()>500) continue;
            for (var col:split) {
                List<TableNotes.Binding> bindings=new ArrayList<>();
                for (var row:rows) {
                    float gap=row.getFirst().y()-last;
                    if (gap<0 || gap>35) continue;
                    String note=String.join("",row.stream().filter(c->c.x()<end).map(Cell::text).toList());
                    TableNotes.resolve(note,col.field,records.keySet()).ifPresent(bindings::add);
                }
                if (bindings.size()!=1) continue;
                var binding=bindings.getFirst();
                for (var row:rows) {
                    if (row.getFirst().y()<firstData-2 || row.getFirst().y()>last+2) continue;
                    var ids=row.stream().filter(c->Math.abs(c.x()-key.x())<12 && records.containsKey(c.text())).toList();
                    var cells=row.stream().filter(c->Math.abs(c.x()-col.x)<12).toList();
                    if (ids.size()!=1 || cells.size()!=1 || !cells.getFirst().text().matches("[0-9]+(?:[.][0-9]+)?(?:[×*][0-9]+)?")) continue;
                    String id=ids.getFirst().text();
                    records.get(id).add(binding.roles().get(id)+col.field+"\t"+cells.getFirst().text()+col.unit+"(@"+binding.condition()+")");
                }
            }
            for (var row:rows) {
                if (row.getFirst().y()<last || row.getFirst().y()>last+120) continue;
                for (var cell:row) {
                    if (Math.abs(cell.x()-key.x())>8) continue;
                    var match=QUALIFIED.matcher(cell.text());
                    if (!match.matches() || !records.containsKey(match.group(2))) continue;
                    var values=all.stream().filter(c->Math.abs(c.y()-cell.y())<2 && cols.stream().anyMatch(col->Math.abs(col.x-c.x())<8)
                            && MEASURE.matcher(c.text()).matches()).toList();
                    if (values.size()==1) records.get(match.group(2)).add(match.group(1)+"\t"+values.getFirst().text());
                }
            }
            records.forEach((id,entries)->{
                var block=SpecificationTable.encode(id,"PDF p."+page,entries);
                if (!tables.contains(block)) tables.add(block);
            });
        }
    }
}
