package com.auraboot.framework.rag.service;

import java.util.*;
import java.util.regex.Pattern;

/** Opt-in evaluation reference. Never used as a retrieval query, reranking feature or prompt. */
public final class RelationGrade {
    private RelationGrade() {}
    private record Fact(String subject,String axis,String field,String value,String condition) {}
    public static boolean enabled(String expected) { return expected.startsWith("@fact "); }

    private static List<Fact> parse(String expected) {
        List<Fact> facts=new ArrayList<>();
        if (!enabled(expected) || expected.length()>256) return facts;
        for (String spec:expected.substring(6).split(";;",-1)) {
            String[] f=spec.split("[|]",-1);
            if (f.length!=5 || facts.size()==5) return List.of();
            for (int i=0;i<f.length;i++) f[i]=f[i].strip();
            if (f[0].isEmpty() || f[2].isEmpty() || f[3].isEmpty()) return List.of();
            facts.add(new Fact(f[0],f[1],f[2],f[3],f[4]));
        }
        return facts;
    }

    static boolean valid(String expected) { return !parse(expected).isEmpty(); }

    private static String norm(String s) {
        return s.replaceAll("[\\s\\p{Zs}]+","").replaceAll("(?<=[0-9℃°a-zA-Z%])[—–](?=[+−0-9-])","~").replace('−','-').replace('～','~').replace('＜','<')
                .replace('＞','>').replace("<=","≤").replace(">=","≥").replace("°C","℃");
    }

    private static boolean token(String text,String term) {
        return term.isEmpty() || Pattern.compile("(?<![a-zA-Z0-9_])"+Pattern.quote(term)
                +"(?![a-zA-Z0-9_])").matcher(text).find();
    }

    private static boolean contains(Fact fact,String text) {
        if (text==null || text.length()>16000) return false;
        String title="",field=norm(fact.field),value=norm(fact.value);
        boolean hit=false;
        for (String row:text.split("[\\n；;。]")) {
            if (row.startsWith(SpecificationTable.PREFIX)) {
                title=row.substring(SpecificationTable.PREFIX.length()).split("\\t",2)[0].strip();
                continue;
            }
            String original=row.replaceAll("PDF p[.]\\d+","");
            if (!(title.isEmpty()?token(original,fact.subject):title.equals(fact.subject))) continue;
            if (!token(original,fact.axis)) continue;
            if (ParameterAxis.isAxis(fact.axis)) {
                String rest=original.replace(fact.axis," ");
                if (!ParameterAxis.withoutAxes(rest).equals(rest)) return false;
            }
            String line=norm(original);
            if (!line.contains(field) || !line.contains(norm(fact.condition))) continue;
            if (!fact.condition.isEmpty()) {
                String condition=norm(fact.condition);
                if (condition.matches(".*[0-9].*") && !Pattern.compile("(?<![a-zA-Z0-9.+−-])"+Pattern.quote(condition)
                        +"(?![a-zA-Z0-9.%℃Ω/])").matcher(line).find()) continue;
                if (Pattern.compile("(?:非|不在|除|不适用于)"+Pattern.quote(condition)
                        +"|"+Pattern.quote(condition)+"(?:除外|不适用)").matcher(line).find()) return false;
            }
            if (line.matches(".*(?:错误|并非|不是|非此|不等于|不能确定|无法确认).*")) return false;
            // An alphanumeric classification can lexically resemble a model identifier.
            String identities=original;
            if (field.matches(".*[a-zA-Z]$") && original.contains(field+" "+value))
                identities=original.replace(field+" "+value," ");
            if (value.matches("[A-Z]{1,5}[0-9]{1,4}[A-Z]?") && !value.equals(fact.subject))
                identities=identities.replaceAll("(?<![A-Za-z0-9_-])"+Pattern.quote(value)+"(?![A-Za-z0-9_-])"," ");
            var subjects=SpecificationTable.subjects(identities);
            if (subjects.size()>1 || (!subjects.isEmpty() && !subjects.contains(fact.subject.toUpperCase(Locale.ROOT).replace(' ','-'))
                    && SpecificationTable.validModel(fact.subject))) return false;
            String before=line.substring(0,line.indexOf(field));
            if (before.matches(".*(?:输入|输出|保护|最大|最小|额定|峰值|允许|禁止)$")
                    && !field.matches("^(?:输入|输出|保护|最大|最小|额定|峰值).*")) return false;
            String tail=line.substring(line.indexOf(field)+field.length());
            if (!fact.condition.isBlank()) tail=tail.replace(norm(fact.condition),"");
            tail=tail.replaceFirst("^[的为是:：=·（）()]+","");
            if (!tail.startsWith(value)) return false;
            String suffix=tail.substring(value.length());
            if (suffix.matches("^[A-Za-z0-9μµ%℃Ω./~±+×-].*") || suffix.contains(field)
                    || suffix.matches("^[或、,，][+−-]?[0-9].*")) return false;
            hit=true;
        }
        return hit;
    }

    public static boolean matches(String expected,String answer) {
        var facts=parse(expected);
        return !facts.isEmpty() && facts.stream().allMatch(f->contains(f,answer));
    }

    static int rank(String expected,List<String> hits) {
        int rank=0;
        for (var f:parse(expected)) {
            int found=0;
            for (int i=0;i<hits.size();i++) if (contains(f,hits.get(i))) { found=i+1; break; }
            if (found==0) return 0;
            rank=Math.max(rank,found);
        }
        return rank;
    }
}
