package com.auraboot.framework.aurabot.service;

import com.auraboot.framework.agent.dto.ChatRequest;
import org.junit.jupiter.api.Test;
import java.util.List;
import static org.assertj.core.api.Assertions.assertThat;

class KnowledgeOnlyReplyTest {
    @Test
    void declinesWithoutCallingModelOnlyWhenExplicitlyBoundAndToolFree() {
        var request = new ChatRequest();
        request.setMessage("未收录的报警怎么处理？");
        assertThat(AuraBotChatService.knowledgeOnlyReply(request, false, true, null)).isNull();
        request.setKnowledgeBaseIds(List.of("kb"));
        assertThat(AuraBotChatService.knowledgeOnlyReply(request, false, true, null)).contains("暂未找到", "人工");
        assertThat(AuraBotChatService.knowledgeOnlyReply(request, true, true, null)).isNull();
        assertThat(AuraBotChatService.knowledgeOnlyReply(request, false, false, null)).isNull();
        assertThat(AuraBotChatService.knowledgeOnlyReply(request, false, false, "source")).isEqualTo("source");
        request.setMessage("Which component?");
        assertThat(AuraBotChatService.knowledgeOnlyReply(request, false, true, null)).contains("No applicable");
    }

    @Test
    void liveFactsRequireBusinessDataEvenWithStaticHits() {
        var request = new ChatRequest();
        request.setKnowledgeBaseIds(List.of("kb"));
        for (String message : List.of("今天库存多少", "报警现在还有吗", "本月客户投诉数量", "本月客诉总量", "当前可用库存")) {
            request.setMessage(message);
            assertThat(AuraBotChatService.knowledgeOnlyReply(request, false, false, "old")).contains("实时业务数据");
            assertThat(AuraBotChatService.knowledgeOnlyReply(request, true, false, "old")).isNull();
        }
    }
}
