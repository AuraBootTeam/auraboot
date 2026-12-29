package com.auraboot.framework.rag.service;

import com.auraboot.framework.rag.service.PdfParameterTables.Cell;
import java.text.Normalizer;
import java.util.*;
import java.util.regex.Pattern;

/** Local column bindings. The next model column or section terminates the current table. */
final class UnitGrid {
    private UnitGrid() {}
    private static final Pattern KEY=Pattern.compile("(?i)(?:[\\p{IsHan}]{0,12}型号|model(?: no[.]?)?)(?:[（(][a-z0-9 _-]{1,20}[）)])?");
    private static final Pattern UNIT=Pattern.compile("(?:(AC|DC) *)?[(（]([a-zA-ZμµΩ℃%]{1,8})[）)]");
    private static final Pattern FIELD=Pattern.compile("[\\p{IsHan}a-zA-Z][\\p{IsHan}a-zA-Z ]{1,26}");
    private static final Pattern NUMBER=Pattern.compile("[+-]?[0-9]{1,9}(?:[.][0-9]{1,8})?");
    private record Column(String field,String unit,float x,String qualifier) {}

    static void extract(List<List<Cell>> lines,int page,List<String> tables) {
        if (lines.size()>350 || tables.size()>=500) return;
        var all=lines.stream().flatMap(List::stream).toList();
        var keys=all.stream().filter(c->KEY.matcher(c.text()).matches()).toList();
        if (keys.size()>24) return;
        for (var key:keys) {
            float right=Float.MAX_VALUE,bottom=Float.MAX_VALUE;
            for (var other:keys) {
                if (Math.abs(other.y()-key.y())<22 && other.x()>key.x()+60) right=Math.min(right,other.x()-28);
                if (Math.abs(other.x()-key.x())<36 && other.y()>key.y()+20) bottom=Math.min(bottom,other.y()-18);
            }
            var columns=columns(all,key,right);
            if (columns.isEmpty()) continue;
            float last=key.y();
            String context="";
            for (var row:lines) {
                if (row.getFirst().y()<key.y()+10) continue;
                if (row.getFirst().y()>=bottom || row.getFirst().y()-last>92 || tables.size()>=500) break;
                var models=row.stream().filter(c->Math.abs(c.x()-key.x())<35 && SpecificationTable.validModel(c.text())
                        && !ParameterAxis.isAxis(c.text())).toList();
                if (models.size()!=1) {
                    for (var cell:row) {
                        if (cell.x()<key.x()-35 || cell.x()>=right) continue;
                        if (cell.text().matches(".*(?:例外|除外|仅限|另见|[†＊]).*")) return;
                        if (cell.text().matches(".*(?:条件|可工作范围|工况).*") && cell.text().length()<110)
                            context=" · "+cell.text();
                    }
                    continue;
                }
                var model=models.getFirst();
                List<String> entries=new ArrayList<>();
                for (var column:columns) {
                    var nearby=row.stream().filter(c->Math.abs(c.x()-column.x)<16 && c.x()>model.x()+30).toList();
                    if (nearby.size()!=1 || !NUMBER.matcher(nearby.getFirst().text()).matches()) continue;
                    String value=nearby.getFirst().text()+column.unit;
                    if (column.field.matches(".*(?:电压|电流|功率)$") && !ParameterAxis.unitsMatch(column.field,value)) continue;
                    entries.add(column.field+"\t"+value+column.qualifier+context);
                }
                if (!entries.isEmpty()) {
                    tables.add(SpecificationTable.encode(model.text(),"PDF p."+page,entries));
                    last=model.y();
                }
            }
        }
        properties(lines,page,tables);
    }

    private static List<Column> columns(List<Cell> cells,Cell key,float right) {
        List<Column> result=new ArrayList<>();
        for (var cell:cells) {
            if (cell.x()<=key.x()+28 || cell.x()>=right || Math.abs(cell.y()-key.y())>20) continue;
            var unit=UNIT.matcher(cell.text());
            if (!unit.matches()) continue;
            var labels=cells.stream().filter(c->Math.abs(c.x()-cell.x())<12 && c.y()<cell.y()
                    && cell.y()-c.y()<20 && FIELD.matcher(c.text()).matches()).toList();
            if (labels.size()!=1) continue;
            var label=labels.getFirst().text();
            if (result.stream().anyMatch(c->Math.abs(c.x-cell.x())<32 || c.field.equals(label))) return List.of();
            result.add(new Column(label,unit.group(2),cell.x(),unit.group(1)==null ? "" : " · "+unit.group(1)));
        }
        return result;
    }

    /** Normalize compatibility radicals only. Do not fold unit prefixes, superscripts or signed numbers. */
    static String radicals(String text) {
        StringBuilder out=new StringBuilder();
        text.codePoints().forEach(c->{
            if (c>=0x2f00 && c<=0x2fd5) out.append(Normalizer.normalize(Character.toString(c),Normalizer.Form.NFKC));
            else out.appendCodePoint(c);
        });
        return out.toString();
    }

    private static final Pattern PROPERTY=Pattern.compile("^([a-zA-Z\\p{IsHan}]{2,22})[：: ]+([+−-]?[0-9][^。；;`]{0,64})$");
    private static final Pattern CLASSIFICATION=Pattern.compile(
            "^([A-Z]{1,5}[0-9]{1,4}[A-Z]?)([\\p{IsHan}]{1,10}(?:等级|类别|级别|标准|级))(?=，|,|。|$)");
    private static void properties(List<List<Cell>> lines,int page,List<String> tables) {
        if (lines.size()<6 || tables.size()>=500) return;
        var ids=new LinkedHashSet<String>();
        for (var line:lines.subList(0,3)) {
            if (line.size()==1 && line.getFirst().text().length()<=30)
                ids.addAll(SpecificationTable.subjects(line.getFirst().text()));
        }
        if (ids.size()!=1) return;
        String id=ids.iterator().next();
        boolean active=false;
        List<String> rows=new ArrayList<>();
        float x=-1;
        var paired=new ArrayList<String>();
        float labelX=-1,valueX=-1;
        for (var line:lines) {
            if (line.size()==1 && radicals(line.getFirst().text()).matches("(?:技术|硬件|产品|物理|电气)(?:参数|规格|指标)")) {
                active=true;
                continue;
            }
            if (!active) continue;
            if (line.size()==2 && line.getLast().x()-line.getFirst().x()>30) {
                var label=line.getFirst();
                var value=line.getLast();
                if (FIELD.matcher(label.text()).matches() && value.text().matches("[+±≤≥−0-9-][0-9.,~～±×+/%μµΩ℃°a-zA-Z -]{0,55}")) {
                    if (labelX<0) { labelX=label.x(); valueX=value.x(); }
                    if (Math.abs(labelX-label.x())<8 && Math.abs(valueX-value.x())<10)
                        paired.add(radicals(label.text())+"\t"+value.text());
                }
            }
            for (Cell c:line) {
                String text=radicals(c.text());
                if (text.matches(".*(?:例外|除外|另见|仅限|[†＊]).*")) return;
                var rating=CLASSIFICATION.matcher(text);
                if (rating.find() && x>=0 && Math.abs(x-c.x())<6) {
                    rows.add(rating.group(2)+"\t"+rating.group(1));
                    continue;
                }
                var prop=PROPERTY.matcher(text);
                if (!prop.matches()) continue;
                if (x<0) x=c.x();
                if (Math.abs(x-c.x())>6 || !SpecificationTable.subjects(prop.group(2)).isEmpty()) continue;
                rows.add(prop.group(1)+"\t"+prop.group(2));
            }
        }
        if (paired.size()>=3) rows.addAll(paired);
        if (rows.size()>=3) tables.add(SpecificationTable.encode(id,"PDF p."+page,rows));
    }
}
