package com.auraboot.framework.agent.provider;

import com.auraboot.framework.agent.dto.LlmChatRequest;
import com.auraboot.framework.agent.dto.LlmChatResponse;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.context.annotation.Profile;
import org.springframework.stereotype.Component;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.List;
import java.util.Map;

/** Opt-in local inference fixture. Never reads tenant URLs, sends credentials or synthesizes answers. */
@Component
@Profile("report-mlx-acceptance & test")
public final class MlxReportProvider implements LlmProvider {
    private final HttpClient client = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(3)).build();
    private final ObjectMapper json = new ObjectMapper();

    @Override public String getProviderCode() { return "report-mlx"; }
    @Override public String getDisplayName() { return "MLX report acceptance"; }
    @Override public String getDefaultBaseUrl() { return ""; }
    @Override public String getDefaultModel() { return "Qwen3-4B-Instruct-2507-4bit"; }
    @Override public boolean supportsTools() { return false; }
    @Override public double estimateCost(String model, int input, int output) { return 0; }

    @Override
    public LlmChatResponse chat(LlmChatRequest request, String ignoredKey, String ignoredUrl) throws Exception {
        var messages = request.getMessages().stream().map(message -> {
            if (!(message.getContent() instanceof String text)) throw new IllegalArgumentException("Text only");
            return Map.of("role", message.getRole(), "content", text);
        }).toList();
        var payload = Map.of("model", getDefaultModel(), "temperature", 0, "messages", messages,
                "max_tokens", Math.min(800, request.getMaxTokens()));
        var http = HttpRequest.newBuilder(URI.create("http://127.0.0.1:17956/v1/chat/completions"))
                .timeout(Duration.ofSeconds(25)).header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(json.writeValueAsString(payload))).build();
        var result = client.send(http, HttpResponse.BodyHandlers.ofString());
        var body = json.readTree(result.body());
        int tokens = body.at("/usage/completion_tokens").asInt();
        if (result.statusCode() != 200 || tokens <= 0 || !"stop".equals(body.at("/choices/0/finish_reason").asText()))
            throw new IllegalStateException("Incomplete model response");
        return LlmChatResponse.builder().stopReason("end_turn")
                .inputTokens(body.at("/usage/prompt_tokens").asInt()).outputTokens(tokens)
                .content(List.of(LlmChatResponse.ContentBlock.builder().type("text")
                        .text(body.at("/choices/0/message/content").asText()).build())).build();
    }
}
