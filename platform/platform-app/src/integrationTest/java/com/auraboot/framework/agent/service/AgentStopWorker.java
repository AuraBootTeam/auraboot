package com.auraboot.framework.agent.service;

import com.auraboot.framework.agent.config.AgentProperties;
import com.auraboot.framework.agent.dto.AgentToolDefinition;
import com.auraboot.framework.agent.dto.LlmChatResponse;
import com.auraboot.framework.agent.metrics.ParallelToolMetrics;
import com.auraboot.framework.agent.trace.TraceContext;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.micrometer.core.instrument.simple.SimpleMeterRegistry;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CancellationException;

/** Separate execution JVM for the PostgreSQL cancellation test. No provider or business call. */
public class AgentStopWorker {
    public static void main(String[] args) throws Exception {
        long tenant = Long.parseLong(args[0]);
        var jdbc = new JdbcTemplate(new DriverManagerDataSource(System.getenv("TEST_DATABASE_URL"),
                System.getenv("TEST_DATABASE_USERNAME"),System.getenv("TEST_DATABASE_PASSWORD")));
        var store = new AgentRunTerminalStore(jdbc,null,null);
        if (!store.heartbeat(tenant,args[1],args[2])) throw new AssertionError();
        var json = new ObjectMapper();
        var tools = new ToolLoopService(null,null,null,null,null,null,null,json,null,null,null) {
            @Override public String executeToolCall(Long owner, String run, String task, String agent,
                    String name, Map<String,Object> input, List<AgentToolDefinition> defs, TraceContext trace) {
                try {
                    Files.createFile(Path.of(name));
                    if ("first".equals(name)) System.in.read();
                    return "completed";
                } catch (IOException e) {
                    throw new IllegalStateException(e);
                }
            }
        };
        var loop = new StepLoopService(store,tools,null,json,null,null,null,new AgentProperties(),
                Runnable::run,new ParallelToolMetrics(new SimpleMeterRegistry()),null);
        var names = List.of("first","second");
        var catalog = names.stream().map(n -> AgentToolDefinition.builder().name(n)
                .toolType("dsl_command").sourceCode(n).build()).toList();
        var calls = names.stream().map(n -> LlmChatResponse.ContentBlock.builder()
                .id(n).type("tool_use").name(n).input(Map.of()).build()).toList();
        try {
            loop.processToolUseBlocksParallel(calls,catalog,tenant,args[1],args[2],"terminal-fixture",null);
            throw new AssertionError("missing cancellation");
        } catch (CancellationException expected) {
            if (store.heartbeat(tenant,args[1],args[2])) throw new AssertionError("late heartbeat");
            Files.createFile(Path.of("observed"));
        }
    }
}
