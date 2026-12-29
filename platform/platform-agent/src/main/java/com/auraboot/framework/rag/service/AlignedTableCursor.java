package com.auraboot.framework.rag.service;

import com.auraboot.framework.rag.service.PdfParameterTables.Cell;
import java.util.*;
import java.util.regex.Pattern;

/** Document-local alignment for unruled model matrices. A missing column never shifts a value. */
final class AlignedTableCursor {
    private record Column(float x,String field,String unit,boolean axis) {}
    private record Layout(int page,int header,List<Column> columns) {}
    private record Entry(String id,String condition,List<String> facts) {}
    private static final Pattern KEY=Pattern.compile("(?i)型号|产品型号|订货号|model(?: no[.]?)?|part no[.]?|type");
    private static final Pattern FIELD=Pattern.compile("^([一-龥A-Za-z][一-龥A-Za-z0-9 /-]{1,30}?)[（(\\[]([a-zA-ZµμΩ℃°%²/]{1,10})[)）\\]]$");
    private static final Pattern NUMBER=Pattern.compile("[≤≥<>±+−-]?[0-9]{1,10}(?:[.][0-9]{1,9})?");
    private static final Pattern STOP=Pattern.compile("除外|例外|除非|仅限|不适用|禁止|[*†＊]|(?i:\\bexcept|unless|only if)");
    private Layout tail;
    private Set<String> previous=Set.of();

    private static boolean footer(List<Cell> cells) {
        return cells.size()==1 && cells.getFirst().text().matches("(?i)(?:page *|第 *)?[0-9]{1,4}(?: */ *[0-9]{1,4}| *页)?");
    }

    private static Layout layout(int page,int index,List<Cell> line) {
        if (line.size()<3 || line.size()>24 || !KEY.matcher(line.getFirst().text()).matches()) return null;
        var cols=new ArrayList<Column>();
        cols.add(new Column(line.getFirst().x(),"","",false));
        var fields=new HashSet<String>();
        int axes=0;
        for (Cell cell:line.subList(1,line.size())) {
            if (cell.x()-cols.getLast().x()<25) return null;
            var m=FIELD.matcher(cell.text());
            if (!m.matches()) return null;
            String field=m.group(1).strip();
            boolean axis=RowSpanGrid.axis(field);
            if (!fields.add(field) || axis && ++axes>3) return null;
            cols.add(new Column(cell.x(),field,m.group(2),axis));
        }
        return axes==cols.size()-1?null:new Layout(page,index,List.copyOf(cols));
    }

    private static Entry bind(Layout layout,int row,List<Cell> line) {
        var cols=layout.columns;
        if (line.size()<2 || line.size()>cols.size() || !SpecificationTable.validModel(line.getFirst().text())
                || Math.abs(line.getFirst().x()-cols.getFirst().x)>8) return null;
        var mapped=new HashMap<Integer,Cell>();
        for (var c:line.subList(1,line.size())) {
            int col=-1;
            for (int j=1;j<cols.size();j++) if (Math.abs(c.x()-cols.get(j).x)<=8) col=j;
            if (col<0 || mapped.put(col,c)!=null || !NUMBER.matcher(c.text()).matches()) return null;
        }
        List<String> points=new ArrayList<>();
        for (int j=1;j<cols.size();j++) if (cols.get(j).axis) {
            if (!mapped.containsKey(j)) return null;
            points.add(mapped.get(j).text()+cols.get(j).unit);
        }
        String condition=String.join("、",points);
        if (!condition.isEmpty() && ConditionGraph.condition("0(@"+condition+")").isEmpty()) return null;
        List<String> facts=new ArrayList<>();
        for (int j=1;j<cols.size();j++) {
            var col=cols.get(j);
            var value=mapped.get(j);
            if (col.axis || value==null) continue;
            facts.add(col.field+"\t"+value.text()+col.unit+(condition.isEmpty()?"":"(@"+condition+")")
                    +"\n@cell r"+row+"c"+j+" x"+Math.round(value.x())+" y"+Math.round(value.y())
                    +" headerPage="+layout.page+" headerRow="+layout.header);
        }
        return facts.isEmpty()?null:new Entry(line.getFirst().text(),condition,facts);
    }

    void page(int number,List<List<Cell>> lines,List<String> out) {
        Layout inherited=tail;
        tail=null;
        Set<String> prior=previous;
        previous=Set.of();
        if (lines.isEmpty() || lines.size()>600 || out.size()>=500 || lines.stream().flatMap(Collection::stream)
                .anyMatch(c->STOP.matcher(c.text()).find() || !KnowledgeScope.allowTableProjection(c.text()))) return;
        for (int i=0;i<lines.size() && out.size()<500;i++) {
            List<Cell> line=lines.get(i);
            Layout layout=layout(number,i,line);
            boolean continuation=i<3 && inherited!=null && line.size()==1
                    && line.getFirst().text().matches("(?i)续表|表格续页|table continued|continued");
            if (layout==null && !continuation) continue;
            if (continuation) {
                layout=inherited;
                // Some exporters repeat the column headings after the continuation marker.
                if (i+1<lines.size()) {
                    Layout repeat=layout(number,i+1,lines.get(i+1));
                    if (repeat!=null) {
                        if (!repeat.columns.equals(layout.columns)) continue;
                        layout=repeat;
                        i++;
                    }
                }
            }
            var batch=new ArrayList<Entry>();
            var identities=new HashSet<String>();
            if (continuation) identities.addAll(prior);
            int j=i+1;
            for (;j<lines.size() && batch.size()<300;j++) {
                if (lines.get(j).getFirst().y()-lines.get(j-1).getFirst().y()>48) break;
                var entry=bind(layout,j,lines.get(j));
                if (entry==null) break;
                if (!identities.add(entry.id+"\t"+entry.condition)) { batch.clear();break; }
                batch.add(entry);
            }
            if (batch.size()<(continuation?1:2)) continue;
            for (var row:batch) {
                if (out.size()>=500) return;
                out.add(SpecificationTable.encode(row.id,"PDF p."+number,row.facts));
            }
            if (j==lines.size() || j==lines.size()-1 && footer(lines.get(j))) {
                tail=layout;
                previous=Set.copyOf(identities);
            }
            i=j-1;
        }
    }
}
