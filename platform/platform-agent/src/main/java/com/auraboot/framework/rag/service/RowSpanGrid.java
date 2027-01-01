package com.auraboot.framework.rag.service;

import com.auraboot.framework.rag.service.PdfParameterTables.Cell;
import com.auraboot.framework.rag.service.PdfRulings.Divider;
import java.util.*;

/** A model spanning operating points must have closed outer borders and a divider for every child row. */
final class RowSpanGrid {
    private RowSpanGrid() {}
    record Scope(int first,int last,String condition) {}
    record Result(List<List<Cell>> lines,Map<Integer,Scope> rows) {
        String anchor(int index) {
            Scope span=rows.get(index);
            return span==null?"":" modelRows="+span.first+"-"+span.last+" conditionColumn=1";
        }
    }

    static boolean axis(String text) {
        return text.matches("(?i)工况|条件|工作条件|测试条件|condition[s]?|operating point|test condition");
    }

    static boolean header(List<Cell> row) {
        return row.size()>=3 && row.getFirst().text().matches("(?i)型号|产品型号|设备型号|model|type")
                && axis(row.get(1).text());
    }

    static Result rebuild(List<List<Cell>> lines,PdfRulings.Grid grid) {
        if (grid.horizontal().isEmpty() || lines.stream().noneMatch(RowSpanGrid::header))
            return new Result(lines,Map.of());
        var out=new ArrayList<List<Cell>>();
        var rows=new HashMap<Integer,Scope>();
        int start=-1;
        for (int i=0;i<=lines.size();i++) {
            if (i<lines.size() && !header(lines.get(i))) continue;
            if (start<0) out.addAll(lines.subList(0,i));
            else section(lines.subList(start,i),grid,out,rows);
            start=i;
        }
        return new Result(out,rows);
    }

    private static void section(List<List<Cell>> lines,PdfRulings.Grid grid,List<List<Cell>> out,Map<Integer,Scope> rows) {
        List<Cell> title=lines.getFirst();
        var cuts=NativeFactGrid.boundaries(grid.vertical(),title.getFirst().y());
        if (cuts.size()<4 || cuts.size()>51 || title.getFirst().x()<cuts.getFirst()-1
                || title.getFirst().x()>=cuts.get(1) || title.get(1).x()<cuts.get(1)-1 || title.get(1).x()>=cuts.get(2)) {
            out.addAll(lines);
            return;
        }
        float left=cuts.getFirst(),split=cuts.get(1),right=cuts.getLast();
        var bars=grid.horizontal().stream().filter(b->b.right()>=right-1 && b.left()<=split+1)
                .sorted(Comparator.comparingDouble(Divider::y)).toList();
        var full=new ArrayList<Float>();
        for (var b:bars) if (b.left()<=left+1 && (full.isEmpty() || b.y()-full.getLast()>1)) full.add(b.y());
        int cursor=0;
        for (int j=1;j<full.size() && cursor<lines.size();j++) {
            float top=full.get(j-1),bottom=full.get(j);
            while (cursor<lines.size() && lines.get(cursor).getFirst().y()<top) out.add(lines.get(cursor++));
            int first=cursor;
            while (cursor<lines.size() && lines.get(cursor).getFirst().y()<bottom) cursor++;
            if (first==cursor) continue;
            var group=lines.subList(first,cursor);
            if (!expand(group,top,bottom,split,bars,grid,out,rows)) out.addAll(group);
        }
        out.addAll(lines.subList(cursor,lines.size()));
    }

    private static boolean expand(List<List<Cell>> group,float top,float bottom,float split,List<Divider> bars,
                                  PdfRulings.Grid grid,List<List<Cell>> out,Map<Integer,Scope> rows) {
        if (group.size()>33) return false;
        var ids=group.stream().flatMap(List::stream).filter(c->c.x()<split-0.5f).toList();
        if (ids.size()!=1 || !SpecificationTable.validModel(ids.getFirst().text())) return false;
        var cuts=new ArrayList<Float>();
        cuts.add(top);
        for (var b:bars) if (b.y()>top+1 && b.y()<bottom-1) {
            if (Math.abs(b.left()-split)>1) return false;
            if (b.y()-cuts.getLast()>1) cuts.add(b.y());
        }
        cuts.add(bottom);
        var records=new ArrayList<List<Cell>>();
        var conditions=new LinkedHashSet<String>();
        List<Float> columns=null;
        for (var line:group) {
            var values=line.stream().filter(c->c.x()>=split-0.5f).toList();
            if (values.isEmpty()) continue;
            var axis=values.getFirst();
            if (values.size()<2 || records.size()+1>=cuts.size() || axis.y()<=cuts.get(records.size())
                    || axis.y()>=cuts.get(records.size()+1)) return false;
            var stops=NativeFactGrid.boundaries(grid.vertical(),axis.y());
            if (stops.size()<4 || Math.abs(stops.get(1)-split)>1 || axis.x()>=stops.get(2)
                    || columns!=null && !columns.equals(stops)) return false;
            columns=stops;
            String condition=axis.text().replace(" ","");
            if (!condition.matches("[+−-]?[0-9]+(?:[.][0-9]+)?[a-zA-ZμµΩ℃%]{1,10}") || !conditions.add(condition)) return false;
            for (var cell:values.subList(1,values.size())) {
                if (cell.x()<stops.get(2) || cell.x()>=stops.getLast()
                        || !cell.text().matches("[≤≥<>±+−-]?[0-9]{1,10}(?:[.][0-9]{1,9})?")) return false;
            }
            var row=new ArrayList<Cell>();
            row.add(new Cell(ids.getFirst().x(),axis.y(),ids.getFirst().text()));
            row.addAll(values);
            records.add(row);
        }
        if (records.size()!=cuts.size()-1) return false;
        int start=out.size(),index=start;
        for (String condition:conditions) rows.put(index++,new Scope(start,start+records.size()-1,condition));
        out.addAll(records);
        return true;
    }
}
