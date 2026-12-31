package com.auraboot.framework.rag.service;

import java.util.*;
import java.util.regex.Pattern;

/** Keep dense unprojected pages searchable. Page references never assert a row/model binding. */
final class PageEvidence {
    static final String SEP="\n\u001ePDF_PAGE_EVIDENCE\u001e\n";
    private static final Pattern HEADER=Pattern.compile("(?i)parameter|ratings|characteristics|technical data|specifications|参数|特性|规格");
    private static final Pattern VALUE=Pattern.compile("[0-9]\\s*(?:[mkμµM]?[VAWJΩFs]|Hz|rpm|mm|bar|°C|℃|%)(?![A-Za-z])");
    private record Candidate(int page,String text,long score) {}
    private final List<Candidate> pages=new ArrayList<>();
    void add(int page,String layer) {
        if(layer.length()>16000 || !HEADER.matcher(layer).find() || !KnowledgeScope.allowTableProjection(layer)
                || layer.contains(SEP) || layer.contains(SpecificationTable.APPENDIX)) return;
        long score=VALUE.matcher(layer).results().limit(100).count();
        if(score<4) return;
        pages.add(new Candidate(page,layer,score));
        pages.sort(Comparator.comparingLong(Candidate::score).reversed());
        if(pages.size()>8) pages.removeLast();
    }
    String append(String body,List<String> tables) {
        if(body.contains(SEP) || !KnowledgeScope.allowTableProjection(body)) return body;
        var result=new StringBuilder(body);
        for(var p:pages) {
            if(tables.stream().anyMatch(t->t.lines().findFirst().orElse("").endsWith("\tPDF p."+p.page))) continue;
            String header="PDF p."+p.page+"\n";
            StringBuilder fragment=new StringBuilder(header);
            for(String line:p.text.lines().toList()) {
                if(line.isBlank() || line.length()>320) continue;
                if(fragment.length()+line.length()>380) {
                    if(VALUE.matcher(fragment).find()) result.append(SEP).append(fragment);
                    fragment=new StringBuilder(header);
                }
                fragment.append(line).append('\n');
            }
            if(VALUE.matcher(fragment).find()) result.append(SEP).append(fragment);
        }
        return result.toString();
    }
}
