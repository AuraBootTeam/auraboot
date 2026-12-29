package com.auraboot.framework.rag.service;

import java.util.*;
import java.util.regex.Pattern;

/** Recover compact parameter cards and explicitly identified visual model matrices. */
final class ParameterCard {
    private static final Pattern TITLE=Pattern.compile("(?i)^(?:(?:产品型号|型号|model|type)[:： ]+)?([a-z]{2,20}[- ]?[0-9][a-z0-9_./-]*?)(?:[- ]?(?:…|[.]{3})| *系列)?$");
    private static final Pattern VALUE=Pattern.compile("[<>≤≥±+−-]?[0-9]{1,10}(?:[.][0-9]{1,8})? *(?:[pnumkMGµμ]?(?:Hz|Pa|V|A|W|F|J|N|m|g|s|Wh|Ah)|℃|°C|%|Ω|rpm|bar|dB|kA/m|mm/s|m/s|fps)(?: *[AD]C)?");
    private static final Pattern UNSAFE=Pattern.compile("除非|仅限|不适用|例外|除外|禁止|仅适用|另见|[†＊*]|(?i:\\bexcept|unless)");
    private static final Pattern PAIR=Pattern.compile("([一-龥]{2,20})(?:[A-Za-z]{1,6})?[ ：:]+(.{1,40})");
    private static final Pattern BRANCH=Pattern.compile("([一-龥]{2,15})[：:]");
    private String model;
    private int page;
    private static String clean(String text) {
        return text.replaceAll("[\\s\\p{Zs}]+"," ").strip();
    }

    void project(int number,String layer,List<List<List<String>>> grids,List<String> out) {
        String prior=page+1==number ? model : null;
        model=null;
        page=number;
        if (layer.length()>40000 || out.size()>=500 || !KnowledgeScope.allowTableProjection(layer)) return;
        List<String> lines=layer.lines().map(ParameterCard::clean).filter(s->!s.isEmpty()).limit(501).toList();
        if(lines.size()>500) return;
        var titles=new LinkedHashSet<String>();
        for(var line:lines) {
            var m=TITLE.matcher(line);
            if(m.matches() && SpecificationTable.validModel(m.group(1))) {
                String id=m.group(1);
                if(id.matches("(?i)(?:CH|IN|OUT|IO|DI|DO|AI|AO|PIN|PORT|FIG)[0-9]+")
                        || line.equals(id) && lines.indexOf(line)>3) continue;
                int split=id.lastIndexOf(' ')+1;
                if(split>0 && (QuantityToken.isMeasure(id,split,id.length())
                        || id.substring(split).matches("(?i)[0-9]+(?:[KMGT]i?B|bit|bytes?)"))) continue;
                titles.add(id);
            }
        }
        for(var grid:grids) matrix(number,grid,out);
        if(titles.size()>1 || lines.isEmpty()) return;
        if(titles.isEmpty()) {
            if(prior==null || !lines.getFirst().matches("(?i)续表|表格续页|continued|table continued")) return;
            model=prior;
        } else model=titles.iterator().next();
        if(lines.stream().anyMatch(s->UNSAFE.matcher(s).find())) { model=null;return; }
        boolean active=titles.isEmpty();
        String branch="";
        List<String> facts=new ArrayList<>();
        Set<String> seen=new HashSet<>();
        for(String line:lines) {
            var title=TITLE.matcher(line);
            if(title.matches() && model.equals(title.group(1))) {active=true;branch="";continue;}
            if(line.matches("(?i)^(?:产品型号|型号|model|type)[:： ].*")) {model=null;return;}
            if(!active) continue;
            var heading=BRANCH.matcher(line);
            if(heading.matches()) {branch=heading.group(1);continue;}
            var row=PAIR.matcher(line);
            if(!row.matches() || !VALUE.matcher(row.group(2)).matches()) {branch="";continue;}
            String key=row.group(1);
            String field=branch.isEmpty()?key:branch;
            String cond=branch.isEmpty()?"":"(@"+key+")";
            if(!seen.add(field+cond)) {model=null;return;}
            facts.add(field+"\t"+row.group(2).replace(" ","")+cond);
        }
        if(facts.size()>=2 && facts.size()<=50 && out.size()<500)
            out.add(SpecificationTable.encode(model,"PDF p."+number,facts));
        else model=null;
    }

    private static void matrix(int page,List<List<String>> grid,List<String> out) {
        if(grid.size()<3 || grid.size()>150) return;
        var head=grid.getFirst().stream().map(ParameterCard::clean).toList();
        if(head.size()<2 || head.size()>24 || !SpecificationTable.modelLabel(head.getFirst())
                || new HashSet<>(head).size()!=head.size()
                || !head.stream().skip(1).allMatch(SpecificationTable::validModel)) return;
        var columns=new ArrayList<List<String>>();
        for(String id:head) columns.add(new ArrayList<>());
        Set<String> names=new HashSet<>();
        for(var row:grid.subList(1,grid.size())) {
            if(row.size()!=head.size() || row.stream().anyMatch(s->UNSAFE.matcher(s).find())) return;
            String field=clean(row.getFirst());
            if(!field.matches("[一-龥A-Za-z][一-龥A-Za-z ]{1,28}") || !names.add(field)) return;
            for(int i=1;i<head.size();i++) {
                String value=clean(row.get(i));
                if(VALUE.matcher(value).matches()) columns.get(i).add(field+"\t"+value.replace(" ",""));
            }
        }
        for(int i=1;i<head.size() && out.size()<500;i++) if(columns.get(i).size()>=2)
            out.add(SpecificationTable.encode(head.get(i),"PDF p."+page,columns.get(i)));
    }
}
