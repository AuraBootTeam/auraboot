package com.auraboot.framework.aurabot.service;

import com.auraboot.framework.agent.dto.ChatRequest;
import com.auraboot.framework.agent.dto.LlmChatRequest;
import com.auraboot.framework.agent.dto.LlmChatResponse;
import com.auraboot.framework.agent.provider.LlmProviderFactory;
import com.auraboot.framework.agent.runtime.LlmResponseGuard;
import com.auraboot.framework.agent.runtime.context.AgentContextAssembler;
import com.auraboot.framework.rag.d7.D7ContextAssembler;
import com.auraboot.framework.rag.d7.D7KnowledgeProperties;
import com.auraboot.framework.rag.d7.D7RagFusion;
import com.auraboot.framework.rag.dto.RetrievalResult;
import lombok.RequiredArgsConstructor;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.stereotype.Service;

import java.util.List;
import java.util.stream.Collectors;

/** Isolated raw-KB turn. No tools, memory, reference answer, or expected phrase enter generation. */
@Service
@RequiredArgsConstructor
public class KnowledgeEvaluationModel {
    private final LlmProviderFactory providers;
    private final ObjectProvider<AuraBotChatService> chat;
    private final AgentContextAssembler assembler;
    private final D7ContextAssembler contextAssembler;
    private final D7KnowledgeProperties settings;

    public record Output(String model, String answer, String direct, List<String> evidence) {}

    public Output generate(long tenant, String kb, String question, List<RetrievalResult> hits, String excerpt) throws Exception {
        var config = providers.resolveConfig(tenant, null);
        if (config == null || config.getDefaultModel() == null || config.getDefaultModel().isBlank())
            throw new IllegalStateException("No default model");
        var code = LlmProviderFactory.effectiveProviderCode(null, config);
        var provider = providers.getProvider(code);
        if (provider == null) throw new IllegalStateException("Missing model provider");
        String context = contextAssembler.buildFusedContext(D7RagFusion.fuse(List.of(), hits,
                settings.getRrfK(),settings.getCompiledRrfWeight()),settings.getContextMaxTokens());
        var request = new ChatRequest();
        request.setMessage(question);
        request.setKnowledgeBaseIds(List.of(kb));
        var bundle = assembler.assemble(new AgentContextAssembler.Request(tenant,null,null,"",context,List.of(kb)));
        var prompt = chat.getObject().buildSystemPrompt(tenant,request,null,bundle);
        var input = LlmChatRequest.builder().providerCode(code).model(config.getDefaultModel())
                .systemPrompt(prompt).temperature(0.0).maxTokens(512)
                .messages(List.of(LlmChatRequest.Message.builder().role("user").content(question).build())).build();
        var response = LlmResponseGuard.requireCompleteContent(
                provider.chat(input,config.getApiKey(),config.getBaseUrl()),"knowledge evaluation");
        String answer = response.getContent().stream().filter(b -> "text".equals(b.getType()) && b.getText()!=null)
                .map(LlmChatResponse.ContentBlock::getText).collect(Collectors.joining()).strip();
        if (answer.isBlank() || answer.length()>6000) throw new IllegalStateException("Invalid generation");
        String direct = AuraBotChatService.knowledgeOnlyReply(request,false,context.isBlank(),excerpt);
        return new Output(code+"/"+config.getDefaultModel(),answer,direct,
                hits.stream().map(RetrievalResult::getContent).filter(context::contains).toList());
    }
}
