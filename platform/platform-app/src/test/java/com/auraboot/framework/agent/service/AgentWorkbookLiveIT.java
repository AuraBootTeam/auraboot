package com.auraboot.framework.agent.service;

import com.auraboot.framework.agent.dto.AgentToolDefinition;
import com.auraboot.framework.agent.provider.*;
import com.auraboot.framework.agent.util.LiveLlmSeeder;
import com.auraboot.framework.application.TestApplication;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.common.util.UniqueIdGenerator;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.util.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.web.reactive.function.client.WebClient;
import static org.assertj.core.api.Assertions.assertThat;

/** Opt-in on a disposable inventory tenant with a synthetic product. */
@Tag("agent-eval-live")
@org.springframework.boot.resttestclient.autoconfigure.AutoConfigureTestRestTemplate
@SpringBootTest(classes = TestApplication.class, webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT,
        properties = {"agent.llm.stub-mode=false", "agent.enabled=true"})
@ActiveProfiles("integration-test")
class AgentWorkbookLiveIT {
    @Autowired JdbcTemplate db;
    @Autowired StepLoopService loop;
    @Autowired AgentRunService runs;
    @Autowired org.springframework.boot.resttestclient.TestRestTemplate rest;
    @Autowired ObjectMapper json;


    @AfterEach void clear() { MetaContext.clear(); }

    private long bindMember(long member) {
        var actor = db.queryForMap("select u.id,u.pid,u.email,m.tenant_id from ab_user u join ab_tenant_member m "
                + "on u.id=m.user_id where m.id=? and m.status='active' and u.is_enabled and not m.deleted_flag "
                + "and not u.deleted_flag and u.is_account_non_locked", member);
        long tenant = ((Number)actor.get("tenant_id")).longValue();
        long user = ((Number)actor.get("id")).longValue();
        MetaContext.setContext(tenant, user, (String)actor.get("pid"), (String)actor.get("email"));
        MetaContext.setMemberId(member);
        return tenant;
    }

    @Autowired DeclaredAgentToolResolver declared;
    @Autowired ToolLoopService executor;
    @Autowired com.auraboot.framework.meta.mapper.NamedQueryMapper queries;
    @Autowired com.auraboot.framework.meta.mapper.NamedQueryFieldMapper queryFields;
    @Autowired com.auraboot.framework.meta.service.impl.ExportTaskService exports;

    private byte[] download(String url, long tenant, long user) throws Exception {
        assertThat(url).matches("/api/meta/named-queries/export-tasks/[A-Za-z0-9_-]+/download");
        assertThat(rest.getForEntity(url, byte[].class).getStatusCode().value()).isEqualTo(401);
        String email = db.queryForObject("select email from ab_user where id=?", String.class, user);
        var login = json.readTree(rest.postForObject("/api/auth/login", Map.of("email", email,
                "password", System.getenv("AURA_ASYNC_TEST_PASSWORD")), String.class));
        assertThat(login.path("code").asText()).as("login").isEqualTo("0");
        var headers = new org.springframework.http.HttpHeaders();
        headers.setBearerAuth(login.path("data").path("jwt").asText());
        var selected = json.readTree(rest.postForObject("/api/tenant-selection/process",
                new org.springframework.http.HttpEntity<>(Map.of("action", "select", "tenantId", String.valueOf(tenant)), headers),
                String.class));
        assertThat(selected.path("code").asText()).as("tenant selection").isEqualTo("0");
        headers.setBearerAuth(selected.path("data").path("jwt").asText());
        var response = rest.exchange(url, org.springframework.http.HttpMethod.GET,
                new org.springframework.http.HttpEntity<>(headers), byte[].class);
        assertThat(response.getStatusCode().value()).isEqualTo(200);
        return Objects.requireNonNull(response.getBody());
    }

    @EnabledIfEnvironmentVariable(named = "AURA_INVENTORY_EXPORT_MEMBER", matches = "[0-9]+")
    @Test void exportInventoryWorkbook() throws Exception {
        var live = Objects.requireNonNull(LiveLlmSeeder.resolve());
        long tenant = bindMember(Long.parseLong(System.getenv("AURA_INVENTORY_EXPORT_MEMBER")));
        long user = MetaContext.getCurrentUserId();
        String run = UniqueIdGenerator.generate();
        String product = UniqueIdGenerator.generate();
        String code = "abx_balance_" + run.toLowerCase(Locale.ROOT);
        String name = "xlsx:" + code;
        String agent = "inventory-export-live";
        var report = new com.auraboot.framework.meta.entity.NamedQuery();
        report.setPid(UniqueIdGenerator.generate());
        report.setTenantId(tenant);
        report.setCode(code);
        report.setTitle("库存余额测试报告");
        report.setFromSql("mt_inv_balance WHERE tenant_id = #{params.tenantId} AND pid = '" + product + "'");
        report.setStatus("draft");
        report.setCreatedAt(java.time.Instant.now());
        report.setUpdatedAt(java.time.Instant.now());
        queries.insert(report);
        db.update("insert into ab_agent_run(pid,tenant_id,task_id,agent_id,run_status,initiator_user_id,actor_user_id,started_at) "
                + "values(?,?,?,?,'running',?,?,now())", run, tenant, run, agent, user, user);
        try {
            queryFields.insert(new com.auraboot.framework.meta.entity.NamedQueryField(tenant, code, "product", "inv_bal_product_id", "string"));
            queryFields.insert(new com.auraboot.framework.meta.entity.NamedQueryField(tenant, code, "qty", "inv_bal_qty", "number"));
            db.update("insert into mt_inv_balance(id,pid,tenant_id,inv_bal_product_id,inv_bal_qty) values(?,?,?,?,?)",
                    UUID.randomUUID().getLeastSignificantBits() & Long.MAX_VALUE, product, tenant, product, 37);
            assertThat(declared.resolveDeclaredTools(tenant, user, agent, List.of(name))).isEmpty();
            assertThat(queries.updateStatusByPid(report.getPid(), "published")).isOne();
            var tools = AgentRunService.toAgentToolDefinitions(declared.resolveDeclaredTools(tenant, user, agent, List.of(name)));
            assertThat(tools).hasSize(1);
            var context = ToolDiscoveryContext.builder().tenantId(tenant).userId(user).agentCode(agent).build();
            var catalog = runs.runCatalog(context, Map.of("allowed_operations", List.of("export")), null, List.of(name), 8);
            assertThat(catalog.search().apply("库存")).extracting(AgentToolDefinition::getName).containsExactly(name);
            assertThat(runs.runCatalog(context, Map.of(), null, List.of(), 8).search().apply(name)).isEmpty();
            assertThat(runs.runCatalog(context, Map.of("allowed_operations", List.of("query")), null, List.of(name), 8)
                    .search().apply("库存")).isEmpty();
            StepContext.setCapabilityCeiling("READ_ONLY");
            try {
                assertThat(ToolResultOutcome.isSuccess(executor.executeToolCall(tenant, run, run, agent, name,
                        Map.of(), tools, null), json)).isFalse();
            } finally {
                StepContext.clearCapabilityCeiling();
            }
            assertThat(ToolResultOutcome.isSuccess(executor.executeToolCall(tenant, run, run, agent, name,
                    Map.of("queryCode", "other"), tools, null), json)).isFalse();
            assertThat(db.queryForObject("select count(*) from ab_export_task where tenant_id=? and query_code=?",
                    Integer.class, tenant, code)).isZero();
            var config = LlmProviderFactory.ProviderConfig.builder().providerCode(live.providerCode())
                    .apiKey(live.apiKey()).baseUrl(live.baseUrl()).defaultModel(live.model()).maxTokens(2048).build();
            long start = System.nanoTime();
            var result = loop.executeAgentLoop(tenant, run, run, agent,
                    "Find the requested report by a short keyword in its title via search_tools. Generate it once. "
                    + "Return only the exact relative download URL from its receipt.",
                    "请生成一份库存余额测试报告的 Excel 文件并提供下载链接。", List.of(), Map.of("model", live.model()), null,
                    new OpenAiCompatibleLlmProvider(WebClient.builder().build(), json), config, null, 6,
                    new RunToolWindow(List.of(), catalog));
            db.update("update ab_agent_run set input_tokens=?,output_tokens=?,total_cost=?,duration_ms=?,run_model=? "
                    + "where tenant_id=? and pid=?", result.totalInputTokens, result.totalOutputTokens,
                    result.totalCost, (System.nanoTime()-start)/1000000, live.model(), tenant, run);
            assertThat(result.success).as(result.failureReason).isTrue();
            String pid = db.queryForObject("select artifact_refs->0->>'exportTaskPid' from ab_agent_action where tenant_id=? "
                    + "and run_id=? and action_status='success' and artifact_refs->0->>'type'='export'", String.class, tenant, run);
            var status = exports.getTaskStatus(pid);
            assertThat(status.getTotalRows()).isEqualTo(1L);
            assertThat(result.lastResponse).contains(status.getDownloadUrl());
            try (var stream = System.getenv("AURA_ASYNC_TEST_PASSWORD") != null
                        ? new java.io.ByteArrayInputStream(download(status.getDownloadUrl(), tenant, user))
                        : exports.openArtifact(pid).content();
                    var workbook = new org.apache.poi.xssf.usermodel.XSSFWorkbook(stream)) {
                var sheet = workbook.getSheetAt(0);
                var format = new org.apache.poi.ss.usermodel.DataFormatter();
                assertThat(sheet.getLastRowNum()).isEqualTo(1);
                assertThat(format.formatCellValue(sheet.getRow(1).getCell(0))).isEqualTo(product);
                assertThat(format.formatCellValue(sheet.getRow(1).getCell(1))).isEqualTo("37");
            }
            var replay = json.readTree(executor.executeToolCall(tenant, run, run, agent, name, Map.of(), tools, null));
            assertThat(replay.path("exportTaskPid").asText()).isEqualTo(pid);
            assertThat(db.queryForObject("select count(*) from ab_export_task where tenant_id=? and query_code=?",
                    Integer.class, tenant, code)).isOne();
            assertThat(db.queryForObject("select count(*) from ab_agent_action where tenant_id=? and run_id=?",
                    Integer.class, tenant, run)).isOne();
            assertThat(queries.updateStatusByPid(report.getPid(), "draft")).isOne();
            assertThat(ToolResultOutcome.isSuccess(executor.executeToolCall(tenant, run, run, agent, name,
                    Map.of(), tools, null), json)).isFalse();
            MetaContext.setContext(tenant, user + 1, "other", "other");
            assertThat(exports.openArtifact(pid)).isNull();
            MetaContext.setContext(tenant + 1, user, "other", "other");
            assertThat(exports.openArtifact(pid)).isNull();
            bindMember(Long.parseLong(System.getenv("AURA_INVENTORY_EXPORT_MEMBER")));
            db.update("update ab_agent_run set run_status='success', completed_at=now() where tenant_id=? and pid=?", tenant, run);
        } finally {
            bindMember(Long.parseLong(System.getenv("AURA_INVENTORY_EXPORT_MEMBER")));
            db.update("update ab_agent_run set run_status='failed',completed_at=now() where tenant_id=? and pid=? and run_status='running'", tenant, run);
            db.update("delete from mt_inv_balance where tenant_id=? and pid=?", tenant, product);
            db.update("delete from ab_named_query_field where tenant_id=? and query_code=?", tenant, code);
            db.update("delete from ab_named_query where tenant_id=? and code=?", tenant, code);
        }
    }

}
