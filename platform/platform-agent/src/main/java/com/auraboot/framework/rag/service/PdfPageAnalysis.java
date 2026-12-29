package com.auraboot.framework.rag.service;

import com.fasterxml.jackson.databind.ObjectMapper;
import org.apache.pdfbox.pdmodel.PDDocument;
import org.apache.pdfbox.rendering.PDFRenderer;
import org.slf4j.LoggerFactory;
import javax.imageio.ImageIO;
import java.io.*;
import java.nio.file.*;
import java.util.*;
import java.util.concurrent.*;
import java.util.regex.Pattern;

/** One document-local batch, with a fixed page, pixel and time budget. No network provider. */
final class PdfPageAnalysis {
    private static final org.slf4j.Logger LOG=LoggerFactory.getLogger(PdfPageAnalysis.class);
    private static final Semaphore SLOT=new Semaphore(1);
    private static final ObjectMapper JSON=new ObjectMapper();
    private static final Pattern TECH=Pattern.compile("续表|参数|规格|型号|技术数据|性能指标|电气特性|(?i:specifications|technical data|model no)");
    private static final String COMMON="的一是在了有和人这中大为上个国我以要他时用们生到作地于出就分对成可主发年动同工也能下过子说产种面而方后多定行学法所民得进经十之电着力当度全机数正高量应开它合由然前外天日社义事平形相表间样与关各重新线内因本部性理心点实制明如不水小从二现无体起加只最值标设参温压率输入规格产品功件流尺寸厚重型号电池光引组试测安要求质量";
    enum Quality { NATIVE, EMPTY, BROKEN }
    record Page(int number,int start,int end,boolean projected,Quality quality,boolean technical) {}
    record Result(String text,double confidence,int regions,List<List<List<String>>> tables) {}
    private PdfPageAnalysis() {}

    static Quality quality(String text) {
        int visible=0,bad=0,han=0,common=0;
        for (int i=0;i<text.length();i++) {
            char c=text.charAt(i);
            if (Character.isWhitespace(c)) continue;
            visible++;
            if (c=='\ufffd' || Character.getType(c)==Character.PRIVATE_USE || Character.isISOControl(c)) bad++;
            if (Character.isIdeographic(c)) {
                han++;
                if (COMMON.indexOf(c)>=0) common++;
            }
        }
        if (visible<5 && (han<3 || common==0)) return Quality.EMPTY;
        if (bad>=3 && bad*25>=visible || han>=60 && common*14<han || text.contains("(cid:") && text.split("[(]cid:",6).length>=5)
            return Quality.BROKEN;
        return Quality.NATIVE;
    }

    static Page describe(int number,int start,String text,boolean projected) {
        return new Page(number,start,start+text.length(),projected,quality(text),
                TECH.matcher(text).find() && text.chars().filter(Character::isDigit).limit(8).count()>=8);
    }

    static List<Page> select(String text,List<Page> pages) {
        Map<Integer,Integer> priorities=new HashMap<>();
        for (Page p:pages) {
            int priority=switch(p.quality) {
                case BROKEN -> 10000;
                case EMPTY -> 9000;
                case NATIVE -> {
                    String layer=text.substring(p.start,p.end);
                    int density=DocumentRelations.density(layer);
                    if (layer.length()<80000 && layer.lines().limit(300)
                            .filter(l->l.matches("(?i).*(?:specifications?|ratings?|characteristics|parameters?|技术参数|额定值|技术规格|测试条件|工况|型号|typ[.]? +max).*")).findAny().isPresent()
                            && layer.lines().limit(300).filter(l->l.matches(".*[0-9].*[0-9].*")).limit(5).count()>=5)
                        yield (p.projected?12:80)+Math.min(100,density);
                    yield p.projected || !p.technical && density<9 ? 0 : 1+Math.min(1000,density);
                }
            };
            priorities.put(p.number,priority);
        }
        for (int i=1;i<pages.size();i++) {
            Page before=pages.get(i-1),next=pages.get(i);
            int score=priorities.get(before.number);
            if (before.projected && before.quality==Quality.NATIVE)
                score=DocumentRelations.density(text.substring(before.start,before.end));
            if (before.quality==Quality.NATIVE && score>=40 && next.quality==Quality.NATIVE
                    && !next.projected && priorities.get(next.number)>=10)
                priorities.merge(next.number,score-1,Math::max);
        }
        long unresolved=priorities.values().stream().filter(n->n>=10).count();
        int budget=pages.size()<32?6:(int)Math.min(24,Math.max(6,unresolved));
        var ranked=pages.stream().filter(p->priorities.get(p.number)>0)
                .sorted(Comparator.comparingInt((Page p)->priorities.get(p.number)).reversed()).toList();
        if (pages.size()<32 || ranked.size()<=budget) return ranked.stream().limit(budget).toList();
        // A run of scans must not consume every slot before later digital specifications.
        Set<Page> chosen=new LinkedHashSet<>();
        ranked.stream().filter(p->p.quality==Quality.NATIVE && priorities.get(p.number)>=10)
                .limit(budget/2).forEach(chosen::add);
        for (Page page:ranked) if (chosen.size()<budget) chosen.add(page);
        return ranked.stream().filter(chosen::contains).toList();
    }

    static String apply(PDDocument doc,String text,List<Page> pages,List<String> tables) {
        String executable=System.getenv("AURA_RAG_PDF_WORKER");
        var selected=select(text,pages);
        if (selected.isEmpty()) return merge(text,pages,Map.of(),tables);
        if (executable==null || !executable.startsWith("/") || !Files.isExecutable(Path.of(executable))) {
            if (selected.stream().anyMatch(p->p.quality==Quality.BROKEN)) LOG.warn("Damaged PDF text detected without local OCR worker");
            return merge(text,pages,Map.of(),tables);
        }
        if (!SLOT.tryAcquire()) {
            LOG.warn("PDF analysis capacity exhausted, keeping native layer");
            return merge(text,pages,Map.of(),tables);
        }
        var accepted=new HashMap<Integer,Result>();
        try {
            for (int i=0;i<selected.size();i+=6) {
                if (!batch(doc,executable,selected.subList(i,Math.min(i+6,selected.size())),accepted)) break;
            }
        } finally {
            SLOT.release();
        }
        return merge(text,pages,accepted,tables);
    }

    private static boolean batch(PDDocument doc,String executable,List<Page> selected,Map<Integer,Result> accepted) {
        Path dir=null;
        Process process=null;
        try {
            dir=Files.createTempDirectory("rag-page-");
            var renderer=new PDFRenderer(doc);
            for (var p:selected) {
                var box=doc.getPage(p.number-1).getCropBox();
                float extent=Math.max(box.getWidth(),box.getHeight());
                if (!(extent>0) || !Float.isFinite(extent)) continue;
                float scale=Math.min(2.5f,1920f/extent);
                var image=renderer.renderImage(p.number-1,scale);
                try { ImageIO.write(image,"png",dir.resolve(p.number+".png").toFile()); }
                finally { image.flush(); }
            }
            process=new ProcessBuilder(executable,dir.toString()).redirectOutput(ProcessBuilder.Redirect.DISCARD)
                    .redirectError(ProcessBuilder.Redirect.DISCARD).start();
            if (!process.waitFor(100,TimeUnit.SECONDS) || process.exitValue()!=0) {
                LOG.warn("PDF analysis failed or timed out, keeping native layer");
                return false;
            }

            for (var p:selected) {
                Path file=dir.resolve(p.number+".json");
                if (!Files.isRegularFile(file) || Files.size(file)>512000) continue;
                Result r=JSON.readValue(file.toFile(),Result.class);
                if (r.text==null || r.tables==null || r.text.length()>60000 || r.text.contains(SpecificationTable.APPENDIX)
                        || !(r.confidence>=0.80 && r.confidence<=1) || quality(r.text)!=Quality.NATIVE) continue;
                accepted.put(p.number,r);
                LOG.info("PDF page {} quality={} regions={} grids={} confidence={}",p.number,p.quality,r.regions,r.tables.size(),r.confidence);
            }
            return true;
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            return false;
        } catch (IOException | RuntimeException error) {
            LOG.warn("PDF analysis unavailable ({})",error.getClass().getSimpleName());
            return false;
        } finally {
            if (process!=null && process.isAlive()) process.destroyForcibly();
            if (dir!=null) {
                try (var files=Files.list(dir)) {
                    for (Path f:files.toList()) Files.deleteIfExists(f);
                    Files.deleteIfExists(dir);
                } catch (IOException error) { LOG.warn("Cannot remove temporary PDF pages"); }
            }

        }
    }

    static String merge(String text,List<Page> pages,Map<Integer,Result> results,List<String> tables) {
        StringBuilder body=new StringBuilder();
        var grids=new GridEvidence();
        var fallback=new PageEvidence();
        var cards=new ParameterCard();
        var relations=new DocumentRelations();
        int start=0;
        for (var p:pages) {
            String layer=text.substring(p.start,p.end);
            var r=results.get(p.number);
            body.append(text,start,p.start);
            if (r!=null && p.quality!=Quality.NATIVE) {
                layer=r.text+"\n";
                tables.removeIf(t->t.lines().findFirst().orElse("").endsWith("\tPDF p."+p.number));
            }
            if (r!=null || p.quality==Quality.NATIVE) relations.page(p.number,layer,tables);
            if (p.quality==Quality.NATIVE || r!=null && r.confidence>=0.90)
                cards.project(p.number,layer,r!=null && r.confidence>=0.90 ? r.tables : List.of(),tables);
            if(r!=null && r.confidence>=0.90 && KnowledgeScope.allowTableProjection(layer))
                for(var grid:r.tables) RoleTable.visual(p.number,grid,tables);
            var previous=results.get(p.number-1);
            if (r!=null && previous!=null && p.quality==Quality.BROKEN && previous.confidence>=0.9 && r.confidence>=0.9)
                RatedSeries.project(previous.text,layer,p.number,r.tables,tables);
            if(!p.projected && (p.quality==Quality.NATIVE || r!=null && r.confidence>=0.90)) fallback.add(p.number,layer);
            body.append(layer);
            if (!p.projected && (r!=null || p.technical && p.quality==Quality.NATIVE))
                grids.page(p.number,layer,r==null?List.of():r.tables,tables);
            start=p.end;
        }
        return fallback.append(body.append(text.substring(start)).toString(),tables);
    }
}
