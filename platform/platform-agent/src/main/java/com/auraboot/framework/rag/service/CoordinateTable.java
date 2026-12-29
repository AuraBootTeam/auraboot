package com.auraboot.framework.rag.service;

import java.util.*;
import java.util.regex.Pattern;
import org.apache.pdfbox.text.TextPosition;

/** Native geometry is independent of content stream order. Preserve holes and reject ambiguous cells. */
final class CoordinateTable {
    record Box(float left,float right,float y,String text) {
        float center() { return (left+right)/2; }
    }
    private static final Pattern MEASURE=Pattern.compile("([±+<>≤≥−-]?[0-9]+(?:,[0-9]{3})*(?:[.][0-9]+)?)([a-zA-ZμµΩ℃°%/²³]{0,12})");
    private static final Pattern FIELD=Pattern.compile("[\\p{IsHan}A-Za-z][\\p{IsHan}a-zA-Z0-9 /-]{1,48}");
    private static final Pattern UNIT=Pattern.compile("(.+?)\\s*[(（]([a-zA-ZμµΩ℃°%/²³]{1,12})[)）]");
    private static final Pattern LABEL=Pattern.compile("(?i)(?:.*\\bmodel(?: no[.]?)?|type|型号|产品型号|技术参数|参数|规格|parameter|item|specifications?)");
    private final List<Box> glyphs=new ArrayList<>();

    void add(List<TextPosition> positions) {
        for(var p:positions) {
            if(glyphs.size()>40000) return;
            if(p.getDir()!=0 || p.getUnicode()==null || p.getUnicode().isBlank()) continue;
            float x=p.getXDirAdj();
            glyphs.add(new Box(x,x+p.getWidthDirAdj(),p.getYDirAdj(),p.getUnicode()));
        }
    }

    private static List<Box> line(List<Box> parts) {
        parts.sort(Comparator.comparingDouble(Box::left));
        List<Box> cells=new ArrayList<>();
        Box cell=null;
        for(var part:parts) {
            float gap=cell==null?0:part.left-cell.right;
            if(cell==null || gap>6) {
                if(cell!=null) cells.add(cell);
                cell=part;
            } else {
                String sep=gap>1.4 && part.text.matches("[a-zA-Z].*")?" ":"";
                cell=new Box(cell.left,Math.max(cell.right,part.right),cell.y,cell.text+sep+part.text);
            }
        }
        if(cell!=null) cells.add(cell);
        return cells;
    }

    void finish(int page,String text,List<String> tables) {
        try {
            if(glyphs.size()>40000 || tables.size()>=500 || !KnowledgeScope.allowTableProjection(text)) return;
            glyphs.sort(Comparator.comparingDouble(Box::y));
            List<List<Box>> rows=new ArrayList<>();
            for(int i=0;i<glyphs.size();) {
                int j=i+1;
                while(j<glyphs.size() && glyphs.get(j).y-glyphs.get(i).y<=2) j++;
                if(j-i<=500) rows.add(line(glyphs.subList(i,j)));
                i=j;
            }
            RoleTable.project(page,rows,tables);
            project(page,rows,tables);
        } finally { glyphs.clear(); }
    }

    private static boolean model(String id) {
        return SpecificationTable.validModel(id) && id.matches(".*[0-9].*");
    }

    private static String statistic(String label) {
        return switch(label.toLowerCase(Locale.ROOT).replaceFirst("[.0-9]+$","")) {
            case "min","minimum","最小","最小值" -> "最小";
            case "typ","typical","典型","典型值" -> "典型";
            case "max","maximum","最大","最大值" -> "最大";
            default -> "";
        };
    }

    // Classify columns before binding any values. Missing columns are never packed left.
    static void project(int page,List<List<Box>> rows,List<String> tables) {
        var titles=new LinkedHashSet<String>();
        for(var row:rows) if(row.size()==1 && model(row.getFirst().text)) titles.add(row.getFirst().text);
        for(int i=0;i<rows.size() && tables.size()<500;i++) {
            var head=rows.get(i);
            if(head.size()<3 || head.size()>32 || !LABEL.matcher(head.getFirst().text).matches()) continue;
            var labels=head.stream().map(Box::text).toList();
            if(new HashSet<>(labels).size()!=labels.size()) continue;
            boolean models=labels.stream().skip(1).allMatch(CoordinateTable::model);
            boolean vertical=SpecificationTable.modelLabel(labels.getFirst()) && !models;
            boolean stats=!vertical && !models && titles.size()==1 && labels.stream().filter(s->!statistic(s).isEmpty()).count()>=2;
            if(!models && !vertical && !stats) continue;
            Map<String,Map<String,String>> facts=new LinkedHashMap<>();
            var conflicts=new HashSet<String>();
            String inherited="",section="";
            boolean shared=models && head.size()>=3 && head.size()%2==1
                    && rows.subList(i+1,Math.min(i+101,rows.size())).stream()
                    .filter(r->centered(head,r)).limit(2).count()==2;
            for(int j=i+1;j<rows.size() && j<=i+100;j++) {
                var row=rows.get(j);
                if(row.isEmpty() || row.getFirst().y-rows.get(j-1).getFirst().y>36) break;
                if(row.size()==1) {
                    inherited="";
                    var note=row.getFirst();
                    if(note.text.matches("[0-9]{1,2}")) continue;
                    if(stats && note.left<head.get(1).left) continue;
                    if(!models || note.left<head.get(1).left || note.right>head.getLast().right) break;
                    var branch=Pattern.compile("[一-龥]{2,8}[(（]([一-龥]{2,10})[)）]").matcher(note.text);
                    if(branch.matches()) section=branch.group(1);
                    else if(note.text.matches("[一-龥]{2,8}")) section=note.text;
                    else break;
                    continue;
                }
                if(LABEL.matcher(row.getFirst().text).matches()) break;
                var cells=align(head,row);
                if(shared && centered(head,row)) {
                    cells=new String[head.size()];
                    Arrays.fill(cells,row.getLast().text);
                    cells[0]=row.getFirst().text;
                }
                if(cells==null) {
                    inherited="";
                    if(stats || models && Math.abs(row.getFirst().left-head.getFirst().left)<10) continue;
                    break;
                }
                String field=cells[0];
                if(vertical && !model(field)) break;
                if(stats && field.isEmpty() && labels.get(1).matches("(?i)(?:test )?conditions?|(?:测试)?条件|工况") && !cells[1].isEmpty()) field=inherited;
                if(field.isEmpty()) { inherited=""; continue; }
                inherited=field;
                String unit="",condition=section;
                for(int k=1;k<head.size();k++) {
                    if(labels.get(k).matches("(?i)units?|单位")) unit=cells[k];
                    if(labels.get(k).matches("(?i)(?:test )?conditions?|(?:测试)?条件|工况")) condition=cells[k].replace(" ","");
                }
                if(!condition.isEmpty() && ConditionGraph.condition("0(@"+condition+")").isEmpty()) continue;
                if(!unit.matches("[a-zA-ZμµΩ℃°%/²³]{0,12}")) continue;
                for(int k=1;k<head.size();k++) {
                    String label=labels.get(k);
                    if(label.matches("(?i)units?|单位|(?:test )?conditions?|(?:测试)?条件|工况")) continue;
                    if(stats && statistic(label).isEmpty()) continue;
                    String id=models?label:vertical?field:titles.getFirst();
                    String key=vertical?label:field;
                    String suffix=unit;
                    var u=UNIT.matcher(key);
                    if(u.matches()) {
                        // Parentheses may denote a symbol. Never override a dedicated unit column.
                        if (!suffix.isEmpty() && !suffix.equals(u.group(2))) continue;
                        key=u.group(1);
                        suffix=u.group(2);
                    }
                    if(!FIELD.matcher(key).matches()) continue;
                    if(stats && key.endsWith("范围") && key.length()>4) key=key.substring(0,key.length()-2);
                    if(stats) key=statistic(label)+key;
                    var value=MEASURE.matcher(cells[k].replace(" ",""));
                    if(!value.matches()) continue;
                    if(!value.group(2).isEmpty() && !suffix.isEmpty() && !suffix.equals(value.group(2))) continue;
                    String raw=value.group(1).replace(",","")+(value.group(2).isEmpty()?suffix:value.group(2));
                    if(!condition.isEmpty()) raw+="(@"+condition+")";
                    var byField=facts.computeIfAbsent(id,x->new LinkedHashMap<>());
                    String tuple=key+"\t"+condition;
                    String prior=byField.putIfAbsent(tuple,key+"\t"+raw);
                    if(prior!=null && !prior.equals(key+"\t"+raw)) conflicts.add(id);
                }
            }
            for(var entry:facts.entrySet()) {
                if(entry.getValue().size()<2 || conflicts.contains(entry.getKey()) || tables.size()>=500) continue;
                var block=SpecificationTable.encode(entry.getKey(),"PDF p."+page,List.copyOf(entry.getValue().values()));
                if(!tables.contains(block)) tables.add(block);
            }
        }
    }

    // A single value midway between the two central columns, repeated across rows.
    private static boolean centered(List<Box> header,List<Box> row) {
        if(row.size()!=2 || Math.abs(row.getFirst().left-header.getFirst().left)>8
                || !MEASURE.matcher(row.getLast().text.replace(" ","")).matches()) return false;
        int mid=header.size()/2;
        float a=header.get(mid).center(),b=header.get(mid+1).center();
        return Math.abs(row.getLast().center()-(a+b)/2)<(b-a)*0.10;
    }

    private static String[] align(List<Box> head,List<Box> row) {
        String[] cells=new String[head.size()];
        Arrays.fill(cells,"");
        for(var box:row) {
            int index=-1;
            float best=Float.MAX_VALUE;
            for(int k=0;k<head.size();k++) {
                var h=head.get(k);
                float distance=Math.min(Math.abs(h.center()-box.center()),Math.abs(h.left-box.left));
                if(distance<best) { best=distance; index=k; }
            }
            if(index<0 || !cells[index].isEmpty()) return null;
            float pitch=Float.MAX_VALUE;
            if(index>0) pitch=head.get(index).center()-head.get(index-1).center();
            if(index+1<head.size()) pitch=Math.min(pitch,head.get(index+1).center()-head.get(index).center());
            if(best>pitch*0.38f) return null;
            cells[index]=box.text;
        }
        return cells;
    }
}
