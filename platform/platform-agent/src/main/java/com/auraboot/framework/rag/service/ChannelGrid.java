package com.auraboot.framework.rag.service;

import com.auraboot.framework.rag.service.PdfParameterTables.Cell;
import java.util.*;
import java.util.regex.Pattern;

/** Group channel/range rows under a unique vertically aligned model label. */
final class ChannelGrid {
    private ChannelGrid() {}
    private record Column(float x, List<String> labels) {}
    private record Row(Cell axis, List<String> fields) {}
    private static final Pattern SECTION = Pattern.compile("输入|输出|保护|额定|(?i:input|output|protection)");
    private static final Pattern NOTE = Pattern.compile("^(?:注[：:0-9]|备注|注意|例外|[＊*]|Note[: ])");
    private static final Pattern VALUE = Pattern.compile("[+−±-]?[0-9][0-9.,+−±~至到…–°%µμΩa-zA-Z-]{0,58}");

    static void extract(List<List<Cell>> lines, int page, List<String> tables) {
        for (int i=0;i<lines.size()-1 && tables.size()<500;i++) {
            List<Cell> header=lines.get(i);
            String text=join(header);
            if (!text.contains("电压") && !text.contains("电流") && !text.contains("功率")) continue;
            if (header.size()>24 || text.length()>130) continue;
            List<Row> rows=new ArrayList<>();
            List<Cell> models=new ArrayList<>();
            List<Column> columns=null;
            String section=i==0 ? "" : join(lines.get(i-1));
            if (section.length()>65 || !SECTION.matcher(section).find()
                    || header.getFirst().y()-lines.get(i-1).getFirst().y()>42) section="";
            String note="";
            float lastY=header.getFirst().y();
            for (int j=i+1;j<lines.size() && j<=i+150;j++) {
                var line=lines.get(j);
                if (line.getFirst().y()-lastY>44 || line.size()>42) break;
                String raw=join(line);
                if (NOTE.matcher(raw).find()) {
                    note=raw;
                    break;
                }
                var axes=line.stream().filter(c->ParameterAxis.isAxis(c.text())).toList();
                if (axes.isEmpty() && line.size()==1 && isModelPart(line.getFirst().text())) {
                    models.add(line.getFirst());
                    lastY=line.getFirst().y();
                    continue;
                }
                if (axes.size()!=1) break;
                Cell axis=axes.getFirst();
                int pos=line.indexOf(axis);
                if (pos>1 || pos+1>=line.size()) break;
                if (pos==1) {
                    if (!isModelPart(line.getFirst().text())) break;
                    models.add(line.getFirst());
                }
                if (columns==null) columns=columns(header,axis.x(),section);
                if (columns.isEmpty()) break;
                var fields=read(columns,line.subList(pos+1,line.size()),axis.text());
                if (fields.isEmpty()) { rows.clear(); break; }
                rows.add(new Row(axis,fields));
                lastY=axis.y();
            }
            if (rows.isEmpty() || models.isEmpty() || note.length()>90 || section.contains("*") && note.isBlank()) continue;
            List<List<Row>> groups=new ArrayList<>();
            for (var row:rows) {
                if (groups.isEmpty() || !ParameterAxis.follows(groups.getLast().getLast().axis.text(),row.axis.text()))
                    groups.add(new ArrayList<>());
                groups.getLast().add(row);
            }
            String context=(section.isEmpty()?"":" · "+section)+(note.isEmpty()?"":" · "+note);
            for (var group:groups) emit(group,models,page,context,tables);
        }
    }

    private static void emit(List<Row> group,List<Cell> models,int page,String context,List<String> tables) {
        Cell first=group.getFirst().axis, last=group.getLast().axis;
        var labels=models.stream().filter(m -> m.x()<first.x()-8 && m.y()>=first.y()-2 && m.y()<=last.y()+2).toList();
        if (labels.isEmpty() || labels.size()>5) return;
        float center=(labels.getFirst().y()+labels.getLast().y())/2;
        if (Math.abs(center-(first.y()+last.y())/2)>3 && Math.abs(center-first.y())>2) return;
        String[] names=join(labels).split("/",-1);
        if (!Arrays.stream(names).allMatch(SpecificationTable::validModel)) return;
        for (var name:names) for (var row:group) {
            if (tables.size()>=500) return;
            tables.add(SpecificationTable.encode(name,"PDF p."+page,
                    row.fields.stream().map(s->s+context).toList()));
        }
    }

    private static boolean isModelPart(String text) {
        return Arrays.stream(text.split("/")).allMatch(SpecificationTable::validModel);
    }

    private static List<Column> columns(List<Cell> header,float axis,String section) {
        List<List<Cell>> chunks=new ArrayList<>();
        for (var c:header) {
            if (c.x()<=axis+6) continue;
            if (chunks.isEmpty() || c.x()-chunks.getLast().getLast().x()>44) chunks.add(new ArrayList<>());
            chunks.getLast().add(c);
        }
        var result=new ArrayList<Column>();
        for (var chunk:chunks) {
            List<String> fields=new ArrayList<>();
            for (String part:join(chunk).split("[/／]")) {
                String field=ParameterAxis.qualified(part,section);
                if (field==null) return List.of();
                fields.add(field);
            }
            result.add(new Column(chunk.getFirst().x(),fields));
        }
        return result;
    }

    private static List<String> read(List<Column> columns,List<Cell> cells,String axis) {
        var fields=new ArrayList<String>();
        int cursor=0;
        for (int i=0;i<columns.size();i++) {
            Column col=columns.get(i);
            if (cursor>=cells.size() || Math.abs(cells.get(cursor).x()-col.x)>12) return List.of();
            int start=cursor;
            while (cursor<cells.size() && (i+1==columns.size() || cells.get(cursor).x()<columns.get(i+1).x-8)) cursor++;
            String[] values=join(cells.subList(start,cursor)).split("[/／]",-1);
            if (values.length!=col.labels.size()) return List.of();
            for (int k=0;k<values.length;k++) {
                String field=col.labels.get(k);
                if (!VALUE.matcher(values[k]).matches() || !ParameterAxis.unitsMatch(field,values[k])) return List.of();
                fields.add(axis+" · "+field+"\t"+values[k]);
            }
        }
        return fields;
    }

    private static String join(List<Cell> cells) {
        StringBuilder text=new StringBuilder();
        for (Cell cell:cells) text.append(cell.text().replace(" ",""));
        return text.toString();
    }
}
