package com.auraboot.framework.rag.service;

import java.util.*;
import java.util.regex.Pattern;

/** Single-document cursor over page-local parameter runs. Never inherit across a skipped page. */
final class DocumentRelations {
    private static final String ID="[A-Za-z]{2,18}[- ]?[0-9][A-Za-z0-9./_-]*";
    private static final Pattern LABEL=Pattern.compile("(?i)^(?:产品型号|设备型号|型号|model(?: no[.])?)[ ：:]+("+ID+")$");
    private static final Pattern FAMILY=Pattern.compile("^("+ID+") *(?:与|和|、|&) *("+ID+") *型[\\p{IsHan}]{1,15}$");
    private static final Pattern COLUMN=Pattern.compile("^(?:型号 +)?"+ID+"(?: +"+ID+"){1,5}$");
    private static final Pattern ROW=Pattern.compile("^([\\p{IsHan}a-zA-Z][\\p{IsHan}a-zA-Z/]{1,24}) +(.{1,90})$");
    private static final String NUM="[+−-]?\\d{1,9}(?:[.]\\d{1,8})?";
    private static final String UNIT="(?:[a-zA-ZμµΩ℃%°/]{1,10}(?: +[AD]C)?|分钟|小时|毫米|公斤|个|秒|片)";
    private static final String VAL="[≤<>≥±]? *"+NUM+"(?: *"+UNIT+")?";
    private static final Pattern VALUE=Pattern.compile("约? *"+VAL+"(?: *(?:~|～|至|—|–) *"+VAL+")?");
    private static final Pattern POINT=Pattern.compile("^("+VAL+") +(?:at|@) +("+VAL+")$",Pattern.CASE_INSENSITIVE);
    private static final Pattern BRANCH=Pattern.compile("^("+VAL+") +([\\p{IsHan}]{2,12}(?:（[\\p{IsHan}]{2,8}）)?)$");
    private static final Pattern WARNING=Pattern.compile("例外|除外|不适用|除非|仅限|仅适用|另见|禁止|[＊†]|(?i:\\bexcept|unless)");
    private static final Pattern FOOTER=Pattern.compile(".*©.*|.{2,50}(?:用户手册|使用说明书|操作手册|User Manual)|[0-9]{1,4}");
    private record Tail(int page,String model,String runningTitle,String condition) {}
    private Tail tail;

    static int density(String layer) {
        int score=0, bare=0, previous=-1, ascending=0;
        for (var raw:layer.lines().limit(250).toList()) {
            String line=raw.strip();
            if (line.length()>140 || line.matches(".*[.·…]{3,}.*")) continue;
            if (LABEL.matcher(line).matches() || COLUMN.matcher(line).matches()) score+=40;
            var pair=ROW.matcher(line);
            if (pair.matches() && VALUE.matcher(pair.group(2)).matches()) {
                if (pair.group(2).matches("[0-9]{1,4}")) {
                    int n=Integer.parseInt(pair.group(2));
                    if (n>=previous) ascending++;
                    previous=n;
                    bare++;
                }
                score+=3;
            }
            if (line.matches("(?:技术|产品|电气)?(?:参数|规格|技术数据)|续表")) score+=6;
        }
        // Running page references in a contents list are weak evidence.
        return bare>=5 && ascending*10>=bare*9 && score<=bare*3+6 ? 0 : score;
    }

    void page(int number,String layer,List<String> out) {
        Tail prev=tail;
        tail=null;
        if (layer.length()>80000 || out.size()>=500 || !KnowledgeScope.allowTableProjection(layer)
                || layer.contains("`") || WARNING.matcher(layer).find()) return;
        List<String> lines=layer.lines().map(s->s.replaceAll("[\\p{Zs}\\t]+"," ").strip()).filter(s->!s.isBlank()).toList();
        String title=lines.stream().filter(s->FOOTER.matcher(s).matches() && !s.contains("©") && s.length()>4)
                .findFirst().orElse("");
        // PDF writers often emit a running family title after the body.
        var footers=lines.stream().skip(Math.max(0,lines.size()-3)).filter(s->FAMILY.matcher(s).matches()).distinct().toList();
        if (footers.size()==1 && lines.stream().noneMatch(s->LABEL.matcher(s).matches() || COLUMN.matcher(s).matches())
                && lines.stream().anyMatch(s->s.matches("说明 值|项目 参数|参数 值"))) {
            lines=new ArrayList<>(lines);
            lines.remove(footers.getFirst());
            lines.addFirst(footers.getFirst());
        }
        var rows=new LinkedHashMap<String,Set<String>>();
        List<String> ids=List.of();
        boolean family=false,columns=false,common=false,explicit=false;
        String condition="";
        int count=0;
        if (prev!=null && prev.page+1==number && lines.stream().limit(5).anyMatch(s->s.equals("续表")
                || !prev.runningTitle.isEmpty() && s.equals(prev.runningTitle))) {
            ids=List.of(prev.model);
            condition=prev.condition;
        }
        for (int i=0;i<lines.size() && rows.size()<40;i++) {
            String line=lines.get(i);
            if (FOOTER.matcher(line).matches() || line.equals("续表")) continue;
            if (line.contains("适用于所有型号") && !line.contains("不适用")) common=true;
            var label=LABEL.matcher(line);
            var pair=FAMILY.matcher(line);
            if (label.matches() || i<5 && pair.matches() || COLUMN.matcher(line).matches()) {
                family=pair.matches();
                explicit=label.matches();
                columns=!family && !explicit;
                ids=explicit?List.of(label.group(1)):family?List.of(pair.group(1),pair.group(2)):
                        Arrays.asList(line.replaceFirst("^型号 +","").split(" +"));
                if (ids.stream().anyMatch(id->!SpecificationTable.validModel(id) || ParameterAxis.isAxis(id))
                        || new HashSet<>(ids).size()!=ids.size()) ids=List.of();
                condition="";
                count=0;
                continue;
            }
            if (ids.isEmpty()) continue;
            if (line.matches(".*(?:仅在|仅当|条件如下|适用范围|另有规定|型号变更|修订版).*")) {
                ids=List.of();
                continue;
            }
            if (line.matches("^(?:工况|测试条件|工作条件)[：:].{1,24}")) {
                condition=line.replaceFirst("^.*?[：:]","").strip();
                if (!condition.matches("[\\p{IsHan}]{2,10}|"+VAL)) ids=List.of();
                continue;
            }
            if (family && line.matches("(?i)table [0-9.]+:.*|说明 值|项目 参数|参数 值")) {
                condition="";
                continue;
            }
            if (columns && line.matches("^[0-9.]+ *[a-zA-Z/]{1,8} .+") && !line.matches(".*(?:例外|仅|条件|适用|模式).*")) continue;
            if (family && condition.isBlank()) {
                line=line.replaceFirst("^([一-龥]{2,20})\\[([A-Za-z]{1,6})\\]，带[一-龥]{1,10}保护 +","$1 ");
                line=line.replaceFirst("^([一-龥]{2,20}) +[0-9.]+ *× *[A-Za-z]+（最高 *("+VAL+")）$","$1上限 $2");
                var conditional=Pattern.compile("^([一-龥]{2,20}) +([一-龥]{2,12} *[<>≤≥] *"+VAL+") +("+VAL+")$").matcher(line);
                if (conditional.matches()) {
                    for (String id:ids) add(rows,id,conditional.group(1),conditional.group(3),conditional.group(2));
                    if (i+1<lines.size()) {
                        var variant=Pattern.compile("^([一-龥]{2,12})（("+ID+")） *("+VAL+")$").matcher(lines.get(i+1));
                        if (variant.matches() && ids.contains(variant.group(2)))
                            add(rows,variant.group(2),conditional.group(1),variant.group(3),variant.group(1));
                    }
                    continue;
                }
            }
            var m=ROW.matcher(line);
            if (!m.matches() || line.startsWith("型号 ") || line.startsWith("产品型号 ")) {
                if (!family || line.matches(".*(?:型号|版本|工况|系列).*")) ids=List.of();
                continue;
            }
            String field=m.group(1), value=m.group(2);
            if (field.matches("(?i)model|型号|设备型号|版本|系列|工况|条件") || field.endsWith("型号")) {
                ids=List.of();
                continue;
            }
            String[] cells=value.split(" +");
            if (columns && cells.length==ids.size() && Arrays.stream(cells).allMatch(s->s.matches(NUM))) {
                for (int k=0;k<ids.size();k++) add(rows,ids.get(k),field,cells[k],condition);
                continue;
            }
            if (columns && !common) continue;
            // Preserve a complete wrapped qualifier. A truncated note must not become a bare range.
            int mark=value.indexOf('（');
            if (mark>0 && condition.isEmpty() && VALUE.matcher(value.substring(0,mark).strip()).matches()) {
                String note=value.substring(mark+1);
                int end=i;
                while (!note.contains("）") && end+1<lines.size() && end-i<3) note+=lines.get(++end);
                if (note.matches("[^（）()@`]{2,140}）") && !WARNING.matcher(note).find()
                        && !note.matches(".*(?:型号|条件变更|另计|另有规定).*")) {
                    for (String id:ids) add(rows,id,field,value.substring(0,mark).replace('至','~').strip(),
                            note.substring(0,note.length()-1));
                    i=end;
                    count++;
                }
                continue;
            }
            if (VALUE.matcher(value).matches()) {
                value=value.replace('至','~');
                for (var id:ids) add(rows,id,field,value,condition);
                count++;
            } else if (condition.isEmpty()) {
                var at=POINT.matcher(value);
                if (at.matches()) for (var id:ids) add(rows,id,field,at.group(1),at.group(2));
                String[] branches=value.split("[，,]");
                if (branches.length>=2 && Arrays.stream(branches).allMatch(s->BRANCH.matcher(s.strip()).matches())) {
                    for (String b:branches) {
                        var branch=BRANCH.matcher(b.strip());
                        if (branch.matches()) for (var id:ids)
                            add(rows,id,field,branch.group(1),branch.group(2).replace("（","").replace("）",""));
                    }
                }
            }
        }
        if (explicit && ids.size()==1 && count>=2) tail=new Tail(number,ids.getFirst(),title,condition);
        collectCatalog(lines,rows);
        rows.forEach((model,facts)->{
            if (out.size()<500 && !facts.isEmpty() && facts.size()<=100) {
                String encoded=SpecificationTable.encode(model,"PDF p."+number,List.copyOf(facts));
                if (!out.contains(encoded)) out.add(encoded);
            }
        });
    }

    private static final Pattern CATALOG=Pattern.compile("^("+ID+") +("+NUM+" *[a-zA-ZμµΩ℃%/]{1,8}) +([一-龥]{2,14})(?:[，,].*)?$");
    private static final Pattern ATTRIBUTE=Pattern.compile("[，,] *("+NUM+" *[a-zA-Z]{2,8}) +([一-龥]{2,15})$");
    private static void collectCatalog(List<String> lines,Map<String,Set<String>> rows) {
        boolean catalog=false;
        for (String line:lines) {
            if (line.matches("(?:型号|选项|订货号|[一-龥]{2,10}) +(?:说明|描述|规格)")) {
                catalog=true;
                continue;
            }
            if (!catalog || rows.size()>60) continue;
            var item=CATALOG.matcher(line);
            if (item.matches() && SpecificationTable.validModel(item.group(1))) {
                add(rows,item.group(1),item.group(3),item.group(2),"");
                continue;
            }
            String id=line.split(" ",2)[0];
            if (!SpecificationTable.validModel(id)) { catalog=false; continue; }
            var attr=ATTRIBUTE.matcher(line);
            if (line.contains("：") && attr.find() && !line.matches(".*(?:条件|仅|不同|可选|最大|最小|适用).*"))
                add(rows,id,attr.group(2),attr.group(1),"");
        }
    }

    private static void add(Map<String,Set<String>> rows,String id,String field,String value,String condition) {
        if (rows.getOrDefault(id,Set.of()).size()>100) return;
        rows.computeIfAbsent(id,k->new LinkedHashSet<>()).add(field+"\t"+value+(condition.isEmpty()?"":"(@"+condition.replace(" ","")+")"));
    }
}
