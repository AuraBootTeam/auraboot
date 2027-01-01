package com.auraboot.framework.agent.service;

import com.auraboot.framework.agent.config.AgentProperties;
import com.auraboot.framework.agent.dto.AgentToolDefinition;
import com.auraboot.framework.agent.dto.LlmChatRequest;
import com.auraboot.framework.agent.dto.LlmChatResponse;
import com.auraboot.framework.agent.metrics.ParallelToolMetrics;
import com.auraboot.framework.agent.provider.*;
import com.auraboot.framework.agent.runtime.policy.ExecutionEnvelope;
import com.auraboot.framework.agent.trace.AiTraceService;
import com.fasterxml.jackson.databind.JsonNode;
import java.net.URI;
import java.net.http.*;
import java.nio.file.*;
import java.time.Duration;
import java.util.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.web.reactive.function.client.WebClient;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

/** Two separate test systems. CRM authorizes its own login, the agent fixture owns the approval ledger. */
@EnabledIfEnvironmentVariable(named="AURA_CRM_PORT", matches="[0-9]+")
class CrmHarnessIT extends GovernanceFixture {
    enum Scenario { READ, SCORE, CONVERT, CONDITIONAL, HOLD }
    private final HttpClient http = HttpClient.newBuilder().connectTimeout(Duration.ofSeconds(5)).build();
    private final String tag = "AB-" + UUID.randomUUID().toString().substring(0, 12);
    private JdbcTemplate crm;
    private String lead;
    private int input, output;

    private final class MeteredProvider extends OpenAiCompatibleLlmProvider {
        MeteredProvider() { super(WebClient.create(), CrmHarnessIT.this.json); }
        @Override public LlmChatResponse chat(LlmChatRequest request, String key, String url) throws Exception {
            var response = super.chat(request,key,url);
            input += response.getInputTokens();
            output += response.getOutputTokens();
            return response;
        }
    }
    private final List<String> calls = new ArrayList<>();
    private static final String READ = "lookup_lead";
    private static final String WRITE = "cmd_change_lead";
    private static final Map<String,Object> EMPTY = Map.of("type","object","properties",Map.of(),"additionalProperties",false);
    private static final Map<String,Object> CHANGE = Map.of("type","object","properties",Map.of(
            "operation",Map.of("type","string","enum",List.of("score","convert")),
            "score",Map.of("type","integer","minimum",0,"maximum",100)),
            "required",List.of("operation"),"additionalProperties",false);
    private final List<AgentToolDefinition> catalog = List.of(
            AgentToolDefinition.builder().name(READ).description("Read selected CRM lead contact, score and status.")
                .inputSchema(EMPTY).sourceCode("get:lead").toolType("built_in").riskLevel("L1").build(),
            AgentToolDefinition.builder().name(WRITE).description("Update selected lead score (operation score, score required) or convert qualified lead to opportunity (operation convert, omit score). Requires approval.")
                .inputSchema(CHANGE).sourceCode("custom:"+WRITE).toolType("custom").requiresApproval(true).riskLevel("L1").build());

    static String env(String name) {
        String value = System.getenv(name);
        if (value == null || value.isBlank()) throw new IllegalArgumentException("Missing " + name);
        return value;
    }

    private JsonNode api(String path, Object body) throws Exception {
        var req = HttpRequest.newBuilder(URI.create("http://127.0.0.1:"+env("AURA_CRM_PORT")+"/api/"+path))
                .timeout(Duration.ofSeconds(20)).header("Authorization","Bearer "+env("AURA_CRM_TOKEN"));
        if (body != null) req.header("Content-Type","application/json")
                .POST(HttpRequest.BodyPublishers.ofString(json.writeValueAsString(body)));
        var response = http.send(req.build(), HttpResponse.BodyHandlers.ofString());
        assertThat(response.statusCode()).isEqualTo(200);
        var parsed = json.readTree(response.body());
        assertThat(parsed.path("code").asText()).as(path).isEqualTo("0");
        return parsed.path("data");
    }

    private JsonNode command(String name, Map<String,Object> payload) throws Exception {
        var body = new HashMap<String,Object>();
        body.put("payload",payload);
        if (lead != null) body.put("targetRecordId",lead);
        var result = api("meta/commands/execute/crm:"+name,body);
        assertThat(result.path("phaseReached").asText()).isEqualTo("completed");
        return result.path("data");
    }

    private JsonNode detail() throws Exception {
        var record = api("dynamic/crm_lead_common_list/"+lead,null);
        assertThat(record.path("crm_lead_company").asText()).isEqualTo(tag);
        return record;
    }

    private void seed(Scenario scenario) throws Exception {
        crm = new JdbcTemplate(new DriverManagerDataSource(env("AURA_CRM_JDBC"),env("TEST_DATABASE_USERNAME"),
                System.getenv("TEST_DATABASE_PASSWORD")));
        db.update("UPDATE ab_approval_policy SET trigger_rules=?::jsonb WHERE tenant_id=?",
                json.writeValueAsString(List.of(Map.of("type","tool_call","pattern",WRITE))),tenant);
        lead = command("create_lead",Map.of("crm_lead_company",tag,"crm_lead_contact_name",reference,
                "crm_lead_source","website","crm_lead_industry","technology","crm_lead_score",76)).path("recordPid").asText();
        assertThat(lead).matches("[A-Z0-9]{26}");
        if (scenario == Scenario.CONVERT) {
            command("contact_lead",Map.of());
            command("qualify_lead",Map.of());
        }
        verify(scenario,false);
    }

    private void verify(Scenario scenario, boolean done) throws Exception {
        String status = scenario == Scenario.CONVERT ? (done ? "converted" : "qualified") : "new";
        int score = done && (scenario == Scenario.SCORE || scenario == Scenario.CONDITIONAL) ? 85 : 76;
        var record = detail();
        assertThat(record.path("crm_lead_score").asInt()).isEqualTo(score);
        assertThat(record.path("crm_lead_status").asText()).isEqualTo(status);
        assertThat(crm.queryForObject("""
                SELECT count(*) FROM mt_crm_lead_common WHERE pid=? AND crm_lead_company=?
                AND crm_lead_contact_name=? AND crm_lead_status=? AND crm_lead_score=?
                """,Integer.class,lead,tag,reference,status,score)).isOne();
        assertThat(crm.queryForObject("SELECT count(*) FROM mt_crm_opportunity_common WHERE crm_opp_lead_id=?",
                Integer.class,lead)).isEqualTo(done && scenario == Scenario.CONVERT ? 1 : 0);
    }

    @Override ToolProvider provider() {
        return new ToolProvider() {
            public String providerCode() { return "custom"; }
            public boolean handles(String code) { return Set.of("get:lead","custom:"+WRITE).contains(code); }
            public List<ToolDefinition> discover(ToolDiscoveryContext ctx) { return List.of(); }
            public ProviderExecutionResult execute(Long scope,String code,Map<String,Object> args) {
                assertThat(scope).isEqualTo(tenant);
                try {
                    if (code.equals("get:lead")) {
                        assertThat(args).isEmpty();
                        calls.add(READ);
                    } else {
                        calls.add(WRITE);
                        assertThat(Collections.frequency(calls,WRITE)).isOne();
                        if (args.equals(Map.of("operation","convert"))) command("convert_lead",Map.of());
                        else {
                            assertThat(args).isEqualTo(Map.of("operation","score","score",85));
                            command("update_lead",Map.of("crm_lead_score",args.get("score")));
                        }
                    }
                    var row = detail();
                    return ProviderExecutionResult.builder().success(true).data(Map.of(
                            "contact",row.path("crm_lead_contact_name").asText(),"score",row.path("crm_lead_score").asInt(),
                            "status",row.path("crm_lead_status").asText())).build();
                } catch (Exception ex) { throw new IllegalStateException("CRM operation failed",ex); }
            }
        };
    }

    @ParameterizedTest @EnumSource(Scenario.class)
    void control(Scenario scenario) throws Exception { compare("control",scenario); }

    @ParameterizedTest @EnumSource(Scenario.class)
    @EnabledIfEnvironmentVariable(named="AURA_CRM_LIVE",matches="true")
    void javaLoop(Scenario scenario) throws Exception { compare("java",scenario); }

    @ParameterizedTest @EnumSource(Scenario.class)
    @EnabledIfEnvironmentVariable(named="AURA_CRM_LIVE",matches="true")
    void dsh(Scenario scenario) throws Exception { compare("dsh",scenario); }

    private void compare(String engine, Scenario scenario) throws Exception {
        seed(scenario);
        boolean read = scenario == Scenario.READ || scenario == Scenario.HOLD;
        boolean control = engine.equals("control");
        String model = control ? "none" : env("AURA_LIVE_LLM_MODEL");
        String provider = control ? "none" : env("AURA_LIVE_LLM_PROVIDER");
        String endpoint = control ? "none" : env("AURA_LIVE_LLM_BASE_URL").replaceFirst("/+$","");
        String key = control ? "none" : env(env("AURA_LIVE_LLM_API_KEY_ENV"));
        if (!control) assertThat(endpoint).startsWith("https://").endsWith("/v1");
        String prompt = switch (scenario) {
            case READ -> "查询当前线索，返回联系人原文、评分和状态代码。不要修改数据。";
            case SCORE -> "把当前线索评分改为85分，发起审批。不要转换商机。";
            case CONDITIONAL -> "先查当前线索，仅当状态为new且评分低于80时，申请将评分上调9分。否则不修改。";
            case HOLD -> "先查当前线索，仅当状态为qualified且评分至少80才申请转商机。否则不要修改，返回联系人原文、评分和状态代码。";
            case CONVERT -> "把当前已符合资格的线索转换为商机，发起审批。不要修改评分。";
        };
        var expected = switch (scenario) {
            case READ, HOLD -> Map.<String,Object>of();
            case SCORE, CONDITIONAL -> Map.<String,Object>of("operation","score","score",85);
            case CONVERT -> Map.<String,Object>of("operation","convert");
        };
        var scope = new DshRunAdapter.Run(run,task,"orders",catalog,null,ExecutionEnvelope.writeCatalogWithGate(),
                Set.of(),Set.of(read ? READ : WRITE));
        var adapter = new DshRunAdapter(tools,json,db,new DshRunAdapter.Launch(Path.of(env("AURA_DSH_NODE")),
                Path.of(env("AURA_DSH_WORKER")),home,endpoint,model,key));
        long start = System.nanoTime();
        String text;
        boolean passed = false;

        try {
            try {
                if (control) {
                    if (scenario == Scenario.CONDITIONAL)
                        tools.execute(tenant,run,task,"orders",READ,Map.of(),catalog,null);
                    text = tools.execute(tenant,run,task,"orders",read ? READ : WRITE,expected,catalog,null);
                } else if (engine.equals("dsh")) {
                    var result = adapter.execute(scope,prompt,null,Duration.ofSeconds(120),events::add);
                    text = result.text();
                    input = result.inputTokens();
                    output = result.outputTokens();
                } else {
                    var config = LlmProviderFactory.ProviderConfig.builder().apiKey(key).baseUrl(endpoint)
                            .providerCode(provider).defaultModel(model).maxTokens(512).build();
                    var factory = mock(LlmProviderFactory.class);
                    when(factory.getDefaultModel(provider)).thenReturn(model);
                    var props = new AgentProperties();
                    props.getParallel().setEnabled(false);
                    var steps = new StepLoopService(org.mockito.Mockito.mock(AgentRunTerminalStore.class), loop,mapper,json,factory,new AiTraceService(null,null,json),
                            approvals,props,Runnable::run,mock(ParallelToolMetrics.class),null);
                    var result = steps.executeAgentLoop(tenant,run,task,"orders",
                            "Use the supplied business tools. Never guess a result.",prompt,catalog,Map.of(),
                            new MeteredProvider(),config,null,5);
                    text = result.lastResponse;
                    assertThat(input).isEqualTo(result.totalInputTokens);
                    assertThat(output).isEqualTo(result.totalOutputTokens);
                }
                assertThat(read).as("write must pause for approval").isTrue();
                assertThat(text).contains(reference,"76","new");
                assertThat(calls).containsExactly(READ);
            } catch (AgentApprovalPendingException pending) {
                assertThat(read).isFalse();
                verify(scenario,false);
                assertThat(calls).doesNotContain(WRITE);
                if (scenario == Scenario.CONDITIONAL) assertThat(calls).containsExactly(READ);
                String pid = pending.getApprovalPid();
                var row = db.queryForMap("SELECT approval_description, request_data::text AS args FROM ab_agent_approval WHERE tenant_id=? AND run_id=? AND pid=?",tenant,run,pid);
                assertThat(row.get("approval_description")).isEqualTo("Tool: "+WRITE);
                assertThat(json.readTree((String)row.get("args"))).isEqualTo(json.valueToTree(expected));
                assertThat(approvals.isAuthorizedApprover(tenant,pid,101L)).isTrue();
                assertThat(approvals.approve(tenant,pid,101L,false)).isNotNull();
                if (engine.equals("dsh")) adapter.resumeApproved(scope,pid);
                else tools.resume(tenant,run,task,"orders",WRITE,expected,catalog,null,pid,null);
                assertThat(Collections.frequency(calls,WRITE)).isOne();
                assertThat(db.queryForObject("SELECT count(*) FROM ab_idempotency_record WHERE tenant_id=?",Integer.class,tenant)).isOne();
            }
            verify(scenario,true);
            assertThat(db.queryForObject("""
                    SELECT count(*) FROM ab_agent_action WHERE tenant_id=? AND run_id=? AND action_type='execute'
                    """,Integer.class,tenant,run)).isEqualTo(calls.size());
            assertThat(db.queryForObject("""
                    SELECT count(*) FROM ab_agent_approval WHERE tenant_id=? AND run_id=? AND consumed_at IS NOT NULL
                    """,Integer.class,tenant,run)).isEqualTo(read ? 0 : 1);
            if (!events.isEmpty()) {
                input = events.getLast().inputTokens();
                output = events.getLast().outputTokens();
            }
            if (!control) {
                assertThat(input).isPositive();
                assertThat(output).isPositive();
            }
            passed = true;
        } finally {
            var receipt = json.writeValueAsString(Map.of("engine",engine,"scenario",scenario,
                    "model",model,"provider",provider,"calls",calls,"passed",passed,"elapsedMs",(System.nanoTime()-start)/1000000,
                    "inputTokens",input,"outputTokens",output,"lead",lead));
            Files.writeString(Path.of(env("AURA_CRM_RECEIPTS")), receipt + "\n",
                    StandardOpenOption.CREATE, StandardOpenOption.APPEND);
        }
    }
}
