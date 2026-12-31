package com.auraboot.framework.aurabot.service;

import com.auraboot.framework.agent.dto.ChatRequest;
import java.util.List;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.assertThat;

class KnowledgeRiskTest {
    @Test void dispositionNeedsAnExactSubjectStateAndOperation() {
        String source="箱体 XC62 的厚度为4毫米。隔离时禁止打包。";
        String direct=KnowledgeFactGuard.QUOTE_PREFIX+source+"`";
        String q="XC62 隔离时能否打包？";
        assertThat(KnowledgeFactGuard.preferModel(q,"隔离时不得打包。",direct,List.of(source))).isTrue();
        for(String wrong:List.of("不得打包","隔离时可以打包","XC61隔离时禁止打包","隔离时禁止入库","未隔离时禁止打包"))
            assertThat(KnowledgeFactGuard.preferModel(q,wrong,direct,List.of(source))).isFalse();
        assertThat(KnowledgeFactGuard.preferModel("XC62的厚度是多少？","箱体XC62的厚度为4毫米。",direct,List.of(source))).isTrue();
    }

    @Test void rejectHazardousAdviceWithoutWholeEvidence() {
        String rule="完成双人复核并锁紧护罩后方可送电。";
        var facts=List.of(rule);
        assertThat(KnowledgeFactGuard.deliver("何时送电？",rule,facts).route()).isEqualTo("model");
        for(String bad:List.of("直接送电","锁紧护罩后方可送电。","完成双人复核或锁紧护罩后方可送电。","直接旁路联锁。"))
            assertThat(KnowledgeFactGuard.deliver("下一步",bad,facts).route()).isEqualTo("blocked");
        assertThat(KnowledgeFactGuard.deliver("如何送电？",rule,List.of(rule,"检修时禁止送电")).route()).isEqualTo("blocked");
    }

    @Test void printedSeparatorRequiresTheQuestionAndNoConflictingSource() {
        var source=List.of("# Specification: AX-350\tPDF p.8\n重量\t7kg");
        String q="AX 350 的重量是多少？";
        String quote=KnowledgeFactGuard.QUOTE_PREFIX+"AX-350 · PDF p.8 · 重量 7kg`";
        assertThat(KnowledgeFactGuard.preferModel(q,"AX 350 的重量是7kg。",quote,source)).isTrue();
        assertThat(KnowledgeFactGuard.preferModel(q,"AX350 的重量是7kg。",quote,source)).isFalse();
        assertThat(KnowledgeFactGuard.preferModel(q,"AX 350 的重量是7kg。",quote,
                List.of(source.getFirst(),"# Specification: AX 350\tPDF p.7\n重量\t9kg"))).isFalse();
    }

    @Test void verbatimButUnrelatedEvidenceCannotBypassEitherRoute() {
        String q="XY-81 在24V下何时可以送电？";
        for(String other:List.of("XY-810 在24V下复核后方可送电。","XY-81 在12V下复核后方可送电。",
                "XY-81 在24V下复核后方可开盖。","XY-81 复核后方可送电。")){
            String direct=KnowledgeFactGuard.QUOTE_PREFIX+other+"`";
            assertThat(KnowledgeFactGuard.deliver(q,other,List.of(other)).route()).isEqualTo("blocked");
            assertThat(KnowledgeFactGuard.preferModel(q,other,direct,List.of(other))).isFalse();
            var req=new ChatRequest();
            req.setKnowledgeBaseIds(List.of("kb"));
            req.setMessage(q);
            assertThat(AuraBotChatService.knowledgeOnlyReply(req,false,false,direct)).startsWith("暂未找到");
        }
    }
}
