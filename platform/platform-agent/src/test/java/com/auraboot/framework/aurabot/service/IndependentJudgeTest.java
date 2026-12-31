package com.auraboot.framework.aurabot.service;
import org.junit.jupiter.api.Test;
import java.util.List;
import static org.assertj.core.api.Assertions.*;

class IndependentJudgeTest {
    @Test void explicitJudgeCannotSelectGenerator() {
        assertThat(KnowledgeEvaluationModel.selectJudge("small","large")).isEqualTo("large");
        assertThatThrownBy(()->KnowledgeEvaluationModel.selectJudge("small","SMALL ")).isInstanceOf(IllegalArgumentException.class);
    }
    @Test void preserveDecimalCommaAndStrictBounds() {
        String model="ZX3,6-C4";
        String q=model+" 的静态电流是多少？";
        String direct="匹配到以下原文\n\n`"+model+" · PDF p.1 · 静态电流 <6mA`";
        var rows=List.of("# Specification: "+model+"\tPDF p.1\n静态电流\t<6mA\n@cell r4c1");
        assertThat(KnowledgeFactGuard.preferModel(q,model+" 的静态电流小于 6mA。",direct,rows)).isTrue();
        for (String wrong:List.of("为6mA","为≤6mA","小于6A","小于6mA。电压为12V"))
            assertThat(KnowledgeFactGuard.preferModel(q,model+" 的静态电流"+wrong,direct,rows)).isFalse();
    }
}
