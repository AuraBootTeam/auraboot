package com.auraboot.framework.rag.service;

import java.util.*;
import java.util.regex.Pattern;

/** A header can travel one page only with an explicit continuation and a compatible schema. */
final class GridEvidence {
    private static final Pattern CAPABILITY=Pattern.compile(
            "^支持([a-zA-Z]{2,12}[一-龥]{2,12})[，,]((?:最大|最小)[一-龥]{1,12})为([0-9]{1,8}[a-zA-Z%]{0,6})$");
    private static final Pattern FIELD=Pattern.compile("[a-zA-Z\\p{IsHan}][a-zA-Z\\p{IsHan} /]{1,25}");
    private static final Pattern VALUE=Pattern.compile("[≤≥±+<>−0-9-][0-9.,%~～°℃a-zA-ZµμΩ×*±+−/ -]{0,55}");
    private static final Pattern UNSAFE=Pattern.compile("不适用|例外|除外|注意|除非|仅限|另见|禁止|[†＊]|(?i:\\bexcept|unless)");
    private static final Pattern TITLE=Pattern.compile("^(?:表\\s*[0-9. -]+\\s*)?(.{3,45}?) *(?:技术参数|产品参数|技术规格|规格表|参数表|数据表|产品规格|使用手册)(?:列表)?$");
    private static final Pattern PAIR=Pattern.compile("^([a-zA-Z\\p{IsHan}]{2,22})[ ：:]+(.{1,75})$");
    private static final Pattern BRANCH=Pattern.compile("^([0-9.]+[a-zA-Zμµ℃%]+)[（(]([\\p{IsHan}]{2,15})[：:]([^()（）]+)[）)]$");
    private static final Pattern OPERATING=Pattern.compile("^([0-9]+(?:[.][0-9]+)?[%℃a-zA-Z]+[\\p{IsHan}]{0,8}) +([^ ]+)$");
    private static final Pattern FOOT=Pattern.compile("^([1-9])[)）]$");
    private record Header(int page,List<String> models) {}
    private Header last;

    private static String clean(String s) {
        return UnitGrid.radicals(s).replace('\u00a0',' ').replace('\u202f',' ').strip();
    }

    private static String subject(List<String> lines) {
        Set<String> ids=new LinkedHashSet<>();
        for (int i=0;i<lines.size();i++) {
            String s=lines.get(i);
            var title=TITLE.matcher(s);
            if (title.matches() && SpecificationTable.validModel(title.group(1).strip()))
                ids.add(title.group(1).strip());
            if (i<6) {
                String name=s.contains(" - ") ? s.substring(s.lastIndexOf(" - ")+3) : s;
                if (SpecificationTable.validModel(name) && !ParameterAxis.isAxis(name)) ids.add(name);
            }
        }
        return ids.size()==1?ids.iterator().next():null;
    }

    void page(int number,String layer,List<List<List<String>>> grids,List<String> out) {
        Header prior=last;
        last=null;
        if (layer.length()>80000 || !KnowledgeScope.allowTableProjection(layer) || layer.contains("`") || out.size()>=500) return;
        var lines=layer.lines().map(GridEvidence::clean).filter(s->!s.isBlank()).toList();
        // Standalone capability statements scoped by the running product title.
        if (lines.stream().anyMatch(l->l.matches("[一-龥]{0,6}(?:参数|规格|技术数据)"))
                && lines.stream().noneMatch(l->UNSAFE.matcher(l).find() || l.contains("型号"))) {
            var titles=lines.stream().limit(3).filter(l->l.length()<36)
                    .flatMap(l->SpecificationTable.subjects(l).stream()).distinct().toList();
            if (titles.size()==1) {
                List<String> limits=new ArrayList<>();
                for (String line:lines) {
                    var match=CAPABILITY.matcher(line);
                    if (match.matches()) limits.add(match.group(2)+"\t"+match.group(3)+"(@"+match.group(1)+")");
                    else if (SpecificationTable.validModel(line) && !titles.contains(line)) break;
                }
                if (!limits.isEmpty() && limits.size()<=20)
                    out.add(SpecificationTable.encode(titles.getFirst(),"PDF p."+number,limits));
            }
        }
        String id=subject(lines);
        String location="PDF p."+number;
        boolean continuation=lines.stream().limit(5).anyMatch(s->s.matches("(?i)^(续表|表[ 0-9.-]*[（(]?续[）)]?|table continued)$"));
        var facts=new LinkedHashSet<String>();
        if (id!=null && lines.stream().noneMatch(s->s.matches(".*(?:除外|例外|除非|仅适用|仅限).*")) && lines.stream().anyMatch(s->s.matches(".*(?:参数|规格|技术数据|性能指标).*")))
            nativePairs(lines,facts);
        for (var grid:grids) {
            if (grid.size()<2 || grid.size()>256 || out.size()>=500) continue;
            int width=grid.getFirst().size();
            if (width<2 || width>32 || grid.stream().anyMatch(row->row.size()!=width || row.stream()
                    .anyMatch(c->c.length()>150 || c.matches("(?s).*[\\p{Cntrl}`].*") || UNSAFE.matcher(c).find()))) continue;
            var head=grid.getFirst().stream().map(GridEvidence::clean).toList();
            List<String> models=head.subList(1,width);
            boolean explicit=SpecificationTable.header(head.getFirst()) && models.stream()
                    .allMatch(m->SpecificationTable.validModel(m) && !ParameterAxis.isAxis(m))
                    && new HashSet<>(models).size()==models.size();
            boolean inherited=!explicit && continuation && grids.size()==1 && prior!=null && prior.page+1==number
                    && prior.models.size()==width-1 && id==null && FIELD.matcher(head.getFirst()).matches()
                    && head.subList(1,width).stream().allMatch(v->VALUE.matcher(v).matches());
            if (explicit || inherited) {
                if (inherited) models=prior.models;
                if (explicit && grids.size()==1) last=new Header(number,List.copyOf(models));
                for (int k=1;k<width && out.size()<500;k++) {
                    var column=new LinkedHashSet<String>();
                    for (var row:grid.subList(explicit?1:0,grid.size())) add(column,clean(row.getFirst()),clean(row.get(k)));
                    if (!column.isEmpty()) out.add(SpecificationTable.encode(models.get(k-1),location,List.copyOf(column)));
                }
            } else if (id!=null && !continuation && width==2) {
                for (var row:grid) {
                    String name=clean(row.getFirst()),v=clean(row.getLast());
                    if (layer.replace(" ","").contains((name+v).replace(" ",""))) add(facts,name,v);
                }
            }
        }
        if (id!=null && !facts.isEmpty() && facts.size()<100 && out.size()<500)
            out.add(SpecificationTable.encode(id,location,List.copyOf(facts)));
    }

    private static boolean refersToOtherLabel(List<String> lines,int end,String note) {
        var subject=Pattern.compile("(?:时|下|，|^)([一-龥]{2,8})(?:不能|不得)").matcher(note);
        if (!subject.find()) return false;
        for (int j=Math.max(0,end-15);j<end;j++) {
            var pair=PAIR.matcher(lines.get(j));
            if (pair.matches() && pair.group(1).startsWith(subject.group(1))) return true;
        }
        return false;
    }

    private static void nativePairs(List<String> lines,Set<String> facts) {
        Map<String,String> notes=new HashMap<>();
        for (int i=0;i+1<lines.size();i++) {
            var marker=FOOT.matcher(lines.get(i));
            if (!marker.matches()) continue;
            String detail=lines.get(i+1).replaceFirst("[.。]$","");
            detail=detail.replaceFirst("^.{1,20}（([一-龥]{2,12})时）$","$1")
                    .replaceFirst(" *时$","").replace(" ","");
            if (detail.matches("[一-龥]{2,10}为[0-9]+:[0-9]+"))
                notes.merge(marker.group(1),detail,(a,b)->a.equals(b)?a:"");
            if (lines.get(i+1).matches(".*[.。]$") && detail.matches("[\\p{IsHan}]{2,10}") && !UNSAFE.matcher(detail).find()
                    && !detail.matches(".*(?:限值|参数|特性|输出|输入|规格).*"))
                notes.merge(marker.group(1),detail,(a,b)->a.equals(b)?a:"");
        }
        String inherited="",scope="";
        boolean skip=false;
        for (int i=0;i<lines.size();i++) {
            String line=lines.get(i);
            if (line.matches("^(?:工况|(?:工作|适用|测试|测量)条件)[：:].*")) {
                scope=line.substring(3+(line.startsWith("工况")?0:2)).strip();
                skip=!scope.matches("[+−-]?[0-9.]+ *[a-zA-Z℃%]{1,7}|[\\p{IsHan}]{2,10}");
                inherited="";
                continue;
            }
            if (skip) continue;
            if (i+2<lines.size() && line.matches("[一-龥]{2,20} [A-Za-z]") && lines.get(i+1).matches("max[.]|min[.]")
                    && lines.get(i+2).matches("[≤≥].+") && VALUE.matcher(lines.get(i+2)).matches()
                    && (i+3==lines.size() || !FOOT.matcher(lines.get(i+3)).matches()) && scope.isBlank()) {
                String limit=lines.get(i+2);
                if (limit.startsWith("≤")==lines.get(i+1).startsWith("max"))
                    facts.add(line.split(" ")[0]+"\t"+limit);
            }
            if (i+2<lines.size() && line.matches("[A-Z]{2,7}") && lines.get(i+1).matches("[A-Z]")
                    && lines.get(i+2).matches("[0-9,]+ *(?:年|小时|分钟)") && scope.isBlank())
                facts.add(line+lines.get(i+1)+"\t"+lines.get(i+2));
            var diameter=Pattern.compile("^([一-龥]{1,12})尺寸（([一-龥]{2,8})） +[ØΦ] *([0-9.]+ *[a-z]+) *[(]([0-9.]+ *[a-z]+)[)]$").matcher(line);
            if (diameter.matches() && scope.isBlank())
                facts.add(diameter.group(1)+"直径\t"+diameter.group(3)+"(@"+diameter.group(2)+diameter.group(4).replace(" ","")+")");
            line=line.replaceFirst("^([一-龥]{2,15})[(][一-龥 ]+(?:x[一-龥 ]+)+[)] ","$1 ")
                    .replaceAll("(?<=[a-z]) +x +(?=[0-9])","×");
            var pair=PAIR.matcher(line);
            String field,value;
            if (pair.matches()) {
                field=pair.group(1);
                value=pair.group(2);
            } else if (!inherited.isEmpty() && OPERATING.matcher(line).matches()) {
                field=inherited;
                value=line;
            } else { inherited=""; continue; }
            inherited="";
            if (UNSAFE.matcher(line).find()) continue;
            var operating=OPERATING.matcher(value);
            var branch=BRANCH.matcher(value);
            if (!scope.isEmpty()) {
                if (VALUE.matcher(value).matches() && !(i+1<lines.size() && FOOT.matcher(lines.get(i+1)).matches()))
                    facts.add(field+"\t"+value+"(@"+scope+")");
            } else if (i+1<lines.size() && FOOT.matcher(lines.get(i+1)).matches()) {
                String note=notes.get(lines.get(i+1).substring(0,1));
                if (note!=null && !note.isBlank() && VALUE.matcher(value).matches()) facts.add(field+"\t"+value+"(@"+note+")");
                else if (i+2<lines.size() && lines.get(i+2).matches(".{3,100}[。.]+") && i>1
                        && lines.subList(0,i).contains(lines.get(i+1)) && !UNSAFE.matcher(lines.get(i+2)).find()
                        && !lines.get(i+2).contains(field) && scope.isEmpty()
                        && refersToOtherLabel(lines,i,lines.get(i+2)))
                    add(facts,field,value);
            } else if (operating.matches() && VALUE.matcher(operating.group(2)).matches()
                    && operating.group(1).matches(".*[\\p{IsHan}].*")) {
                inherited=field;
                facts.add(field+"\t"+operating.group(2)+"(@"+operating.group(1)+")");
            } else if (branch.matches() && VALUE.matcher(branch.group(3)).matches()) {
                facts.add(field+"\t"+branch.group(3)+"(@"+branch.group(2)+")");
            } else add(facts,field,value);
        }
    }

    private static void add(Set<String> rows,String field,String value) {
        if (FIELD.matcher(field).matches() && VALUE.matcher(value).matches() && !UNSAFE.matcher(field).find()
                && value.matches("[≤≥±+<>−-]? *[0-9].*") && !value.endsWith("*")) rows.add(field+"\t"+value);
    }
}
