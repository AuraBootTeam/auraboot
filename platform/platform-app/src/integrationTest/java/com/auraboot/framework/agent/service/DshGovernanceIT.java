package com.auraboot.framework.agent.service;

import com.auraboot.framework.agent.authorization.DefaultRuntimeAuthorizationService;
import com.auraboot.framework.agent.dto.AgentToolDefinition;
import com.auraboot.framework.agent.runtime.policy.ExecutionEnvelope;
import com.auraboot.framework.agent.identity.*;
import com.auraboot.framework.agent.provider.*;
import com.auraboot.framework.agent.runtime.JdbcDurableToolExecutionLedger;
import com.auraboot.framework.agent.trace.AiTraceService;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.behavior.mapper.BehaviorOutcomeOutboxMapper;
import com.auraboot.framework.behavior.outcome.BehaviorOutcomePublisher;
import com.auraboot.framework.common.util.UniqueIdGenerator;
import com.auraboot.framework.event.AuraEventBus;
import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.MybatisSqlSessionFactoryBuilder;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.apache.ibatis.datasource.unpooled.UnpooledDataSource;
import org.apache.ibatis.mapping.Environment;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.junit.jupiter.api.io.TempDir;
import org.mybatis.spring.SqlSessionTemplate;
import org.mybatis.spring.transaction.SpringManagedTransactionFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.support.TransactionTemplate;

import java.nio.file.Path;
import java.time.Duration;
import java.util.*;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.mock;

/** Owned PostgreSQL and a local Ollama endpoint. No model or tool response fixtures. */
@EnabledIfEnvironmentVariable(named = "AURA_DSH_WORKER", matches = ".+")
class DshGovernanceIT {
    private final long tenant = UUID.randomUUID().getMostSignificantBits() & Long.MAX_VALUE;
    private final String task = UniqueIdGenerator.generate();
    private final String run = UniqueIdGenerator.generate();
    private final String reference = "ORDER" + new Random().nextInt(100000, 999999);
    private final ObjectMapper json = new ObjectMapper().findAndRegisterModules();
    private final List<DshRunAdapter.Event> events = new ArrayList<>();
    @TempDir Path home;
    private JdbcTemplate db;
    private TransactionTemplate tx;
    private RunLifecycleService lifecycle;
    private AgentRunTerminalStore store;
    private GovernedAgentTools tools;
    private AgentApprovalGateService approvals;
    private int executions;

    @BeforeEach void setup() {
        var ds = new UnpooledDataSource("org.postgresql.Driver", Objects.requireNonNull(System.getenv("TEST_DATABASE_URL")),
                Objects.requireNonNull(System.getenv("TEST_DATABASE_USERNAME")), System.getenv("TEST_DATABASE_PASSWORD"));
        var config = new MybatisConfiguration();
        config.setEnvironment(new Environment("dsh", new SpringManagedTransactionFactory(), ds));
        config.addMapper(DynamicDataMapper.class);
        config.addMapper(BehaviorOutcomeOutboxMapper.class);
        var session = new SqlSessionTemplate(new MybatisSqlSessionFactoryBuilder().build(config));
        var data = session.getMapper(DynamicDataMapper.class);
        db = new JdbcTemplate(ds);
        tx = new TransactionTemplate(new DataSourceTransactionManager(ds));
        store = new AgentRunTerminalStore(db, data, new BehaviorOutcomePublisher(session.getMapper(BehaviorOutcomeOutboxMapper.class), json));
        lifecycle = new RunLifecycleService(data, json, null, null, null, db, event -> {}, store);
        db.update("INSERT INTO ab_agent_task (tenant_id,pid,title,task_status) VALUES (?,?,?,'in_progress')", tenant, task, reference);
        db.update("""
                INSERT INTO ab_agent_run (tenant_id,pid,task_id,agent_id,actor_user_id,actor_member_id,run_status)
                VALUES (?,?,?,'orders',91,92,'running')
                """, tenant, run, task);
        db.update("INSERT INTO ab_agent_tool_acl (tenant_id,pid,tool_ref_pattern,effect) VALUES (?,?,'*','allow')",
                tenant, UniqueIdGenerator.generate());
        db.update("""
                INSERT INTO ab_approval_policy (tenant_id,pid,policy_name,trigger_rules,approver_rules,policy_status)
                VALUES (?,?,'Approve updates','[{"type":"tool_call","pattern":"cmd_update_task"}]','[{"type":"user","userId":101}]','active')
                """, tenant, UniqueIdGenerator.generate());
        var actor = new ExecutionPrincipal(tenant, 91L, 92L, "actor", "agent", 93L, "employee",
                Initiator.human(11L, 12L, "web"), DelegationGrant.employeeAutonomous(), "orders", "release",
                "deployment", "release-hash", "web", ExecutionPrincipal.Type.DIGITAL_EMPLOYEE, Set.of(7L));
        ExecutionPrincipalContext.restore(actor);
        MetaContext.setContext(tenant, 91L, "actor", "agent", Set.of(7L));
        MetaContext.setMemberId(92L);
        approvals = new AgentApprovalGateService(data, json, mock(AuraEventBus.class), null);
        var loop = new ToolLoopService(new ActionRecorder(data, json, new FidelityGrader(json)), approvals,
                new ToolAclChecker(db), new AiTraceService(null, null, json), data, null, null, json,
                new ToolProviderRegistry(List.of(new TaskProvider())), new ResultContractEmitter(json),
                new DefaultRuntimeAuthorizationService(db, json));
        ReflectionTestUtils.setField(loop, "durableToolExecutionLedger", new JdbcDurableToolExecutionLedger(db, json));
        tools = new GovernedAgentTools(loop, approvals, json);
        tx.executeWithoutResult(s -> store.started(tenant, run, task));
    }

    @AfterEach void clear() {
        ExecutionPrincipalContext.clear();
        MetaContext.clear();
        StepContext.clear();
    }

    /** Test plugin exercises the real task row via the production provider registry. */
    private class TaskProvider implements ToolProvider {
        public String providerCode() { return "custom"; }
        public boolean handles(String code) { return Set.of("get:task", "custom:cmd_update_task").contains(code); }
        public List<ToolDefinition> discover(ToolDiscoveryContext ctx) { return List.of(); }
        public ProviderExecutionResult execute(Long scope, String code, Map<String,Object> args) {
            assertThat(scope).isEqualTo(tenant);
            assertThat(args).isEmpty();
            executions++;
            if (code.equals("custom:cmd_update_task")) {
                assertThat(db.update("UPDATE ab_agent_task SET description='reviewed' WHERE tenant_id=? AND pid=?", scope, task)).isOne();
            }
            String title = db.queryForObject("SELECT title FROM ab_agent_task WHERE tenant_id=? AND pid=?", String.class, scope, task);
            return ProviderExecutionResult.builder().success(true).data(Map.of("reference", title)).build();
        }
    }

    private List<AgentToolDefinition> catalog(boolean write) {
        String name = write ? "cmd_update_task" : "lookup_task";
        return List.of(AgentToolDefinition.builder().name(name).description(write
                ? "Mark current task reviewed. No arguments." : "Read the current task reference. No arguments.")
                .inputSchema(Map.of("type","object","properties",Map.of(),"additionalProperties",false))
                .toolType(write ? "custom" : "built_in").sourceCode(write ? "custom:" + name : "get:task").requiresApproval(write).riskLevel("L1").build());
    }

    private DshRunAdapter adapter() {
        return new DshRunAdapter(tools, json, db, new DshRunAdapter.Launch(Path.of(System.getenv("AURA_DSH_NODE")),
                Path.of(System.getenv("AURA_DSH_WORKER")), home, System.getenv("AURA_DSH_ENDPOINT"),
                System.getenv("AURA_DSH_MODEL"), "ollama"));
    }

    private DshRunAdapter.Output ask(boolean write, String prompt, String id) throws Exception {
        return adapter().execute(new DshRunAdapter.Run(run, task, "orders", catalog(write), null,
                write ? ExecutionEnvelope.writeCatalogWithGate() : ExecutionEnvelope.readOnlyCatalog(), Set.of(),
                id == null ? Set.of(write ? "cmd_update_task" : "lookup_task") : Set.of()),
                prompt, id, Duration.ofSeconds(90), events::add);
    }

    @Test void crossTenantRunIsRejectedWithConsistentForeignIdentity() {
        var other = new ExecutionPrincipal(tenant + 1, 91L, 92L, "actor", "agent", 93L, "employee",
                Initiator.human(11L, 12L, "web"), DelegationGrant.employeeAutonomous(), "orders", "release",
                "deployment", "release-hash", "web", ExecutionPrincipal.Type.DIGITAL_EMPLOYEE, Set.of(7L));
        ExecutionPrincipalContext.callAs(other, () -> {
            assertThatThrownBy(() -> ask(false, "Read", null)).isInstanceOf(AccessDeniedException.class);
            return null;
        });
        assertThat(events).isEmpty();
        assertThat(executions).isZero();
    }

    @Test void readScopeRejectsWriteBeforeLaunch() {
        var scope = new DshRunAdapter.Run(run, task, "orders", catalog(true), null,
                ExecutionEnvelope.readOnlyCatalog(), Set.of(), Set.of());
        assertThatThrownBy(() -> adapter().execute(scope, "Update", null, Duration.ofSeconds(5), events::add))
                .isInstanceOf(AccessDeniedException.class);
        assertThat(events).isEmpty();
        assertThat(executions).isZero();
    }

    @Test void permissionLossBlocksPreviouslyApprovedOperation() {
        var pending = catchThrowableOfType(AgentApprovalPendingException.class,
                () -> tools.execute(tenant, run, task, "orders", "cmd_update_task", Map.of(), catalog(true), null));
        assertThat(pending).isNotNull();
        String pid = pending.getApprovalPid();
        assertThat(approvals.isAuthorizedApprover(tenant, pid, 101L)).isTrue();
        assertThat(approvals.approve(tenant, pid, 101L, false)).isNotNull();
        var write = catalog(true);
        write.getFirst().setRequiredPermissions(Set.of("orders.review"));
        var scope = new DshRunAdapter.Run(run, task, "orders", write, null,
                ExecutionEnvelope.writeCatalogWithGate(), Set.of(), Set.of("cmd_update_task"));
        assertThatThrownBy(() -> adapter().resumeApproved(scope, pid)).isInstanceOf(AccessDeniedException.class);
        assertThat(executions).isZero();
        assertThat(db.queryForObject("SELECT consumed_at IS NULL FROM ab_agent_approval WHERE tenant_id=? AND pid=?",
                Boolean.class, tenant, pid)).isTrue();
    }

    @Test void unexpectedToolArgumentsNeverReachApproval() {
        var definition = catalog(true).getFirst();
        assertThatThrownBy(() -> adapter().validateInput(definition, Map.of("_ex", "unexpected")))
                .isInstanceOf(AccessDeniedException.class);
        assertThat(db.queryForObject("SELECT count(*) FROM ab_agent_approval WHERE tenant_id=?", Integer.class, tenant)).isZero();
        assertThat(executions).isZero();
    }

    @Test void sharedPolicyAndLedger() throws Exception {
        assertThat(tools.execute(tenant, run, task, "orders", "lookup_task", Map.of(), catalog(false), null))
                .contains(reference);
        var pending = catchThrowableOfType(AgentApprovalPendingException.class,
                () -> tools.execute(tenant, run, task, "orders", "cmd_update_task", Map.of(), catalog(true), null));
        assertThat(pending).isNotNull();
        String pid = pending.getApprovalPid();
        assertThatThrownBy(() -> resume(pid, Map.of())).isInstanceOf(AccessDeniedException.class);
        assertThat(approvals.isAuthorizedApprover(tenant, pid, 91L)).isFalse();
        assertThat(approvals.isAuthorizedApprover(tenant, pid, 101L)).isTrue();
        assertThat(approvals.approve(tenant, pid, 101L, false)).isNotNull();
        assertThat(resume(pid, Map.of())).contains(reference);
        assertThatThrownBy(() -> resume(pid, Map.of())).isInstanceOf(AccessDeniedException.class);
        assertThat(executions).isEqualTo(2);
        assertThat(db.queryForObject("SELECT count(*) FROM ab_agent_action WHERE tenant_id=? AND run_id=?", Integer.class, tenant, run)).isEqualTo(2);
        assertThat(db.queryForObject("SELECT count(*) FROM ab_idempotency_record WHERE tenant_id=?", Integer.class, tenant)).isOne();
        db.update("UPDATE ab_agent_tool_acl SET effect='deny' WHERE tenant_id=?", tenant);
        assertThat(tools.execute(tenant, run, task, "orders", "lookup_task", Map.of(), catalog(false), null))
                .doesNotContain(reference);
        assertThat(executions).isEqualTo(2);
        MetaContext.setCurrentTenantId(tenant + 1);
        assertThatThrownBy(() -> ask(false, "Read", null)).isInstanceOf(AccessDeniedException.class);
    }

    @Test void liveReadAndRestart() throws Exception {
        String expected = tools.execute(tenant, run, task, "orders", "lookup_task", Map.of(), catalog(false), null);
        assertThat(expected).contains(reference);
        int before = executions;
        var result = ask(false, "Call mcp__aura__lookup_task with {} once. Reply with the exact reference returned.", null);
        assertThat(executions - before).isOne();
        assertThat(result.text()).contains(reference);
        assertThat(result.inputTokens()).isPositive();
        assertThat(result.outputTokens()).isPositive();
        assertThat(events).extracting(DshRunAdapter.Event::method).contains("session.event", "session.status");
        var resumed = ask(false, "Repeat the reference from our previous turn without calling any tool.", result.sessionId());
        assertThat(resumed.sessionId()).isEqualTo(result.sessionId());
        assertThat(resumed.text()).contains(reference);
        assertThat(executions - before).isOne();
        assertThat(db.queryForObject("SELECT count(*) FROM ab_agent_action WHERE tenant_id=? AND run_id=?", Integer.class, tenant, run)).isEqualTo(2);
        tx.executeWithoutResult(s -> assertThat(lifecycle.completeRunRecord(tenant, run, task,
                java.time.LocalDateTime.now(), result.verifiedResult(0), System.getenv("AURA_DSH_MODEL"))).isTrue());
        assertThat(db.queryForObject("SELECT output_data FROM ab_agent_task WHERE tenant_id=? AND pid=?", String.class, tenant, task)).contains(reference);
        assertThatThrownBy(() -> ask(false, "Read again", null)).isInstanceOf(AccessDeniedException.class);
    }

    @Test void approvalSurvivesWorkerExit() throws Exception {
        var pending = catchThrowableOfType(AgentApprovalPendingException.class,
                () -> ask(true, "Call mcp__aura__cmd_update_task with {} once to mark this task reviewed.", null));
        assertThat(pending).isNotNull();
        assertThat(executions).isZero();
        String pid = pending.getApprovalPid();
        assertThat(approvals.isAuthorizedApprover(tenant, pid, 91L)).isFalse();
        assertThat(approvals.isAuthorizedApprover(tenant, pid, 101L)).isTrue();
        assertThat(approvals.approve(tenant, pid, 101L, false)).isNotNull();
        assertThatThrownBy(() -> resume(pid, Map.of("other",1))).isInstanceOf(AccessDeniedException.class);
        var scope = new DshRunAdapter.Run(run, task, "orders", catalog(true), null,
                ExecutionEnvelope.writeCatalogWithGate(), Set.of(), Set.of("cmd_update_task"));
        assertThat(adapter().resumeApproved(scope, pid)).contains(reference);
        assertThatThrownBy(() -> adapter().resumeApproved(scope, pid)).isInstanceOf(AccessDeniedException.class);
        assertThat(executions).isOne();
        assertThat(db.queryForObject("SELECT description FROM ab_agent_task WHERE tenant_id=? AND pid=?", String.class, tenant, task)).isEqualTo("reviewed");
        assertThat(db.queryForObject("SELECT count(*) FROM ab_idempotency_record WHERE tenant_id=?", Integer.class, tenant)).isOne();
    }

    private String resume(String pid, Map<String,Object> input) {
        return tools.resume(tenant, run, task, "orders", "cmd_update_task", input, catalog(true), null, pid, null);
    }
}
