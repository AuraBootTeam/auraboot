package com.auraboot.framework.aurabot.service;

import java.util.List;
import java.util.regex.Pattern;

/** A scalar claim must be traceable to one sheet, row, identifier and column. */
record SheetClaim(String id, String field, String value) {
    private static final Pattern CELL=Pattern.compile(
            "(# Sheet: [^\\n\\t·`]{1,64}) · (\\[Row [0-9]+]) · ([A-Za-z0-9_./-]{2,48}) · "
            +"(([\\p{IsHan}a-zA-Z]{2,30})(?:[(（]([A-Za-zμµΩ℃°%/]{1,10})[)）])?) = (\\S{1,60})");
    private static final Pattern RESTRICTED=Pattern.compile(
            "条件|例外|仅限|适用|工况|备注|说明|版本|修订|生效|失效|日期|批次|状态|(?i:condition|revision|status|note|date|except)");

    static SheetClaim bind(String question,String quote,List<String> evidence) {
        if (question==null || quote==null || question.length()>500 || quote.length()>500
                || !quote.startsWith(KnowledgeFactGuard.QUOTE_PREFIX+"# Sheet: ") || !quote.endsWith("`")
                || evidence==null || evidence.size()!=1) return null;
        var m=CELL.matcher(quote.substring(KnowledgeFactGuard.QUOTE_PREFIX.length(),quote.length()-1));
        if (!m.matches()) return null;
        String id=m.group(3),field=m.group(5),unit=m.group(6)==null?"":m.group(6),value=m.group(7);
        String name=field.replaceFirst("(编号|代码|名称)$","");
        if (name.length()<2 || !question.contains(name) || !question.contains(id)
                || KnowledgeFactGuard.unitMismatch(question,value)) return null;
        String source=evidence.getFirst();
        if (source==null || source.length()>16000) return null;
        var lines=source.lines().toList();
        if (lines.size()<3 || !lines.getFirst().equals(m.group(1)) || RESTRICTED.matcher(lines.get(1)).find()) return null;
        var headers=List.of(lines.get(1).split("\\t",-1));
        int col=headers.indexOf(m.group(4));
        if (col<2 || headers.lastIndexOf(m.group(4))!=col) return null;
        boolean seen=false;
        for (String line:lines.subList(2,lines.size())) {
            String[] cells=line.split("\\t",-1);
            if (cells.length!=headers.size()) return null;
            if (!cells[1].equalsIgnoreCase(id)) continue;
            if (seen || !cells[0].equals(m.group(2)) || !cells[1].equals(id)
                    || !value.equals(cells[col]+unit) || cells[col].isBlank()) return null;
            if (!cells[col].matches("[+-]?[0-9]+(?:[.][0-9]+)?")
                    && !(unit.isEmpty() && cells[col].matches("[A-Za-z]{1,12}[-_]?[0-9]+[A-Za-z0-9_-]*"))) return null;
            seen=true;
        }
        String q=question.replace(" ","");
        String attribute=attribute(field);
        String suffix="(?:是|为)?(?:多少|什么|几)?([一-龥a-zA-ZμµΩ℃°%/]{0,10})[？?]?";
        q=StatementEquivalence.canonical(q);
        var request=Pattern.compile(Pattern.quote(id)+"(?:的|对应的|使用的|使用哪个|对应哪个)?"+attribute+suffix).matcher(q);
        if (!seen || !request.matches()) return null;
        if (!request.group(1).isEmpty() && !KnowledgeFactGuard.unit(request.group(1)).equals(KnowledgeFactGuard.unit(unit)))
            return null;
        return new SheetClaim(id,field,value);
    }

    private static String attribute(String field) {
        String shortName=field.replaceFirst("(编号|代码|名称)$","");
        return "(?:"+Pattern.quote(field)+"|"+Pattern.quote(shortName)+")";
    }

    boolean matches(String answer) {
        String normalized=StatementEquivalence.canonical(answer);
        return normalized.matches(Pattern.quote(id)+"(?:的|对应的|使用的)?"+attribute(field)
                +"(?:是|为|[:：]) *"+Pattern.quote(StatementEquivalence.canonical(value)));
    }
}
