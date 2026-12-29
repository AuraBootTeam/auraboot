package com.auraboot.framework.rag.service;

import com.auraboot.framework.aurabot.service.KnowledgeFactGuard;
import com.auraboot.framework.rag.dto.RetrievalResult;
import java.util.*;
import java.util.regex.Pattern;

/** One model per block. Never join cells across a model, document or revision. */
final class SpecificationTable {
    static final String PREFIX = "# Specification: ";
    static final String APPENDIX = "\n\n\u001eKB-TABLES\u001e\n";
    private static final Pattern MODEL = Pattern.compile(
            "(?i)(?<![a-z0-9_./-])(?:[0-9]{1,4}[a-z]{1,5}[0-9]{2,8}[a-z0-9]*(?:[-./_][a-z0-9]+)*|(?-i:[A-Z]{2,6}[a-z]{2,10} [A-Z][a-z]{2,9})|[a-z]{2,24}(?:[-_][a-z]{1,12}){0,2}[-_ ]?\\d{1,10}[a-z0-9]*(?:,[0-9]{1,5}(?=[-_/]))?(?:[-./_][a-z0-9]+)*(?: +[a-z]\\d+)?)(?![a-z0-9_./-])");
    private static final Pattern HEADER = Pattern.compile("(?i)指标|项目|参数名称|参数项|参数|规格|属性|关键|关节|名称|parameter|specifications?|item|model|型号");
    private static final Pattern LABEL = Pattern.compile("(?i)产品型号|设备型号|型号|model(?: no[.]?)?");
    private static final Map<String,Pattern> DIMENSIONS = Map.of(
            "电压",Pattern.compile("[0-9] *[mk]?V(?![a-zA-Z])"),
            "电流",Pattern.compile("[0-9] *[mμ]?A(?![a-zA-Z])"),
            "频率",Pattern.compile("[0-9] *[kMG]?Hz(?![a-zA-Z])"),
            "功率",Pattern.compile("[0-9] *[mkM]?W(?![a-zA-Z])"),
            "温度",Pattern.compile("[0-9] *(?:°C|℃)"));
    private static final Pattern JOIN = Pattern.compile("以及|分别|对比|[和及与、]");
    private static final Pattern LIMIT = Pattern.compile("不适用|禁止|除外|例外|仅限|仅在|除非|条件|若|如果|不得|(?i:\\b(?:unless|except|only|if)\\b)");
    private SpecificationTable() {}

    private static boolean hasTimingClause(String text) {
        int start=text.indexOf('在');
        return start>=0 && Math.max(text.lastIndexOf('下'),text.lastIndexOf('时'))>start+1;
    }

    static boolean header(String s) { return HEADER.matcher(s).matches(); }
    static boolean modelLabel(String s) { return LABEL.matcher(s).matches(); }
    static boolean validModel(String s) { return MODEL.matcher(s).matches(); }
    private static String key(String s) { return s.toUpperCase(Locale.ROOT).replace(' ','-'); }
    private static String compact(String s) { return s.replaceAll("\\s","").toUpperCase(Locale.ROOT); }

    static Set<String> subjects(String query) {
        Set<String> ids = new LinkedHashSet<>();
        MODEL.matcher(ParameterAxis.withoutAxes(ConditionGraph.withoutCondition(query,ConditionGraph.requested(query)))).results().forEach(m -> ids.add(key(m.group())));
        return ids;
    }

    static String lookupPattern(String question) {
        // MODEL admits only literal letters, digits and a bounded set of separators.
        var ids = subjects(question);
        if (ids.isEmpty() || ids.size()>5) return null;
        return "^# Specification: ("+String.join("|",ids.stream()
                .map(s -> s.replace(".","[.]").replace("-","[- ]")).toList())+")\t";
    }

    static String encode(String model,String location,List<String> rows) {
        return PREFIX+model+"\t"+location+"\n"+String.join("\n",rows);
    }

    /** Plain-text exports of two-column tables. Require a unique model and explicit table headers. */
    static List<String> textTables(String text) {
        if (text.length()>80000 || !text.contains("\n") || text.contains("`") || !KnowledgeScope.allowTableProjection(text)) return List.of();
        var lines = text.lines().map(String::strip).toList();
        List<String> data = new ArrayList<>();
        String model = null;
        boolean active = false;
        for (String line : lines) {
            String[] cells=line.split("\\s+",2);
            if (cells.length!=2 || line.length()>180 || line.contains("\t")) { active=false; continue; }
            if (header(cells[0]) && cells[1].matches("(?i)参数|数值|范围|规格|值|values?|specifications?")) {
                active=true;
                continue;
            }
            if (!active) continue;
            if (modelLabel(cells[0])) {
                if (!validModel(cells[1]) || model!=null) return List.of();
                model=cells[1];
            } else if (cells[0].matches("[\\p{IsHan}a-zA-Z][\\p{IsHan}a-zA-Z0-9_()/（）.-]{0,30}"))
                data.add(cells[0]+"\t"+cells[1]);
            else active=false;
        }
        return model==null || data.size()<3 || data.size()>100 ? List.of() : List.of(encode(model,"Text",data));
    }

    static List<String> blocks(String text,boolean markdown,int size) {
        int split = text.indexOf(APPENDIX);
        var tables = split<0 ? (markdown ? textTables(text) : List.<String>of())
                : Arrays.asList(text.substring(split+APPENDIX.length()).split("\n\n"));
        if (split<0 && tables.isEmpty()) tables=SectionFacts.project(text);
        List<String> chunks = new ArrayList<>();
        for (String table : tables) {
            var lines = table.lines().toList();
            if (lines.size()<2 || !lines.getFirst().startsWith(PREFIX)) continue;
            String title = lines.getFirst();
            StringBuilder block = new StringBuilder(title);
            for (int index=1;index<lines.size();index++) {
                String line=lines.get(index);
                if (index+1<lines.size() && lines.get(index+1).startsWith("@cell "))
                    line+="\n"+lines.get(++index);
                if (block.length()>title.length() && block.length()+line.length()+1>size) {
                    chunks.add(block.toString());
                    block=new StringBuilder(title);
                }
                block.append('\n').append(line);
            }
            chunks.add(block.toString());
        }
        return chunks;
    }

    private record Entry(String model,String location,String label,String value,RetrievalResult hit) {}
    private static List<Entry> entries(String query,List<RetrievalResult> rows) {
        var ids=subjects(query);
        if (ids.isEmpty() || ids.size()>5 || query.length()>300) return List.of();
        String compact=compact(query);
        var requested=ParameterAxis.requested(query);
        List<Entry> matches=new ArrayList<>();
        for (var hit:rows) {
            String raw=hit.getContent();
            if (raw==null || !raw.startsWith(PREFIX) || raw.contains("`") || raw.length()>8000 || !KnowledgeScope.allowTableProjection(raw)) continue;
            var lines=raw.lines().toList();
            String[] title=lines.getFirst().substring(PREFIX.length()).split("\t",-1);
            if (title.length!=2 || !ids.contains(key(title[0])) || !title[1].matches("Text|PDF p[.]\\d+")) continue;
            for (String line:lines.subList(1,lines.size())) {
                String[] pair=line.split("\t",-1);
                if (pair.length!=2 || pair[0].isBlank() || pair[1].isBlank() || line.length()>250) continue;
                if (pair[0].startsWith("§ ")) continue;
                if (!requested.isEmpty() || pair[0].contains(" · ")) {
                    if (ParameterAxis.matches(pair[0],requested))
                        matches.add(new Entry(title[0],title[1],pair[0],pair[1],hit));
                    continue;
                }
                String field=compact(pair[0]);
                String bare = field.replaceFirst("[(（][^()（）]{1,15}[)）]$", "");
                if (bare.length()<2 || !compact.contains(bare)) continue;
                if (bare.matches("[A-Z0-9]+") && !Pattern.compile("(?i)(?<![a-z0-9])"+Pattern.quote(bare)
                        +"(?![a-z0-9])").matcher(query).find()) continue;
                matches.add(new Entry(title[0],title[1],pair[0],pair[1],hit));
            }
        }
        var graph=new ConditionGraph<Entry>();
        for (var m:matches) graph.add(key(m.model),compact(m.label),m.value,m);
        return graph.select(query);
    }

    static List<RetrievalResult> matchingRows(String question,List<RetrievalResult> rows) {
        return entries(question,rows).stream().map(Entry::hit).distinct().toList();
    }

    // Rank conditional evidence before neighboring facts. Do not remove competing sources:
    // conflicts are still resolved by the quotation gate across the original candidate set.
    static List<RetrievalResult> prioritized(String query,List<RetrievalResult> rows) {
        var found=entries(query,rows);
        String point=ConditionGraph.requested(query);
        Map<RetrievalResult,Integer> weights=new LinkedHashMap<>();
        for (var entry:found) {
            int score=compact(entry.label).length();
            if (!point.isEmpty() && point.equals(ConditionGraph.condition(entry.value))) score+=256;
            weights.merge(entry.hit,score,Math::max);
        }
        return weights.keySet().stream().sorted(Comparator.comparingInt(weights::get).reversed()).toList();
    }

    // A layout engine and the native layer may report the same measurement with
    // different spacing. Preserve adjacent digits, case-sensitive prefixes and conditions.
    static String comparisonValue(String raw) {
        return raw.replaceAll("(?<=[<>≤≥±]) +(?=[+−0-9-])","")
                .replaceAll("(?<=[0-9]) +(?=[a-zA-ZμµΩ℃°%])","")
                .replaceAll("(?<=[0-9℃%]) *[～~–—] *(?=[+−0-9-])","~")
                .replace("°C","℃");
    }

    static String quote(String question,List<RetrievalResult> rows) {
        var matches=entries(question,rows);
        var ids=subjects(question);
        var axes=ParameterAxis.requested(question);
        if (matches.isEmpty()) return axes.isEmpty() || ids.isEmpty() ? null : "暂未找到与型号、通道和参数类型一致的依据，请核对原表。";
        String missing="暂未找到全部型号和字段的完整依据，请核对原表。";
        String condition=ConditionGraph.requested(question);
        if (!condition.isEmpty()) {
            if (matches.stream().anyMatch(m->!condition.equals(ConditionGraph.condition(m.value)))) return missing;
            question=ConditionGraph.withoutCondition(question,condition);
        } else if (hasTimingClause(question)) return missing;
        if (LIMIT.matcher(question).find() || Pattern.compile("(?:为什么|能否|是否|如何|可否|换算|差多少|哪个更)").matcher(question).find()) return missing;
        Set<String> fields=new LinkedHashSet<>();
        for (var m:matches) fields.add(compact(m.label));
        if (!axes.isEmpty()) {
            if (axes.size()!=fields.size() || Pattern.compile("(?:条件下|温度|例外|除外|可以|同时|误差|纹波|精度|调节率|分辨率|持续|脉冲|[0-9]\\s{0,32}(?:℃|°C))").matcher(question).find()) return missing;
            if (Pattern.compile("(?:额定|保护)").matcher(question).find() && fields.stream().noneMatch(f->f.contains("额定") || f.contains("保护"))) return missing;
        }
        if (condition.isEmpty() && matches.stream().anyMatch(m->!ConditionGraph.condition(m.value).isEmpty()
                && m.value.contains("@")) && Pattern.compile("(?:工况|冷态|热态|在.|模式)").matcher(question).find()) return missing;
        String rest=compact(MODEL.matcher(ParameterAxis.withoutAxes(question)).replaceAll(""));
        if (matches.stream().anyMatch(m->m.location.equals("Text") && m.value.contains(" · "))) {
            String[] parts=matches.getFirst().value.split(" · ",2);
            if (parts.length!=2 || matches.stream().anyMatch(m->!m.value.endsWith(" · "+parts[1]))) return missing;
            rest=rest.replace(compact(parts[1]),"");
            for (String field:fields) rest=rest.replace(field,"");
            if (!rest.replaceAll("工作条件|适用条件|测试条件|情况下|工况|条件|分别|是多少|多少|什么|[在的为是各时下和与、？?，,：:]","").isBlank())
                return missing;
        }
        if (!axes.isEmpty()) {
            rest=rest.replaceAll("额定输入|额定输出|过压保护|过流保护|输入|输出|额定|保护|电流|电压|功率|上限|下限|范围|最低|最高|最大|最小|到|伏特?|安培|瓦特?|分别|对比|以及|[和与及、的为是各有多少几什么哪些参数？?，,]","");
            if (!rest.isEmpty()) return missing;
        }
        for (String field:fields) rest=rest.replace(field.replaceFirst("[(（][^()（）]{1,15}[)）]$", ""),"");
        for (var dimension:DIMENSIONS.entrySet()) {
            if (matches.stream().allMatch(m -> dimension.getValue().matcher(m.value).find()))
                rest=rest.replace(dimension.getKey(),"");
        }
        if (Pattern.compile("(?:额定|最大|最小|峰值|典型|默认|极限|空载|过载|满载|工况|模式|版本|上限|下限|[0-9])").matcher(rest).find()) return missing;
        // A substring match must not answer a different physical dimension.
        for (String dimension:DIMENSIONS.keySet()) if (rest.contains(dimension)) return missing;
        if (JOIN.matcher(rest).find() && !rest.replaceAll("分别|对比|以及|[和与及、的为是各有是多少几什么哪些参数？?，,]","").isBlank())
            return missing;
        if (fields.size()*ids.size()>10) return missing;
        List<String> quotes=new ArrayList<>();
        for (String id:ids) for (String field:fields) {
            var candidates=matches.stream().filter(m -> key(m.model).equals(id) && compact(m.label).equals(field)).toList();
            if (candidates.isEmpty()) return missing;
            Entry entry=candidates.getFirst();
            if (candidates.stream().anyMatch(m -> !comparisonValue(m.value).equals(comparisonValue(entry.value))
                    || !Objects.equals(m.hit.getDocumentVersionPid(),entry.hit.getDocumentVersionPid())
                    || !Objects.equals(m.hit.getIndexReleasePid(),entry.hit.getIndexReleasePid())
                    || !Objects.equals(m.hit.getKbPid(),entry.hit.getKbPid())
                    || !Objects.equals(m.hit.getDocumentPid(),entry.hit.getDocumentPid())))
                return "暂未找到唯一依据，参数来源或数值不一致，请核对文件版本。"+candidates.stream()
                        .map(m -> Objects.toString(m.hit.getDocName(),"")+" "+m.location)
                        .distinct().limit(5).toList();
            if (entry.value.matches("(?i)-+|—+|N/?A|未知|无数据|待定") || LIMIT.matcher(condition.isEmpty()?entry.value:entry.value.replace("(@"+condition+")","")).find() || KnowledgeFactGuard.unitMismatch(question,entry.value)) return missing;
            quotes.add("`"+entry.model+" · "+entry.location+" · "+entry.label+" "+entry.value+"`");
        }
        return "匹配到以下原文，请核对适用条件。\n\n"+String.join("\n",quotes);
    }
}
