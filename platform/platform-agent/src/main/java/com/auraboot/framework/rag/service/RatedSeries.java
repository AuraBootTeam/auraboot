package com.auraboot.framework.rag.service;

import java.util.*;
import java.util.regex.Pattern;

/** Corroborate a glued cover rating against both endpoints of a monotone grid on the next page. */
final class RatedSeries {
    private static final Pattern HEAD=Pattern.compile("^[一-龥]{2,20}(?:-[A-Za-z]+)?[(（]([a-zA-Z]{1,5})[)）][*]*$");
    private static final Pattern AXIS=Pattern.compile("^([一-龥]{2,20})(?:-[A-Za-z]+)?[(（]([a-zA-Z]{1,5})[)）]$");
    private static final Pattern SIMPLE=Pattern.compile("^([一-龥]{2,20}) +(.{1,60})$");
    private static final Pattern MEASURE=Pattern.compile("[+−-]?[0-9.]+(?:×[0-9.]+){0,3}(?:[a-zA-ZμµΩ℃%/]{1,10}|片|个|件|台|年)");
    private RatedSeries() {}

    static void project(String cover,String layer,int page,List<List<List<String>>> grids,List<String> out) {
        if (cover.length()>30000 || layer.length()>60000 || out.size()>=500
                || !KnowledgeScope.allowTableProjection(cover+layer) || layer.matches("(?s).*(?:仅适用|不适用|例外|除外|禁止).*")) return;
        for (var grid:grids) {
            if (grid.size()<3 || grid.size()>100) continue;
            var head=grid.getFirst();
            if (head.size()<4 || head.size()>48) continue;
            var unit=HEAD.matcher(head.getFirst());
            if (!unit.matches()) continue;
            List<String> axis=head.subList(1,head.size());
            if (axis.stream().anyMatch(v->!v.matches("[0-9]{1,6}"))) continue;
            boolean ordered=true;
            for (int i=1;i<axis.size();i++) if (Integer.parseInt(axis.get(i))<=Integer.parseInt(axis.get(i-1))) ordered=false;
            if (!ordered) continue;
            String endpoints=axis.getFirst()+"-"+axis.getLast();
            var matches=cover.lines().limit(12).map(s->s.replace(" ","").replace("–","-").replace("~","-"))
                    .filter(s->s.matches(".+"+endpoints+"[A-Za-z]{1,6}")).toList();
            if (matches.size()!=1) continue;
            String title=matches.getFirst();
            int split=title.lastIndexOf(endpoints);
            String model=title.substring(0,split),symbol=title.substring(split+endpoints.length());
            if (!SpecificationTable.validModel(model) || !(unit.group(1).equals(symbol) || unit.group(1).equals(symbol+"p"))) continue;
            var lines=layer.lines().map(String::strip).toList();
            int index=lines.indexOf(lines.stream().filter(s->s.startsWith(head.getFirst())
                    && s.replace(" ","").endsWith(String.join("",axis))).findFirst().orElse("<?>"));
            if (index<1) continue;
            var context=Pattern.compile(".*[（(]([一-龥]{2,15}条件)下?[）)]").matcher(lines.get(index-1));
            if (!context.matches()) continue;
            var facts=new LinkedHashSet<String>();
            for (int r=1;r<grid.size();r++) {
                var row=grid.get(r);
                if (row.size()!=head.size()) continue;
                var field=AXIS.matcher(row.getFirst());
                if (!field.matches()) continue;
                for (int c=1;c<row.size();c++) {
                    String value=row.get(c);
                    if (value.matches("[0-9]{1,6}(?:[.][0-9]{1,6})?"))
                        facts.add(field.group(1)+"\t"+value+field.group(2)+"(@"+context.group(1)+"、"+axis.get(c-1)+unit.group(1)+"档)\n@cell r"+r+"c"+c);
                }
            }
            if (facts.isEmpty()) continue;
            for (int i=0;i<lines.size();i++) {
                String text=lines.get(i).replaceAll("[(（][a-zA-Z]{1,8}[)）]","").replaceAll(" +[(（][A-Z]{2,8}[)）]","").strip();
                var row=SIMPLE.matcher(text);
                if (!row.matches()) continue;
                String value=row.group(2).split(" {2,}")[0].replace(" ","");
                if (MEASURE.matcher(value).matches() && !value.matches(".*[.]{2}.*"))
                    facts.add(row.group(1)+"\t"+value+"\n@cell r"+i+"c1");
            }
            out.add(SpecificationTable.encode(model,"PDF p."+page,List.copyOf(facts)));
            return;
        }
    }
}
