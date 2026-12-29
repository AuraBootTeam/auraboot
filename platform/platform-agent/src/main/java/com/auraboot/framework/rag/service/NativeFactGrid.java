package com.auraboot.framework.rag.service;

import java.util.*;
import java.util.regex.Pattern;
import com.auraboot.framework.rag.service.PdfParameterTables.Cell;
import com.auraboot.framework.rag.service.PdfRulings.Edge;

/** Resolve header paths in PDF points before chunking. Never shift sparse values across columns. */
final class NativeFactGrid {
    private NativeFactGrid() {}
    private static final String NUMBER="[≤≥<>±+−-]?[0-9]{1,10}(?:[.][0-9]{1,9})?";
    private static final String UNIT="(?:[μµnumkMG]?(?:Hz|A|V|W|VA|Ω|m|g|s|F|J|N|Pa|Wh|Ah)|°C|℃|%|rpm|bar|dB|mm²|mm2|[a-zA-Z]{1,4}/[a-zA-Z]{1,3})";
    private static final Pattern MEASURE=Pattern.compile("("+NUMBER+"(?:[~～–]"+NUMBER+")?)("+UNIT+")?");
    private static final Pattern FIELD=Pattern.compile("[\\p{IsHan}A-Za-z][\\p{IsHan}A-Za-z0-9/]{1,32}");
    // Qualifiers require a parent quantity. A complete field under a wider category
    // keeps its own lookup label and the group coordinates in its header path.
    private static final Pattern QUALIFIER=Pattern.compile(
            "(?i)min(?:imum)?|max(?:imum)?|typ(?:ical)?|nom(?:inal)?|avg|average|peak|[上下]限|最[大小]值?|典型值?|峰值|额定值?");
    private static final Pattern CAUTION=Pattern.compile("例外|除外|除非|仅适用|不适用|仅限|禁止|[†＊]|(?i:\\bexcept|unless)");
    record Header(int line,int firstColumn,int lastColumn,String text) {}
    record Fact(String model,String field,String value,String unit,String condition,int page,
                int row,int column,float x,float y,List<Header> path) {
        String data() { return field+"\t"+value+unit+(condition.isBlank()?"":"(@"+condition+")"); }
        String anchor() {
            var builder=new StringBuilder("@cell r"+row+"c"+column+" x"+Math.round(x)+" y"+Math.round(y));
            for (Header h:path) builder.append(" r").append(h.line).append("c").append(h.firstColumn)
                    .append("-").append(h.lastColumn);
            return builder.toString();
        }
    }

    static void project(org.apache.pdfbox.pdmodel.PDPage page,int number,List<List<Cell>> lines,List<String> out) {
        if (lines.size()>1200 || out.size()>=500) return;
        boolean grid=lines.stream().anyMatch(line->dataRow(line) || RowSpanGrid.header(line));
        var rules=grid ? PdfRulings.read(page) : new PdfRulings.Grid(List.of(),List.of());
        var spans=RowSpanGrid.rebuild(lines,rules);
        var facts=resolve(number,spans.lines(),rules.vertical(),spans.rows());
        Map<String,Set<String>> byModel=new LinkedHashMap<>();
        for (Fact fact:facts) {
            if (byModel.size()>=150 && !byModel.containsKey(fact.model)) continue;
            byModel.computeIfAbsent(fact.model,k->new LinkedHashSet<>()).add(fact.data()+"\n"+fact.anchor()+spans.anchor(fact.row));
        }
        byModel.forEach((key,rows)->{
            if (out.size()<500 && rows.size()<=120)
                out.add(SpecificationTable.encode(key,"PDF p."+number,List.copyOf(rows)));
        });
    }

    private static boolean dataRow(List<Cell> line) {
        return line.size()>=3 && line.size()<=48 && SpecificationTable.validModel(line.getFirst().text())
                && line.stream().skip(1).filter(c->MEASURE.matcher(compact(c.text())).matches()).limit(2).count()==2;
    }

    private static String compact(String text) {
        return text.replaceAll("[\\s\\p{Zs}]","").replace("...","~").replace('−','-').replace('～','~');
    }

    static List<Fact> resolve(int page,List<List<Cell>> lines,List<Edge> rules) {
        return resolve(page,lines,rules,Map.of());
    }

    private static List<Fact> resolve(int page,List<List<Cell>> lines,List<Edge> rules,Map<Integer,RowSpanGrid.Scope> spans) {
        List<Fact> facts=new ArrayList<>();
        if (lines.isEmpty() || lines.stream().flatMap(List::stream).anyMatch(c->c.text().contains("`")
                || !KnowledgeScope.allowTableProjection(c.text()))) return facts;
        List<Header> headers=new ArrayList<>();
        List<Float> stops=List.of();
        int previous=-2;
        for (int i=0;i<lines.size() && facts.size()<2500;i++) {
            var line=lines.get(i);
            var scope=spans.get(i);
            if (!dataRow(line) || rules.isEmpty()) continue;
            if (i>previous+1) {
                stops=boundaries(rules,line.getFirst().y());
                headers=headerPaths(lines,i,rules,stops);
            }
            previous=i;
            if (headers.isEmpty() || !boundaries(rules,line.getFirst().y()).equals(stops)) continue;
            String model=line.getFirst().text();
            if (scope==null && headers.stream().anyMatch(h->h.firstColumn==1 && RowSpanGrid.axis(h.text))) continue;
            for (int col=scope==null?1:2;col<stops.size()-1;col++) {
                final int k=col;
                var path=headers.stream().filter(h->h.firstColumn<=k && h.lastColumn>=k).toList();
                if (path.size()<2 || path.stream().anyMatch(h->CAUTION.matcher(h.text).find())) continue;
                var leaf=path.getLast();
                String unit=leaf.text.replaceAll("[()（）\\[\\]]","");
                if (!unit.matches(UNIT)) continue;
                String condition="",field="";
                for (int j=path.size()-2;j>=0;j--) {
                    Header h=path.get(j);
                    if (h.text.matches("[0-9.]+[a-zA-Z%℃]{1,7}")) {
                        condition=h.text;
                        continue;
                    }
                    if (!FIELD.matcher(h.text).matches()) break;
                    field=h.text;
                    while (j>0 && path.get(j-1).firstColumn<=h.firstColumn
                            && path.get(j-1).lastColumn>=h.lastColumn && FIELD.matcher(path.get(j-1).text).matches()
                            && (h.line-path.get(j-1).line==1 || h.line-path.get(j-1).line==2
                            && path.get(j-1).firstColumn==h.firstColumn && path.get(j-1).lastColumn==h.lastColumn
                            && inside(lines.get(h.line-1),stops.get(h.firstColumn),stops.get(h.lastColumn+1)).isEmpty())) {
                        Header parent=path.get(j-1);
                        if ((parent.firstColumn!=h.firstColumn || parent.lastColumn!=h.lastColumn)
                                && !QUALIFIER.matcher(field).matches()) break;
                        h=parent;
                        j--;
                        field=h.text+field;
                    }
                    break;
                }
                if (field.isEmpty() || field.length()>64) continue;
                if (scope!=null) {
                    if (!condition.isEmpty()) continue;
                    condition=scope.condition();
                }
                var cells=inside(line,stops.get(col),stops.get(col+1));
                if (cells.size()!=1) continue;
                Cell cell=cells.getFirst();
                String number=compact(cell.text());
                if (!number.matches(NUMBER)) continue;
                facts.add(new Fact(model,field,number,unit,condition,page,i,col,cell.x(),cell.y(),path));
            }
        }
        if (facts.isEmpty() && spans.isEmpty()) vertical(page,lines,facts);
        return facts;
    }

    static List<Float> boundaries(List<Edge> edges,float y) {
        List<Float> xs=new ArrayList<>();
        edges.stream().filter(e->e.top()<y && e.bottom()>y).map(Edge::x).sorted().forEach(x->{
            if (xs.isEmpty() || x-xs.getLast()>2) xs.add((float)Math.round(x));
        });
        return xs;
    }

    private static List<Cell> inside(List<Cell> row,float left,float right) {
        return row.stream().filter(c->c.x()>=left-0.5 && c.x()<right-0.5).toList();
    }

    private static List<Header> headerPaths(List<List<Cell>> lines,int first,List<Edge> edges,List<Float> stops) {
        if (stops.size()<4 || stops.size()>50) return List.of();
        List<Header> result=new ArrayList<>();
        for (int i=first-1;i>=Math.max(0,first-10);i--) {
            var line=lines.get(i);
            if (line.isEmpty() || dataRow(line) || lines.get(i+1).getFirst().y()-line.getFirst().y()>36) break;
            var bounds=boundaries(edges,line.getFirst().y());
            if (bounds.size()<3) break;
            for (int j=1;j<bounds.size();j++) {
                float left=bounds.get(j-1),right=bounds.get(j);
                int from=-1,to=-1;
                for (int k=0;k<stops.size()-1;k++) {
                    float center=(stops.get(k)+stops.get(k+1))/2;
                    if (center>=left && center<right) {
                        if (from<0) from=k;
                        to=k;
                    }
                }
                StringBuilder name=new StringBuilder();
                for (Cell c:inside(line,left,right)) name.append(compact(c.text()));
                String text=name.toString().replaceAll("[（(][0-9]{1,2}[)）]","");
                if (from>=0 && !text.isEmpty()) result.addFirst(new Header(i,from,to,text));
            }
        }
        return result;
    }

    private static void vertical(int page,List<List<Cell>> lines,List<Fact> out) {
        Set<String> titles=new LinkedHashSet<>();
        lines.stream().limit(3).flatMap(List::stream).filter(c->c.y()<120 && c.y()-lines.getFirst().getFirst().y()<28)
                .map(Cell::text).filter(SpecificationTable::validModel).forEach(titles::add);
        if (titles.isEmpty()) {
            familyRows(page,lines,out);
            return;
        }
        if (titles.size()!=1) return;
        String model=titles.iterator().next();
        List<Fact> candidates=new ArrayList<>();
        for (int i=0;i<lines.size();i++) {
            List<Cell> row=lines.get(i);
            if (row.size()<2 || row.size()>16 || row.stream().anyMatch(c->CAUTION.matcher(c.text()).find())) continue;
            for (int j=1;j<row.size();j++) {
                Cell cell=row.get(j);
                var m=MEASURE.matcher(compact(cell.text()));
                if (!m.matches() || j+1<row.size() && row.get(j+1).x()-cell.x()<100) continue;
                int key=j-1;
                String unit=m.group(2)==null?"":m.group(2),prefix=compact(row.get(key).text());
                if (prefix.matches("\\["+UNIT+"\\]")) {
                    if (!unit.isEmpty() || key==0) continue;
                    unit=prefix.substring(1,prefix.length()-1);
                    key--;
                } else if (key>0 && prefix.matches("[(][a-zA-Z]{1,5}[)]")) key--;
                else if (key>0 && prefix.matches("[a-zA-Z]{1,4}") && cell.x()-row.get(key).x()<48
                        && row.get(key).x()-row.get(key-1).x()>42) key--;
                String field=compact(row.get(key).text());
                if (key>0 && row.get(key).x()-row.get(key-1).x()<42 && field.matches("[a-zA-Z][a-zA-Z0-9]{0,7}")) {
                    field=compact(row.get(--key).text())+field;
                }
                if (!FIELD.matcher(field).matches() || !field.matches(".*[\\p{IsHan}].*") || cell.x()-row.get(key).x()<45) continue;
                String condition="";
                if (i+1<lines.size()) {
                    List<Cell> next=lines.get(i+1);
                    if (next.size()>=2 && next.getFirst().text().matches("注释|备注|注|Note")) {
                        String note=compact(next.get(1).text());
                        var timing=Pattern.compile("^([一-龥]{2,5}?)(?:时间)?([0-9]+(?:分钟|小时|秒)后)(?:达到|测量|生效|适用).*").matcher(note);
                        if (!timing.matches() || CAUTION.matcher(note).find()) continue;
                        condition=timing.group(1)+timing.group(2);
                    }
                }
                var fact=new Fact(model,field,m.group(1),unit,condition,page,i,j,cell.x(),cell.y(),
                        List.of(new Header(i,key,j-1,field)));
                candidates.add(fact);
            }
        }
        // Require a repeated pair of anchors rather than a coincidental number in a drawing.
        Map<String,Integer> frequencies=new HashMap<>();
        for (Fact f:candidates) frequencies.merge(key(f,lines),1,Integer::sum);
        for (Fact f:candidates) if (frequencies.get(key(f,lines))>=3) out.add(f);
    }

    private static final Pattern SHARED=Pattern.compile("^(.{3,25}?) *(?:与|和|、|&) *(.{3,25}?) *型[一-龥]{1,16}$");

    /** A merged material subpanel can sit between two full-width rows in a family table. */
    private static void familyRows(int page,List<List<Cell>> lines,List<Fact> out) {
        var ids=new LinkedHashSet<String>();
        for (var line:lines.subList(0,Math.min(4,lines.size()))) for (Cell c:line) {
            var paired=SHARED.matcher(c.text());
            if (paired.matches() && SpecificationTable.validModel(paired.group(1)) && SpecificationTable.validModel(paired.group(2)))
                ids.addAll(List.of(paired.group(1),paired.group(2)));
        }
        if (ids.size()!=2) return;
        Cell name=null,value=null;
        for (int i=0;i<lines.size();i++) {
            var row=lines.get(i);
            if (row.size()==2 && row.getFirst().text().matches("说明|参数|项目") && row.getLast().text().matches("值|参数|数值")) {
                name=row.getFirst();
                value=row.getLast();
                continue;
            }
            if (name==null) continue;
            if (row.stream().anyMatch(c->c.text().matches(".*(?:仅限|除外|型号|条件|工况|表 [0-9]|Table [0-9]).*"))) {
                name=null;
                continue;
            }
            if (row.size()!=2 || Math.abs(row.getFirst().x()-name.x())>3 || Math.abs(row.getLast().x()-value.x())>3) continue;
            String field=compact(row.getFirst().text());
            var m=MEASURE.matcher(compact(row.getLast().text()));
            if (!FIELD.matcher(field).matches() || !m.matches() || m.group(2)==null || !field.matches(".*[一-龥].*")) continue;
            for (String id:ids) out.add(new Fact(id,field,m.group(1),m.group(2),"",page,i,1,row.getLast().x(),row.getLast().y(),
                    List.of(new Header(i,0,0,field))));
        }
    }

    private static String key(Fact f,List<List<Cell>> lines) {
        return Math.round(lines.get(f.row).get(f.path.getFirst().firstColumn).x()/4)+":"+Math.round(f.x/4);
    }
}
