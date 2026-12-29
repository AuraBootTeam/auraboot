package com.auraboot.framework.rag.service;

import com.auraboot.framework.rag.dto.RetrievalResult;
import com.auraboot.framework.rag.service.PdfParameterTables.Cell;
import java.util.*;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;

class PageSpecsTest {
    private List<RetrievalResult> parse(String title,String extra) {
        List<List<Cell>> lines=new ArrayList<>();
        for (String text:List.of(title,"技术参数","测试条件：环境25℃","额定输出 CH4/CH5 独立 12V 6A",
                "CH4,CH5 串联 24V 6A","CH4,CH5 并联 12V 12A","分辨率 电压 1mV","  电流 2mA",extra))
            lines.add(List.of(new Cell(text.startsWith(" ") ? 120 : 20,lines.size()*16,text.strip())));
        var records=new ArrayList<String>();
        PageSpecs.extract(lines,8,records);
        var hits=new ArrayList<RetrievalResult>();
        for (String s:records) hits.add(RetrievalResult.builder().content(s).documentPid("manual")
                .chunkIndex(hits.size()).documentVersionPid("v2").kbPid("kb").build());
        return hits;
    }

    @Test void runningTitleAndModeBindToTheSameRow() {
        var rows=parse("QZ42 技术手册","重量 5kg");
        var scope=new KnowledgeScope("QZ42 CH4、CH5 并联时额定输出电流是多少？");
        assertThat(scope.parameterRows(rows)).hasSize(1);
        assertThat(scope.sourceExcerpt(scope.parameterRows(rows))).contains("12A","25℃","PDF p.8").doesNotContain("24V");
        for (String q:List.of("CH4 并联输出电压","CH5 输入电流","CH6 输出电压","CH4、CH5 输出电压"))
            assertThat(PageSpecs.select("QZ42 "+q,rows)).isEmpty();
    }

    @Test void coordinatedRowsRequireAdjacentChunksAndIdenticalProvenance() {
        var rows=parse("QZ42 说明书","重量 5kg");
        String q="QZ42 电压与电流分辨率分别是多少？";
        assertThat(PageSpecs.quote(q,rows)).contains("1mV","2mA");
        rows.get(4).setDocumentVersionPid("v3");
        assertThat(PageSpecs.quote(q,rows)).isNull();
        rows.get(4).setDocumentVersionPid("v2");
        rows.get(4).setChunkIndex(78);
        assertThat(PageSpecs.quote(q,rows)).isNull();
    }

    @Test void conflictingProductsFootnotesAndDuplicateFieldsAreNotCombined() {
        assertThat(parse("QZ42 QZ43 用户手册","重量 4kg")).isEmpty();
        assertThat(parse("QZ42 用户手册","注：高温除外")).isEmpty();
        var rows=parse("QZ42 用户手册","重量 4kg");
        assertThat(PageSpecs.quote("QZ42 重量是多少？",List.of(rows.getLast(),rows.getLast()))).startsWith("暂未找到");
    }

    @Test void aSingleSharedModifierCannotSubstantiateAnUnrelatedManualField() {
        String text="GX45 GX46 额定功率 10W 15W\n"+"安装须知和维护说明。".repeat(24);
        var row=RetrievalResult.builder().content(text).build();
        var answer=new KnowledgeScope("GX45 的电机额定扭矩是多少？").sourceExcerpt(List.of(row));
        assertThat(answer==null || !answer.contains("匹配到以下原文")).isTrue();
    }

    @Test void completeEvidenceLineBeatsDispersedKeywords() {
        String query="QZ42 运行环境海拔上限是多少？";
        assertThat(TechnicalPassage.lineCoverage(query,"QZ42 手册\n运行环境海拔上限 300m"))
                .isGreaterThan(TechnicalPassage.lineCoverage(query,"运行\n环境\n海拔\n上限"));
    }
}
