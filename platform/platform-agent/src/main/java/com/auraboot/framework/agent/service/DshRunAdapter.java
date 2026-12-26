package com.auraboot.framework.agent.service;

import com.auraboot.framework.agent.dto.AgentToolDefinition;
import com.auraboot.framework.agent.identity.ExecutionPrincipalContext;
import com.auraboot.framework.agent.trace.TraceContext;
import com.auraboot.framework.agent.runtime.policy.*;
import com.auraboot.framework.application.tenant.MetaContext;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.networknt.schema.JsonSchemaFactory;
import com.networknt.schema.SpecVersion;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.Duration;
import java.util.*;
import java.util.concurrent.*;
import java.util.function.Consumer;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.access.AccessDeniedException;

/**
 * Opt-in host adapter for an admitted durable run. No public request dispatch.
 * The worker can suggest a tool and arguments only. Execute on the caller's
 * thread so the same principal, BIF, approval gate and result sink stay bound.
 */
final class DshRunAdapter {
    record Launch(Path node, Path worker, Path storage, String endpoint, String model, String apiKey) {
        @Override public String toString() { return "DSH worker"; }
    }
    record Run(String runId, String taskId, String agent, List<AgentToolDefinition> catalog, TraceContext trace,
               ExecutionEnvelope envelope, Set<String> permissions, Set<String> requiredTools) {
        Run {
            Objects.requireNonNull(envelope);
            catalog = List.copyOf(catalog);
            permissions = Set.copyOf(permissions);
            requiredTools = Set.copyOf(requiredTools);
            if (!catalog.stream().map(AgentToolDefinition::getName).toList().containsAll(requiredTools)) {
                throw new AccessDeniedException("Required tool outside the admitted catalog");
            }
        }
    }
    record Event(String sessionId, String method, String event, String status, int inputTokens, int outputTokens) {}
    record Output(String sessionId, String text, int inputTokens, int outputTokens) {
        /** Only the host that verified the business result can publish the terminal record. */
        AgentRunService.AgentLoopResult verifiedResult(double cost) {
            var result = new AgentRunService.AgentLoopResult();
            result.success = true;
            result.lastResponse = text;
            result.totalInputTokens = inputTokens;
            result.totalOutputTokens = outputTokens;
            result.totalCost = cost;
            return result;
        }
    }

    private final GovernedAgentTools tools;
    private final ObjectMapper json;
    private final JdbcTemplate jdbc;
    private final Launch launch;
    private static final JsonSchemaFactory SCHEMAS = JsonSchemaFactory.getInstance(SpecVersion.VersionFlag.V202012,
            builder -> builder.schemaLoaders(loaders -> loaders.values(values -> {
                values.clear();
                values.add(uri -> { throw new IllegalArgumentException("Remote tool schemas disabled"); });
            })));

    void validateInput(AgentToolDefinition definition, Map<String, Object> input) {
        if (definition.getInputSchema() == null || !SCHEMAS.getSchema(json.<com.fasterxml.jackson.databind.JsonNode>valueToTree(
                definition.getInputSchema())).validate(json.valueToTree(input)).isEmpty()) {
            throw new AccessDeniedException("Tool arguments do not match the admitted schema");
        }
    }

    private final ToolPolicyEngine policy = new ToolPolicyEngine();
    private final ToolMetadataRegistry metadata = new ToolMetadataRegistry();

    DshRunAdapter(GovernedAgentTools tools, ObjectMapper json, JdbcTemplate jdbc, Launch launch) {
        this.tools = tools;
        this.json = json;
        this.jdbc = jdbc;
        this.launch = launch;
    }

    private long checkRun(Run run) {
        var actor = ExecutionPrincipalContext.requireCurrent();
        if (!Objects.equals(actor.tenantId(), MetaContext.getCurrentTenantId())
                || !Objects.equals(actor.actorUserId(), MetaContext.getCurrentUserId())
                || !Objects.equals(actor.actorMemberId(), MetaContext.getCurrentMemberId())
                || !Objects.equals(actor.agentCode(), run.agent())
                || !Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS(SELECT 1 FROM ab_agent_run
                  WHERE tenant_id=? AND pid=? AND task_id=? AND agent_id=?
                    AND actor_user_id=? AND actor_member_id=? AND run_status='running'
                    AND (timeout_at IS NULL OR timeout_at > NOW()))
                """, Boolean.class, actor.tenantId(), run.runId(), run.taskId(), run.agent(),
                actor.actorUserId(), actor.actorMemberId()))) {
            throw new AccessDeniedException("Inactive or mismatched run");
        }
        return actor.tenantId();
    }

    /** Rehydrate the authoritative approved payload, never the worker's conversation history. */
    String resumeApproved(Run run, String approvalPid) throws IOException {
        long tenant = checkRun(run);
        var rows = jdbc.queryForList("""
                SELECT approval_description, request_data::text AS payload FROM ab_agent_approval
                 WHERE tenant_id=? AND task_id=? AND run_id=? AND pid=? AND approval_type='tool_call'
                   AND approval_status='approved' AND consumed_at IS NULL AND expires_at > NOW()
                """, tenant, run.taskId(), run.runId(), approvalPid);
        if (rows.size() != 1) throw new AccessDeniedException("Approval unavailable");
        var saved = rows.getFirst();
        var definition = run.catalog().stream()
                .filter(t -> ("Tool: " + t.getName()).equals(saved.get("approval_description")))
                .findFirst().orElseThrow(() -> new AccessDeniedException("Tool no longer available"));
        Map<String, Object> input = json.readValue((String) saved.get("payload"), new TypeReference<>() {});
        validateInput(definition, input);
        var actor = new ToolPolicyActor(tenant, ExecutionPrincipalContext.requireCurrent().actorUserId(), run.permissions());
        var decision = policy.evaluate(new ToolPolicyCall(definition.getName(), input), run.envelope(),
                metadata.from(definition, ToolMetadataTrustLevel.PROVIDER_DECLARED), actor);
        if (!definition.isRequiresApproval() || decision.type() != ToolPolicyDecision.Type.REQUIRE_HUMAN_APPROVAL) {
            throw new AccessDeniedException("Approval scope changed");
        }
        return tools.resume(tenant, run.runId(), run.taskId(), run.agent(), definition.getName(), input,
                run.catalog(), run.trace(), approvalPid, null);
    }

    Output execute(Run run, String prompt, String sessionId, Duration timeout,
                   Consumer<Event> events) throws IOException, InterruptedException {
        long tenant = checkRun(run);
        if (!run.runId().matches("[a-zA-Z0-9_-]{1,64}") || timeout.isNegative() || timeout.isZero()
                || timeout.compareTo(Duration.ofHours(1)) > 0) {
            throw new IllegalArgumentException("Invalid run or deadline");
        }
        if (run.catalog().stream().map(AgentToolDefinition::getName).distinct().count() != run.catalog().size()) {
            throw new AccessDeniedException("Ambiguous tool catalog");
        }
        var home = launch.storage().toAbsolutePath().resolve(Long.toString(tenant)).resolve(run.runId());
        var actor = new ToolPolicyActor(tenant, ExecutionPrincipalContext.requireCurrent().actorUserId(), run.permissions());
        var visible = policy.filterToolCatalog(run.catalog().stream()
                .map(t -> metadata.from(t, ToolMetadataTrustLevel.PROVIDER_DECLARED)).toList(), run.envelope(), actor);
        if (visible.size() != run.catalog().size()) throw new AccessDeniedException("Unscoped tool catalog");
        var manifest = run.catalog().stream().map(t -> Map.of(
                "name", t.getName(), "description", Objects.toString(t.getDescription(), ""),
                "inputSchema", Objects.requireNonNull(t.getInputSchema()))).toList();
        var request = new LinkedHashMap<String, Object>();
        request.put("home", home.toString());
        request.put("endpoint", launch.endpoint());
        request.put("model", launch.model());
        request.put("apiKey", launch.apiKey());
        request.put("tools", manifest);
        request.put("prompt", prompt);
        request.put("sessionId", sessionId);
        var builder = new ProcessBuilder(launch.node().toString(), launch.worker().toString());
        builder.environment().clear();
        builder.environment().put("PATH", launch.node().getParent() + ":/usr/bin:/bin");
        builder.redirectError(ProcessBuilder.Redirect.DISCARD);
        var process = builder.start();
        try (var timer = Executors.newSingleThreadScheduledExecutor()) {
            var deadline = timer.schedule(() -> stop(process), timeout.toMillis(), TimeUnit.MILLISECONDS);
            try (var writer = process.outputWriter(StandardCharsets.UTF_8);
                 var reader = process.inputReader(StandardCharsets.UTF_8)) {
                send(writer, request);
                int calls = 0;
                boolean toolFailed = false;
                var outstanding = new HashSet<>(run.requiredTools());
                String bound = sessionId;
                for (String line; (line = reader.readLine()) != null;) {
                    var frame = json.readTree(line);
                    String id = frame.path("sessionId").asText("");
                    if (!id.isBlank()) {
                        if (bound != null && !id.equals(bound)) throw new IOException("Unexpected session");
                        bound = id;
                    }
                    switch (frame.path("type").asText()) {
                        case "event" -> events.accept(new Event(bound, frame.path("method").asText(),
                                frame.path("event").asText(), frame.path("status").asText(),
                                frame.path("inputTokens").asInt(), frame.path("outputTokens").asInt()));
                        case "call" -> {
                            if (frame.path("id").asInt() != ++calls || calls > StepLoopService.MAX_TOOL_LOOPS
                                    || !frame.path("input").isObject()) throw new IOException("Invalid tool request");
                            String name = frame.path("name").asText();
                            Map<String, Object> input = json.convertValue(frame.get("input"), new TypeReference<>() {});
                            AgentToolDefinition definition = run.catalog().stream().filter(t -> t.getName().equals(name))
                                    .findFirst().orElseThrow(() -> new AccessDeniedException("Tool outside run catalog"));
                            validateInput(definition, input);
                            var decision = policy.evaluate(new ToolPolicyCall(name, input), run.envelope(),
                                    metadata.from(definition, ToolMetadataTrustLevel.PROVIDER_DECLARED), actor);
                            // A durable host may delegate exact approval to the existing gate.
                            // Unsupported confirmation/escalation must never become an allow.
                            if (decision.type() != ToolPolicyDecision.Type.ALLOW
                                    && !(decision.type() == ToolPolicyDecision.Type.REQUIRE_HUMAN_APPROVAL
                                    && definition.isRequiresApproval())) {
                                throw new AccessDeniedException(decision.reasonCode());
                            }
                            String text = tools.execute(checkRun(run), run.runId(), run.taskId(), run.agent(),
                                    name, decision.sanitizedArgs(), run.catalog(), run.trace());
                            boolean success = ToolResultOutcome.isSuccess(text, json);
                            toolFailed |= !success;
                            if (success) outstanding.remove(name);
                            send(writer, Map.of("id", calls, "text", Objects.toString(text, ""), "success", success));
                        }
                        case "done" -> {
                            checkRun(run);
                            if (!outstanding.isEmpty()) throw new IOException("Missing required business tool evidence");
                            if (toolFailed || id.isBlank() || !"completed".equals(frame.path("reason").asText())
                                    || frame.path("text").asText("").isBlank() || process.waitFor() != 0) {
                                throw new IOException("DSH did not complete");
                            }
                            return new Output(id, frame.get("text").asText(),
                                    frame.path("inputTokens").asInt(), frame.path("outputTokens").asInt());
                        }
                        default -> throw new IOException("Invalid DSH event");
                    }
                }
                throw new EOFException("Worker exited before completion");
            } finally {
                deadline.cancel(false);
                stop(process);
            }
        }
    }

    private void send(BufferedWriter writer, Object message) throws IOException {
        writer.write(json.writeValueAsString(message));
        writer.newLine();
        writer.flush();
    }

    private static void stop(Process process) {
        process.descendants().forEach(ProcessHandle::destroyForcibly);
        process.destroyForcibly();
    }
}
