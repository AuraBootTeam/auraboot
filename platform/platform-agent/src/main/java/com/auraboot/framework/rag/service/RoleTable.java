package com.auraboot.framework.rag.service;

import java.util.*;
import java.util.regex.Pattern;
import com.auraboot.framework.rag.service.CoordinateTable.Box;

/** Column roles shared by native boxes and already reconstructed visual cells. */
final class RoleTable {
    private RoleTable() {}
    enum Role { FIELD, SYMBOL, CONDITION, UNIT, VALUE, MODEL, SUBJECT, MIN, TYP, MAX, UNKNOWN }
    record Column(Role role, String label, float center) {}

    private static final Pattern VALUE=Pattern.compile("([+±−<>≤≥-]?[0-9]+(?:,[0-9]{3})*(?:[.][0-9]+)?)([a-zA-Z°℃μµΩ%/²³]{0,12})");
    private static final Pattern UNITS=Pattern.compile("(?:[pnumkMGμµ]?(?:V|A|W|Wp|VA|Wh|Ah|Hz|F|H|Ω|s|J|Pa|m|g|N)|°C|℃|%|rpm|mm/s|m/s|L/min|bar|dB|nm|cm|kg|m²|mm²)");
    private static final Pattern SUFFIX=Pattern.compile("(.+?)\\s*[(（]([^()（）]{1,12})[)）]");
    static Role classify(String raw) {
        String s=raw.strip().toLowerCase(Locale.ROOT).replaceAll("[ .]","");
        return switch(s) {
            case "symbol","sym","符号","代号" -> Role.SYMBOL;
            case "type","model","型号","modelno","partnumber" -> Role.SUBJECT;
            case "parameter","parameters","description","item","characteristic","characteristics","参数","项目","技术参数","名称" -> Role.FIELD;
            case "conditions","testconditions","condition","testcondition","条件","测试条件","工况" -> Role.CONDITION;
            case "unit","units","单位" -> Role.UNIT;
            case "value","rating","ratings","数值","值" -> Role.VALUE;
            case "min","minimum","最小值" -> Role.MIN;
            case "max","maximum","最大值" -> Role.MAX;
            case "typ","typical","典型值" -> Role.TYP;
            default -> SpecificationTable.validModel(raw) && !raw.contains(" ")?Role.MODEL:HeaderModel.DEFAULT.predict(raw);
        };
    }

    static void visual(int page,List<List<String>> grid,List<String> tables) {
        if(grid.size()<3 || grid.size()>150) return;
        List<List<Box>> rows=new ArrayList<>();
        for(var line:grid) {
            if(line.size()!=grid.getFirst().size() || line.size()>32) return;
            var row=new ArrayList<Box>();
            for(int k=0;k<line.size();k++) {
                String raw=line.get(k);
                if(raw==null || raw.length()>96 || !KnowledgeScope.allowTableProjection(raw) || raw.matches("(?s).*[\\t\\r\\n\140].*")) return;
                if(!raw.isBlank()) row.add(new Box(k*60,k*60+20,rows.size()*10,raw.strip()));
            }
            if(!row.isEmpty()) rows.add(row);
        }
        project(page,rows,tables,"visual");
    }

    static void project(int page,List<List<Box>> rows,List<String> tables) {
        project(page,rows,tables,"native");
    }
    private static void project(int page,List<List<Box>> rows,List<String> tables,String source) {
        Set<String> titles=new LinkedHashSet<>();
        for(var r:rows.stream().limit(14).toList())
            if(r.size()==1 && classify(r.getFirst().text())==Role.MODEL) titles.add(r.getFirst().text());
        for(int i=0;i<rows.size() && tables.size()<500;i++) {
            var h=rows.get(i);
            if(h.size()<3 || h.size()>32) continue;
            if(i+1<rows.size() && h.stream().allMatch(b->classify(b.text())==Role.MODEL))
                stacked(page,rows,i,tables);
            var header=h.stream().map(b->new Column(classify(b.text()),b.text(),b.center())).toList();
            EnumMap<Role,Integer> indices=new EnumMap<>(Role.class);
            boolean invalid=false;
            Set<String> ids=new HashSet<>();
            for(int k=0;k<header.size();k++) {
                var c=header.get(k);
                if(c.role==Role.MODEL) invalid|=!ids.add(c.label);
                else invalid|=c.role==Role.UNKNOWN || indices.put(c.role,k)!=null;
            }
            if(invalid || !indices.containsKey(Role.FIELD)) continue;
            if(ids.isEmpty() && !indices.containsKey(Role.SUBJECT) && titles.size()!=1) continue;
            if(!ids.isEmpty() && (indices.containsKey(Role.SUBJECT) || indices.containsKey(Role.VALUE)
                    || indices.containsKey(Role.MIN) || indices.containsKey(Role.TYP) || indices.containsKey(Role.MAX))) continue;
            if(!indices.containsKey(Role.SYMBOL) && !indices.containsKey(Role.SUBJECT) && !indices.containsKey(Role.VALUE)
                    && (ids.isEmpty() || !indices.containsKey(Role.UNIT) && !indices.containsKey(Role.CONDITION))) continue;
            String rating="";
            for(int n=Math.max(0,i-3);n<i;n++) if(rows.get(n).getFirst().text().matches("(?i)(absolute )?maximum ratings?|最大额定值")) rating="最大";
            var facts=new ArrayList<ManufacturingFact>();
            for(int j=i+1;j<rows.size() && j<=i+120;j++) {
                var row=rows.get(j);
                if(row.isEmpty() || row.getFirst().y()-rows.get(j-1).getFirst().y()>40) break;
                var cells=bind(header,row);
                if(cells==null) continue;
                String field=cells[indices.get(Role.FIELD)];
                if(classify(field)==Role.FIELD) break;
                if(field.isEmpty() || field.length()>64 || !field.matches("[\\p{IsHan}A-Za-z0-9 −/()%-]+")) continue;
                String unit=indices.containsKey(Role.UNIT)?cells[indices.get(Role.UNIT)]:"";
                var suffix=SUFFIX.matcher(field);
                if(suffix.matches() && UNITS.matcher(suffix.group(2)).matches()) {
                    if(!unit.isEmpty() && !unit.equals(suffix.group(2))) continue;
                    field=suffix.group(1);
                    unit=suffix.group(2);
                }
                if(!unit.isEmpty() && !UNITS.matcher(unit).matches()) continue;
                String condition=indices.containsKey(Role.CONDITION)?cells[indices.get(Role.CONDITION)].replace(" ",""):"";
                if(!condition.isEmpty() && ConditionGraph.condition("0(@"+condition+")").isEmpty()) continue;
                field=EngineeringLexicon.field(field);
                if(!field.matches("[\\p{IsHan}A-Za-z][\\p{IsHan}A-Za-z0-9 /-]{1,47}")) continue;
                for(int k=0;k<header.size();k++) {
                    Column c=header.get(k);
                    String prefix=switch(c.role) {
                        case MIN -> "最小"; case TYP -> "典型"; case MAX -> "最大";
                        case MODEL,VALUE -> rating;
                        default -> null;
                    };
                    if(prefix==null) continue;
                    String id=c.role==Role.MODEL?c.label:indices.containsKey(Role.SUBJECT)?cells[indices.get(Role.SUBJECT)]:titles.iterator().next();
                    if(!SpecificationTable.validModel(id)) continue;
                    var m=VALUE.matcher(cells[k].replace(" ",""));
                    if(!m.matches() || !m.group(2).isEmpty() && !unit.isEmpty() && !unit.equals(m.group(2))) continue;
                    String u=unit.isEmpty()?m.group(2):unit;
                    if(!UNITS.matcher(u).matches()) continue;
                    String label=field.startsWith(prefix)?field:prefix+field;
                    facts.add(ManufacturingFact.of(id,label,condition,m.group(1),u,page,j,k,source));
                }
            }
            emit(page,facts,tables);
        }
    }

    // A repeated second header line joins identifiers only at aligned coordinates.
    private static void stacked(int page,List<List<Box>> rows,int start,List<String> tables) {
        var top=rows.get(start);
        var second=rows.get(start+1);
        if(second.size()<top.size()+1 || second.getFirst().right()>=top.getFirst().left()
                || second.getFirst().y()-top.getFirst().y()>20) return;
        var caption=SUFFIX.matcher(second.getFirst().text());
        if(!caption.matches() || !caption.group(2).matches("[A-Z]{2,8}")) return;
        var ids=new ArrayList<Column>();
        for(int k=0;k<top.size();k++) {
            Box a=top.get(k),b=second.get(k+1);
            String model=a.text()+b.text();
            if(Math.abs(a.center()-b.center())>6 || !b.text().matches("[A-Z][A-Z0-9.-]{1,14}")
                    || !SpecificationTable.validModel(model)) return;
            ids.add(new Column(Role.MODEL,model,a.center()));
        }
        if(ids.stream().map(Column::label).distinct().count()!=ids.size()) return;
        List<ManufacturingFact> facts=new ArrayList<>();
        for(int i=start+2;i<rows.size() && i<start+60;i++) {
            var row=rows.get(i);
            if(row.isEmpty() || row.getFirst().left()>top.getLast().right()) continue;
            if(row.getFirst().left()>=top.getFirst().left()-5) break;
            var field=SUFFIX.matcher(row.getFirst().text());
            if(!field.matches() || !UNITS.matcher(field.group(2)).matches()) continue;
            String raw=field.group(1).replaceFirst("-[A-Z]{2,10}$","");
            String label=EngineeringLexicon.field(raw);
            if(!label.matches("[一-龥]{2,32}")) continue;
            var bound=bind(ids,row.subList(1,row.size()));
            if(bound==null || Arrays.stream(bound).anyMatch(x->!x.matches("[0-9]+(?:[.][0-9]+)?"))) continue;
            for(int k=0;k<ids.size();k++) facts.add(ManufacturingFact.of(ids.get(k).label,label,caption.group(2),bound[k],field.group(2),page,i,k+1,"stacked"));
        }
        emit(page,facts,tables);
    }

    private static String[] bind(List<Column> header,List<Box> row) {
        var cells=new String[header.size()];
        Arrays.fill(cells,"");
        for(var b:row) {
            int k=0;
            while(k+1<header.size() && b.center()>(header.get(k).center+header.get(k+1).center)/2) k++;
            float x=header.get(k).center;
            float pitch=Math.min(k==0?Float.MAX_VALUE:x-header.get(k-1).center,
                    k==header.size()-1?Float.MAX_VALUE:header.get(k+1).center-x);
            if(k==header.size()-1 && b.left()>x+pitch*0.65) continue;
            if(!cells[k].isEmpty() || Math.abs(b.center()-x)>pitch*0.44) return null;
            cells[k]=b.text();
        }
        return cells;
    }

    private static void emit(int page,List<ManufacturingFact> facts,List<String> tables) {
        Map<String,Map<String,String>> groups=new LinkedHashMap<>();
        var conflicts=new HashSet<String>();
        for(var f:facts) {
            String cond=f.condition().isEmpty()?"":"(@"+f.condition()+")";
            var group=groups.computeIfAbsent(f.subject(),x->new LinkedHashMap<>());
            String line=f.property()+"\t"+f.quantity()+cond;
            String before=group.putIfAbsent(f.property()+"\t"+cond,line);
            if(before!=null && !before.equals(line)) conflicts.add(f.subject());
        }
        for(var g:groups.entrySet()) {
            if(tables.size()>=500) break;
            if(g.getValue().size()<2 || conflicts.contains(g.getKey())) continue;
            String block=SpecificationTable.encode(g.getKey(),"PDF p."+page,List.copyOf(g.getValue().values()));
            if(!tables.contains(block)) tables.add(block);
        }
    }
}
