package com.auraboot.framework.rag.service;

import java.util.*;
import java.util.regex.Pattern;

/** Bind explicit section headings before chunk boundaries are introduced. Do not infer across unknown prose. */
final class SectionFacts {
    private SectionFacts() {}
    private static final Pattern SUBJECT=Pattern.compile("(?i)^(?:#{1,6} *)?(?:产品型号|设备型号|型号|model|系列) *[:：] *(.{2,48})$");
    private static final Pattern CONDITION=Pattern.compile("^(?:测试条件|工作条件|适用条件|测量条件|工况|试验条件) *[:：] *(.{1,60})$");
    private static final Pattern PROPERTY=Pattern.compile("^([\\p{IsHan}A-Za-z][\\p{IsHan}A-Za-z /_-]{1,28}) *[:：] *(.{1,100})$");

    static List<String> project(String text) {
        if (text.length()>1000000 || !KnowledgeScope.allowTableProjection(text) || text.contains("`")
                || !text.matches("(?s).*(?:型号|系列|(?i:model)) *[:：].*")) return List.of();
        List<String> out=new ArrayList<>();
        String subject=null,condition="",axis="";
        var rows=new ArrayList<String>();
        for (String line:text.lines().toList()) {
            String s=line.strip();
            if (s.isEmpty()) continue;
            var model=SUBJECT.matcher(s);
            if (model.matches()) {
                flush(out,rows,subject);
                subject=SpecificationTable.validModel(model.group(1)) ? model.group(1) : null;
                axis=""; condition="";
                continue;
            }
            if (subject==null) continue;
            if (s.matches(".*(?:除外|例外|若|禁止|另见|除非|仅限|注意|备注|[*＊†]).*")) {
                rows.clear(); subject=null; continue;
            }
            var bound=CONDITION.matcher(s);
            if (bound.matches()) { condition=bound.group(1); continue; }
            if (ParameterAxis.isAxis(s)) { axis=s; continue; }
            var property=PROPERTY.matcher(s);
            if (!property.matches() || !property.group(2).matches(".*[0-9].*") || property.group(2).contains("\t")
                    || !SpecificationTable.subjects(property.group(2)).isEmpty()) {
                rows.clear(); subject=null; continue;
            }
            String label=property.group(1).strip();
            rows.add((axis.isEmpty() ? "" : axis+" · ")+label+"\t"+property.group(2)
                    +(condition.isEmpty() ? "" : " · "+condition));
            if (rows.size()>150 || out.size()>150) return List.of();
        }
        flush(out,rows,subject);
        return out;
    }

    private static void flush(List<String> out,List<String> rows,String subject) {
        if (subject!=null && !rows.isEmpty()) out.add(SpecificationTable.encode(subject,"Text",rows));
        rows.clear();
    }
}
