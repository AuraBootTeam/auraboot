package com.auraboot.framework.rag.service;

import com.auraboot.framework.aurabot.service.KnowledgeFactGuard;
import com.auraboot.framework.rag.dto.RetrievalResult;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.List;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.*;

class ManualEvidenceTest {
    private final ChunkingService service = new ChunkingService();
    private static RetrievalResult hit(String body) {
        return RetrievalResult.builder().content(body).build();
    }

    @Test void retainsSectionHierarchyAndTableHeaders() {
        String rows = "|部件|质量|\n|---|---|\n|左侧驱动组件|320 g|\n|右侧控制组件|450 g|";
        var chunks = service.chunk("# 设备\n## 参数\n"+rows+"\n## 安装\n先关闭电源。",40,4);
        assertThat(chunks).hasSize(3);
        assertThat(chunks.subList(0,2)).allMatch(c -> c.content().startsWith("# 设备\n## 参数\n|部件|质量|"));
        assertThat(chunks.getLast().content()).isEqualTo("# 设备\n## 安装\n先关闭电源。");
    }

    @Test void literalCommentsInNonMarkdownFilesAreNotSectionTitles() {
        var pipeline = new KbChunkIngestPipeline(service,null,null,null);
        String text = "# sample command\n" + "Ordinary paragraph ends here.\n".repeat(8);
        var pdf = pipeline.split(text,64,0,"PDF");
        assertThat(pdf).hasSizeGreaterThan(1);
        assertThat(pdf.stream().filter(c -> c.content().contains("# sample command")).count()).isEqualTo(1);
        assertThat(pipeline.split(text,64,0,"md")).allMatch(c -> c.content().startsWith("# sample command"));
        assertThat(pipeline.split("@scope line=test\n"+text,90,0,"txt").getLast().content())
                .startsWith("@scope line=test").doesNotContain("sample command");
    }

    @Test void avoidsDecimalAndPartialLineBreaks() {
        var chunks = service.chunk("检测台测试结束后确认。\n输出电压为12.65 V。\n检测外壳是否完好。",21,4);
        assertThat(chunks).anyMatch(c -> c.content().contains("12.65 V"));
        assertThat(chunks.get(1).content()).startsWith("输出电压");
    }

    @Test void bindsTheOperatingPointAndKeepsTheException() {
        String source = "参数说明\n控制器在8 V模式下的待机电流为35 mA。\n但过载时禁止使用。\n维护结束。";
        String q = "控制器在8 V模式下的待机电流是多少？";
        assertThat(TechnicalPassage.quote(q,List.of(hit(source)))).contains("35 mA","过载");
        assertThat(TechnicalPassage.quote(q,List.of(hit(source.replace("8 V","18 V"))))).isNull();
        assertThat(TechnicalPassage.quote(q,List.of(hit(source),hit(source.replace("35","36"))))).isNull();
        String other = "控制器在18 V模式下的待机电流为35 mA。";
        assertThat(KnowledgeFactGuard.supportedCandidate(q,other,other)).isFalse();
    }

    @Test void sameUnitMayBeWrittenInWordsButNotRescaled() {
        String source = "静态电流为30.0 mA。";
        assertThat(KnowledgeFactGuard.supportedCandidate("静态电流","静态电流为30毫安",source)).isTrue();
        assertThat(KnowledgeFactGuard.supportedCandidate("静态电流","静态电流为30 A",source)).isFalse();
        assertThat(KnowledgeFactGuard.unitMismatch("电流是多少毫安","电流为30 A")).isTrue();
    }

    @Test void modelCanOnlyPermuteTheAuthorizedSet() throws Exception {
        var json = new ObjectMapper();
        var a = hit("first");
        var b = hit("second");
        var hits = List.of(a,b);
        assertThat(SemanticReranker.reorder(json,"{\"order\":[1,0]}",hits)).containsExactly(b,a);
        for (String order : List.of("[0]","[1,1]","[-1,0]","[1,3]","[0,1.0]","[0,\"1\"]"))
            assertThatThrownBy(() -> SemanticReranker.reorder(json,"{\"order\":"+order+"}",hits))
                    .isInstanceOf(IllegalArgumentException.class);
    }
}
