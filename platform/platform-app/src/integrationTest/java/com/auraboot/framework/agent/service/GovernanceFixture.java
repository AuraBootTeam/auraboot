package com.auraboot.framework.agent.service;

import com.auraboot.framework.agent.authorization.DefaultRuntimeAuthorizationService;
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
import org.junit.jupiter.api.io.TempDir;
import org.mybatis.spring.SqlSessionTemplate;
import org.mybatis.spring.transaction.SpringManagedTransactionFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.transaction.support.TransactionTemplate;

import java.nio.file.Path;
import java.util.*;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.mock;

abstract class GovernanceFixture {
    final long tenant = UUID.randomUUID().getMostSignificantBits() & Long.MAX_VALUE;
    final String task = UniqueIdGenerator.generate();
    final String run = UniqueIdGenerator.generate();
    final String reference = "ORDER" + new Random().nextInt(100000, 999999);
    final ObjectMapper json = new ObjectMapper().findAndRegisterModules();
    final List<DshRunAdapter.Event> events = new ArrayList<>();
    @TempDir Path home;
    JdbcTemplate db;
    TransactionTemplate tx;
    RunLifecycleService lifecycle;
    AgentRunTerminalStore store;
    GovernedAgentTools tools;
    AgentApprovalGateService approvals;
    int executions;
    ToolLoopService loop;
    DynamicDataMapper mapper;
    abstract ToolProvider provider();

    @BeforeEach void setup() {
        var ds = new UnpooledDataSource("org.postgresql.Driver", Objects.requireNonNull(System.getenv("TEST_DATABASE_URL")),
                Objects.requireNonNull(System.getenv("TEST_DATABASE_USERNAME")), System.getenv("TEST_DATABASE_PASSWORD"));
        var config = new MybatisConfiguration();
        config.setEnvironment(new Environment("dsh", new SpringManagedTransactionFactory(), ds));
        config.addMapper(DynamicDataMapper.class);
        config.addMapper(BehaviorOutcomeOutboxMapper.class);
        var session = new SqlSessionTemplate(new MybatisSqlSessionFactoryBuilder().build(config));
        var data = session.getMapper(DynamicDataMapper.class);
        mapper = data;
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
        loop = new ToolLoopService(new ActionRecorder(data, json, new FidelityGrader(json)), approvals,
                new ToolAclChecker(db), new AiTraceService(null, null, json), data, null, null, json,
                new ToolProviderRegistry(List.of(provider())), new ResultContractEmitter(json),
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

}
