package com.auraboot.framework.rag.service;

import com.auraboot.framework.rag.dto.RetrievalResult;
import com.auraboot.framework.rag.service.PdfParameterTables.Cell;
import com.auraboot.framework.aurabot.service.KnowledgeFactGuard;
import java.util.*;
import java.util.regex.Pattern;

/** A single product manual can identify its subject in a running title instead of a column. */
final class PageSpecs {
    private PageSpecs() {}
    private static final Pattern TITLE=Pattern.compile("(?i)指南|手册|说明书|数据表|规格书|manual|guide|data *sheet");
    private static final Pattern HEADER=Pattern.compile("(?i)^(?:[0-9. ]*)?(?:规格指标|规格参数|产品规格|技术指标|技术参数|主要参数|性能参数|specifications|technical data)$");
    private static final Pattern CONDITION=Pattern.compile("^(?:测试|工作|测量|试验|环境)条件[:：]");
    private static final Pattern UNSAFE=Pattern.compile("除外|不适用|不得|禁止|若|仅限|除非|例外|另见|[＊*†]|(?i:\\b(?:except|unless|only)\\b)");
    private static final Pattern CHANNEL=Pattern.compile("(?i)(?<![A-Z0-9])(?:CH|通道) *([0-9]{1,3})(?![0-9])");
    private static final Pattern MODE=Pattern.compile("独立|串联|并联|跟踪|恒压|恒流|恒功率|恒阻");
    private static final String MARK="§ ";
    private static String line(List<Cell> cells) {
        return String.join(" ",cells.stream().map(Cell::text).toList()).strip();
    }

    static void extract(List<List<Cell>> lines,int page,List<String> tables) {
        if (lines.size()<5 || lines.size()>180) return;
        Set<String> ids=new LinkedHashSet<>();
        int start=-1;
        for (int i=0;i<lines.size();i++) {
            String s=line(lines.get(i));
            if ((i<3 || i>=lines.size()-3) && TITLE.matcher(s).find()) ids.addAll(SpecificationTable.subjects(s));
            if (HEADER.matcher(s).matches() && start<0) start=i+1;
        }
        if (ids.size()!=1 || start<0 || start>=lines.size()) return;
        String model=ids.iterator().next();
        String condition="", group="";
        var records=new ArrayList<String>();
        float left=Float.MAX_VALUE;
        for (int i=start;i<lines.size();i++) {
            String s=line(lines.get(i));
            if (TITLE.matcher(s).find()) break;
            if (UNSAFE.matcher(s).find() || s.contains("\t") || s.contains("`")) return;
            if (CONDITION.matcher(s).find()) {
                if (s.length()>86) return;
                condition=s;
                group="";
                continue;
            }
            if (!SpecificationTable.subjects(s.replaceAll("(?<![A-Za-z0-9])[0-9.]+ *[AV](?![A-Za-z])","")).stream().allMatch(model::equals)) return;
            if (s.length()>138 || s.contains("。")) break;
            float x=lines.get(i).getFirst().x();
            left=Math.min(left,x);
            String first=s.split("\\s+",2)[0];
            if (x<=left+5 && CHANNEL.matcher(first).find() && !MODE.matcher(s).find()) group=first;
            if (x<=left+5 && !CHANNEL.matcher(first).find()) {
                group=first.matches("[\\p{IsHan}A-Za-z]{2,18}") ? first : "";
            }
            if (!s.matches(".*[0-9].*") || !s.matches(".*[\\p{IsHan}A-Za-z].*")) continue;
            String row=(group.isEmpty() || s.startsWith(group) ? "" : group+" ")+s;
            records.add(MARK+row+"\t"+(condition.isEmpty() ? "—" : condition));
        }
        if (records.size()<3 || tables.size()+records.size()>500) return;
        for (String record:records) {
            if (tables.size()>=500) return;
            tables.add(SpecificationTable.encode(model,"PDF p."+page,List.of(record)));
        }
    }

    private static Set<String> channels(String text) {
        var result=new LinkedHashSet<String>();
        CHANNEL.matcher(text).results().forEach(m->result.add(m.group(1)));
        return result;
    }

    private static String normalized(String s) {
        return s.replaceAll("\\s","").replace("输出额定值","额定输出").replace("输入额定值","额定输入");
    }

    private static boolean supports(String q,String row) {
        var asked=channels(q);
        var found=channels(row);
        boolean shared=row.contains("&") && asked.isEmpty();
        if (shared && !row.matches(".*[（(].*[0-9].*[）)].*")) return false;
        if (!shared && !asked.equals(found) && !((row.contains("独立") || row.contains("&")) && !asked.isEmpty() && found.containsAll(asked))) return false;
        String compact=normalized(row);
        var modes=MODE.matcher(compact);
        while (modes.find()) if (!q.contains(modes.group())) return false;
        var requestedModes=MODE.matcher(q);
        while (requestedModes.find()) if (!compact.contains(requestedModes.group())) return false;
        String rest=normalized(MODE.matcher(CHANNEL.matcher(q).replaceAll("")).replaceAll(""))
                .replaceAll("请问|是多少|分别|多少|有哪些|什么|范围|上限|下限|模式|支持|哪[一二三四五六七八九十]+档|[的？?、，,时]","");
        var qualifier=Pattern.compile("[（(]([^()（）]{1,30})[）)]").matcher(compact);
        if (qualifier.find() && qualifier.group(1).matches(".*[0-9].*")) {
            String bound=qualifier.group(1).replace("～","~");
            rest=rest.replace("到","~").replace("至","~").replace("～","~");
            if (!rest.contains(bound)) return false;
            rest=rest.replace(bound,"").replace("频段","").replaceFirst("^在","");
        }
        if (rest.length()<2 || Pattern.compile("(?:如何|为什么|是否|建议|能否|换算|[0-9])").matcher(rest).find()) return false;

        if (!found.isEmpty() && !compact.matches(".*(?:系数|误差|效应|精度|精确度|纹波|分辨率).*") && compact.contains("输出") && !compact.contains("保护")) {
            if (compact.matches(".*[0-9]V(?![a-zA-Z]).*")) rest=rest.replace("电压","");
            if (compact.matches(".*[0-9]A(?![a-zA-Z]).*")) rest=rest.replace("电流","");
        }
        if (rest.length()<2 || rest.matches("[和与及]+")) return false;
        for (String term:rest.split("[和与及]")) {
            if (term.isEmpty()) continue;
            if (!compact.replace("模式","").contains(term)) return false;
        }
        return !KnowledgeFactGuard.unitMismatch(q,row);
    }

    private record Match(RetrievalResult hit,String row,String condition,String location) {}
    private static List<Match> matches(String q,List<RetrievalResult> rows) {
        var ids=SpecificationTable.subjects(q);
        if (ids.size()!=1 || q.length()>300) return List.of();
        String model=ids.iterator().next();
        String focus=Pattern.compile(Pattern.quote(model),Pattern.CASE_INSENSITIVE).matcher(q).replaceAll("");
        var direct=single(focus,model,rows);
        return direct.isEmpty() ? paired(focus,model,rows) : direct;
    }

    private static List<Match> single(String focus,String model,List<RetrievalResult> rows) {
        List<Match> matches=new ArrayList<>();
        for (var hit:rows) {
            String text=hit.getContent();
            if (text==null || text.length()>800 || !KnowledgeScope.allowTableProjection(text)) continue;
            String[] parts=text.split("\n",-1);
            if (parts.length<2 || parts.length>3 || !parts[0].startsWith(SpecificationTable.PREFIX+model+"\tPDF p.")
                    || !parts[parts.length-1].startsWith(MARK) || UNSAFE.matcher(text).find()) continue;
            String[] cells=parts[parts.length-1].substring(MARK.length()).split("\t",-1);
            if (cells.length==2 && supports(focus,cells[0]))
                matches.add(new Match(hit,cells[0],cells[1],parts[0].substring(SpecificationTable.PREFIX.length())));
        }
        return matches;
    }

    /** Resolve coordinated subfields only when both have the same physical parent and provenance. */
    private static List<Match> paired(String focus,String model,List<RetrievalResult> rows) {
        String q=normalized(focus).replaceAll("分别|是多少|多少|范围|[的？?]","");
        var pair=Pattern.compile("([\\p{IsHan}]{2,8})[和与]([\\p{IsHan}]{2,8}?)(分辨率|精度|误差|额定值|上限|下限)").matcher(q);
        if (!pair.matches() || pair.group(1).equals(pair.group(2))) return List.of();
        List<Match> result=new ArrayList<>();
        for (String term:List.of(pair.group(1),pair.group(2))) {
            String label=pair.group(3)+term;
            var hits=single(label,model,rows);
            if (hits.size()!=1 || !normalized(hits.getFirst().row).startsWith(label)) return List.of();
            result.add(hits.getFirst());
        }
        var a=result.getFirst();
        var b=result.getLast();
        return a.location.equals(b.location) && a.condition.equals(b.condition)
                && Objects.equals(a.hit.getKbPid(),b.hit.getKbPid())
                && a.hit.getDocumentPid()!=null && Objects.equals(a.hit.getDocumentPid(),b.hit.getDocumentPid())
                && Objects.equals(a.hit.getIndexReleasePid(),b.hit.getIndexReleasePid())
                && Objects.equals(a.hit.getDocumentVersionPid(),b.hit.getDocumentVersionPid())
                && Math.abs(a.hit.getChunkIndex()-b.hit.getChunkIndex())==1 ? result : List.of();
    }

    static List<RetrievalResult> select(String q,List<RetrievalResult> rows) {
        return matches(q,rows).stream().map(Match::hit).toList();
    }

    static String quote(String q,List<RetrievalResult> rows) {
        var selected=matches(q,rows);
        if (selected.isEmpty()) return null;
        String model=SpecificationTable.subjects(q).iterator().next();
        if (selected.size()==2 && selected.equals(paired(q.toUpperCase(Locale.ROOT).replace(model,""),model,rows))) {
            var first=selected.getFirst();
            return "匹配到以下原文，请核对适用条件。\n\n`"+first.location.replace("\t"," · ")+" · "
                    +first.row+" / "+selected.getLast().row+(first.condition.equals("—") ? "" : " · "+first.condition)+"`";
        }
        if (selected.size()!=1) return "暂未找到唯一适用的参数行，请核对型号、条件和版本。";
        var m=selected.getFirst();
        return "匹配到以下原文，请核对适用条件。\n\n`"+m.location.replace("\t"," · ")+" · "+m.row
                +(m.condition.equals("—") ? "" : " · "+m.condition)+"`";
    }
}
