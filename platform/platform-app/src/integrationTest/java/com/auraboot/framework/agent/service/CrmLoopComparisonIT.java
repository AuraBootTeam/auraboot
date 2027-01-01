package com.auraboot.framework.agent.service;

import com.auraboot.framework.agent.config.AgentProperties;
import com.auraboot.framework.agent.dto.AgentToolDefinition;
import com.auraboot.framework.agent.dto.LlmChatResponse;
import com.auraboot.framework.agent.provider.LlmProviderFactory;
import com.auraboot.framework.agent.provider.OpenAiCompatibleLlmProvider;
import com.auraboot.framework.agent.trace.TraceContext;
import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.web.reactive.function.client.WebClient;

import java.net.*;
import java.net.http.*;
import java.nio.file.Path;
import java.util.*;
import java.util.concurrent.Executors;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.Mockito.*;

/** Compare model loops over the same authenticated OSS HTTP transport. No simulated CRM or model results. */
@EnabledIfEnvironmentVariable(named="AURA_COMPARE_RUNTIME", matches=".+")
class CrmLoopComparisonIT {
    private final ObjectMapper json = new ObjectMapper();
    private final HttpClient client = HttpClient.newHttpClient();
    private final String secret = UUID.randomUUID().toString();
    private final String model = System.getenv("AURA_LIVE_LLM_MODEL");

    @Test void compare() throws Exception {
        var server = HttpServer.create(new InetSocketAddress("127.0.0.1",0),0);
        try (var executor = Executors.newVirtualThreadPerTaskExecutor()) {
            server.setExecutor(executor);
            server.createContext("/"+secret, exchange -> {
                try (exchange) {
                    byte[] bytes;
                    try {
                        var payload = json.readTree(exchange.getRequestBody());
                        int port = payload.required("port").asInt();
                        List<AgentToolDefinition> tools = json.convertValue(payload.required("tools"),new TypeReference<>() {});
                        var factory = mock(LlmProviderFactory.class);
                        when(factory.getDefaultModel("deepseek")).thenReturn(model);
                        var config = LlmProviderFactory.ProviderConfig.builder().providerCode("deepseek")
                                .apiKey(System.getenv("DEEPSEEK_API_KEY")).baseUrl("https://api.deepseek.com/v1")
                                .defaultModel(model).maxTokens(2048).build();
                        var agent = new StepLoopService(org.mockito.Mockito.mock(AgentRunTerminalStore.class), null,mock(DynamicDataMapper.class),json,factory,
                                null,null,new AgentProperties(),Runnable::run,null,null) {
                            @Override List<ToolResult> processToolUseBlocksParallel(
                                    List<LlmChatResponse.ContentBlock> blocks, List<AgentToolDefinition> catalog,
                                    Long tenant, String run, String task, String code, TraceContext trace) {
                                var results = new ArrayList<ToolResult>();
                                for (var block : blocks) {
                                    try {
                                        var body = json.writeValueAsString(Map.of("name",block.getName(),"input",block.getInput()));
                                        var request = HttpRequest.newBuilder(URI.create("http://127.0.0.1:"+port+"/"+secret))
                                                .timeout(java.time.Duration.ofSeconds(25))
                                                .POST(HttpRequest.BodyPublishers.ofString(body)).build();
                                        var response = client.send(request,HttpResponse.BodyHandlers.ofString());
                                        if (response.statusCode()!=200) throw new IllegalStateException("Tool request denied");
                                        results.add(new ToolResult(block.getId(),block.getName(),response.body()));
                                    } catch (Exception e) { throw new IllegalStateException("Transport failed",e); }
                                }
                                return results;
                            }
                        };
                        String id = UUID.randomUUID().toString();
                        var result = agent.executeAgentLoop(Long.valueOf(payload.required("tenant").asText()),id,id,"aurabot",
                                "Use the supplied business tools. Never guess a result.",payload.required("prompt").asText(),
                                tools,Map.of(),new OpenAiCompatibleLlmProvider(WebClient.create(),json),config,null,10);
                        bytes = json.writeValueAsBytes(Map.of("text",result.lastResponse,"input",result.totalInputTokens,
                                "output",result.totalOutputTokens));
                    } catch (Exception failure) {
                        bytes = json.writeValueAsBytes(Map.of("error",failure.getClass().getSimpleName()));
                    }
                    exchange.sendResponseHeaders(200,bytes.length);
                    exchange.getResponseBody().write(bytes);
                }
            });
            server.start();
            var root = Path.of(System.getenv("AURA_COMPARE_RUNTIME")).toAbsolutePath();
            var command = new ProcessBuilder(System.getenv("AURA_DSH_NODE"),"compare.mjs").directory(root.toFile());
            command.environment().put("JAVA_LOOP_URL","http://127.0.0.1:"+server.getAddress().getPort()+"/"+secret);
            var process = command.inheritIO().start();
            try {
                if (!process.waitFor(15,java.util.concurrent.TimeUnit.MINUTES)) throw new IllegalStateException("Timed out");
                assertEquals(0,process.exitValue());
            } finally {
                process.descendants().forEach(ProcessHandle::destroyForcibly);
                process.destroyForcibly();
            }
        } finally { server.stop(0); }
    }
}
