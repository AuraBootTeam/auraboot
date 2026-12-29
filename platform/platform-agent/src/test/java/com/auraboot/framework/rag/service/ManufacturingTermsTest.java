package com.auraboot.framework.rag.service;

import com.auraboot.framework.rag.config.SynonymConfig;
import com.auraboot.framework.rag.dto.RetrievalResult;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.*;

class ManufacturingTermsTest {
    @Test
    void literalOverridesWorkInBothDirectionsAndAffectRank() {
        var config = new SynonymConfig();
        config.setIndustry(Map.of("来料验收", List.of("收料检查"), "抽验", List.of("抽查")));
        var service = new QueryRewriteService(config);
        String q = "收料检查由谁抽查";
        var terms = service.terms(q);
        assertThat(terms.expand(q)).contains("来料验收", "抽验");
        assertThat(terms.supportedBy("来料验收须抽验")).isTrue();
        assertThat(service.terms("来料验收需要抽验").supportedBy(q)).isTrue();
        var weak = RetrievalResult.builder().content("收料检查站").hybridScore(0.4).build();
        var best = RetrievalResult.builder().content("来料验收须抽验").hybridScore(0.35).build();
        assertThat(service.rerank(List.of(weak, best), q, 1)).containsExactly(best);
        assertThatThrownBy(() -> config.setIndustry(Map.of("货品", List.of(".*"))))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    void singleConceptCannotEstablishSupportAndCanBeDisabled() {
        assertThat(ManufacturingTerms.from("返工").supportedBy("返修")).isFalse();
        assertThat(ManufacturingTerms.from("返工", Map.of("返修", List.of())).anchors()).isEmpty();
        assertThat(ManufacturingTerms.from("首次响应").anchors()).containsExactly("首次响应");
    }
}
