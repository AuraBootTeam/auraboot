package com.auraboot.framework.agent.service;

import com.auraboot.framework.behavior.mapper.BehaviorOutcomeOutboxMapper;
import com.auraboot.framework.behavior.outcome.BehaviorOutcomePublisher;
import com.auraboot.framework.behavior.outcome.BehaviorOutcomeEvent;
import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.MybatisSqlSessionFactoryBuilder;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.apache.ibatis.datasource.unpooled.UnpooledDataSource;
import org.apache.ibatis.mapping.Environment;
import org.mybatis.spring.SqlSessionTemplate;
import org.mybatis.spring.transaction.SpringManagedTransactionFactory;
import org.junit.jupiter.api.*;
import org.springframework.aop.support.AopUtils;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.context.annotation.Configuration;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.transaction.annotation.EnableTransactionManagement;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.support.TransactionTemplate;
import javax.sql.DataSource;
import java.util.*;
import java.util.concurrent.atomic.AtomicInteger;
import static org.assertj.core.api.Assertions.*;

/** Real Spring transaction proxies and production MyBatis mappers against a migrated PostgreSQL database. */
class AgentRunTerminalStoreIT {
    @Configuration @EnableTransactionManagement(proxyTargetClass = true)
    static class Transactions {}
    static class FaultPublisher extends BehaviorOutcomePublisher {
        boolean failAfterInsert;
        FaultPublisher(BehaviorOutcomeOutboxMapper mapper) { super(mapper, new ObjectMapper()); }
        @Override @Transactional(propagation = Propagation.MANDATORY)
        public boolean publish(BehaviorOutcomeEvent event) {
            boolean inserted = super.publish(event);
            if (failAfterInsert) throw new IllegalStateException("injected after real outbox insert");
            return inserted;
        }
        public void failNextInsert() { failAfterInsert = true; }
    }
    private AnnotationConfigApplicationContext context;
    private AgentRunTerminalStore store;
    private JdbcTemplate jdbc;
    private DynamicDataMapper data;
    private long tenant;
    private String runPid;
    private String taskPid;
    private final Map<String,Object> runUpdate = Map.of("run_status", "success");
    private final Map<String,Object> taskUpdate = Map.of("task_status", "done");
    @BeforeEach void setup() {
        DataSource ds = new UnpooledDataSource("org.postgresql.Driver",
                Objects.requireNonNull(System.getenv("TEST_DATABASE_URL")),
                Objects.requireNonNull(System.getenv("TEST_DATABASE_USERNAME")), System.getenv("TEST_DATABASE_PASSWORD"));
        var config = new MybatisConfiguration();
        config.setEnvironment(new Environment("terminal-it", new SpringManagedTransactionFactory(), ds));
        config.setMapUnderscoreToCamelCase(true);
        config.addMapper(DynamicDataMapper.class);
        config.addMapper(BehaviorOutcomeOutboxMapper.class);
        var session = new SqlSessionTemplate(new MybatisSqlSessionFactoryBuilder().build(config));
        data = session.getMapper(DynamicDataMapper.class);
        jdbc = new JdbcTemplate(ds);
        context = new AnnotationConfigApplicationContext();
        context.register(Transactions.class);
        context.registerBean(DataSourceTransactionManager.class, () -> new DataSourceTransactionManager(ds));
        context.registerBean(FaultPublisher.class, () -> new FaultPublisher(session.getMapper(BehaviorOutcomeOutboxMapper.class)));
        context.registerBean(AgentRunTerminalStore.class, () -> new AgentRunTerminalStore(jdbc, data, context.getBean(FaultPublisher.class)));
        context.refresh();
        store = context.getBean(AgentRunTerminalStore.class);
        assertThat(AopUtils.isAopProxy(store)).isTrue();
        tenant = UUID.randomUUID().getMostSignificantBits() & Long.MAX_VALUE;
        taskPid = UUID.randomUUID().toString().replace("-", "").substring(0, 26);
        runPid = UUID.randomUUID().toString().replace("-", "").substring(0, 26);
        assertThat(data.insert("ab_agent_task", Map.of("tenant_id", tenant, "pid", taskPid,
                "title", "Terminal transaction fixture", "task_status", "in_progress"))).isEqualTo(1);
        assertThat(data.insert("ab_agent_run", Map.of("tenant_id", tenant, "pid", runPid,
                "task_id", taskPid, "agent_id", "terminal-fixture", "run_status", "running",
                "actor_user_id", 91L, "principal_type", "human_delegated"))).isEqualTo(1);
    }
    @AfterEach void close() { if (context != null) context.close(); com.auraboot.framework.application.tenant.MetaContext.clear(); }
    private String runStatus() { return jdbc.queryForObject("SELECT run_status FROM ab_agent_run WHERE tenant_id=? AND pid=?", String.class, tenant, runPid); }
    private String taskStatus() { return jdbc.queryForObject("SELECT task_status FROM ab_agent_task WHERE tenant_id=? AND pid=?", String.class, tenant, taskPid); }
    private int events() { return jdbc.queryForObject("SELECT count(*) FROM ab_behavior_outcome_outbox WHERE tenant_id=? AND run_id=?", Integer.class, tenant, runPid); }
    private void blockedFailure() {
        jdbc.update("UPDATE ab_agent_task SET task_status='blocked' WHERE tenant_id=? AND pid=?", tenant, taskPid);
        jdbc.update("UPDATE ab_agent_run SET run_status='failed' WHERE tenant_id=? AND pid=?", tenant, runPid);
    }

    @Test void blockedRunRetryHasOneWinner() throws Exception {
        blockedFailure();
        var controls = new AgentRuntimeDataService(data);
        assertThat(controls.claimTaskRetry(tenant + 1, taskPid, runPid, "terminal-fixture", 0)).isFalse();
        assertThat(controls.claimTaskRetry(tenant, taskPid, runPid, "another-agent", 0)).isFalse();
        assertThat(controls.claimTaskRetry(tenant, taskPid, runPid, "terminal-fixture", 1)).isFalse();
        var gate = new java.util.concurrent.CyclicBarrier(2);
        java.util.concurrent.Callable<Boolean> retry = () -> {
            gate.await(10, java.util.concurrent.TimeUnit.SECONDS);
            return controls.claimTaskRetry(tenant, taskPid, runPid, "terminal-fixture", 0);
        };
        try (var pool = java.util.concurrent.Executors.newFixedThreadPool(2)) {
            var first = pool.submit(retry);
            var second = pool.submit(retry);
            assertThat(List.of(first.get(), second.get())).containsExactlyInAnyOrder(true, false);
        }
        assertThat(taskStatus()).isEqualTo("todo");
        assertThat(jdbc.queryForObject("SELECT retry_count FROM ab_agent_task WHERE tenant_id=? AND pid=?",
                Integer.class, tenant, taskPid)).isEqualTo(1);
    }

    @Test void retryRefusesTerminalExhaustedAndSupersededRuns() {
        blockedFailure();
        var controls = new AgentRuntimeDataService(data);
        for (var status : List.of("done", "cancelled", "in_progress", "todo")) {
            jdbc.update("UPDATE ab_agent_task SET task_status=? WHERE tenant_id=? AND pid=?", status, tenant, taskPid);
            assertThat(controls.claimTaskRetry(tenant, taskPid, runPid, "terminal-fixture", 0)).isFalse();
        }
        blockedFailure();
        jdbc.update("UPDATE ab_agent_task SET max_retries=0 WHERE tenant_id=? AND pid=?", tenant, taskPid);
        assertThat(controls.claimTaskRetry(tenant, taskPid, runPid, "terminal-fixture", 0)).isFalse();
        jdbc.update("UPDATE ab_agent_task SET max_retries=3 WHERE tenant_id=? AND pid=?", tenant, taskPid);
        data.insert("ab_agent_run", Map.of("tenant_id", tenant, "pid", taskPid,
                "task_id", taskPid, "agent_id", "terminal-fixture", "run_status", "failed",
                "actor_user_id", 91L, "principal_type", "human_delegated"));
        assertThat(controls.claimTaskRetry(tenant, taskPid, runPid, "terminal-fixture", 0)).isFalse();
        assertThat(controls.claimTaskRetry(tenant, taskPid, taskPid, "terminal-fixture", 0)).isTrue();
    }

    @Test void retryRequiresReviewAfterPartialResultBudgetOrWrite() {
        blockedFailure();
        var controls = new AgentRuntimeDataService(data);
        for (var reason : List.of("PARTIAL: unverified command", "BUDGET_EXCEEDED")) {
            jdbc.update("UPDATE ab_agent_run SET error_message=? WHERE tenant_id=? AND pid=?", reason, tenant, runPid);
            assertThat(controls.claimTaskRetry(tenant, taskPid, runPid, "terminal-fixture", 0)).isFalse();
        }
        jdbc.update("UPDATE ab_agent_run SET error_message=NULL WHERE tenant_id=? AND pid=?", tenant, runPid);
        data.insert("ab_agent_action", Map.of("tenant_id", tenant, "pid", runPid, "run_id", runPid,
                "action_code", "test", "action_type", "execute", "target_model", "fixture"));
        assertThat(controls.claimTaskRetry(tenant, taskPid, runPid, "terminal-fixture", 0)).isFalse();
        assertThat(taskStatus()).isEqualTo("blocked");
    }

    @Test void userPauseBelongsToInitiatorAndResumeHasOneWinner() throws Exception {
        var controls = new AgentRuntimeDataService(data);
        jdbc.update("UPDATE ab_agent_run SET context_envelope='{}', initiator_user_id=92, "
                + "execution_plan='[]'::jsonb, metadata='{}' WHERE tenant_id=? AND pid=?", tenant, runPid);
        assertThat(controls.requestPause(tenant + 1, 92, runPid)).isFalse();
        assertThat(controls.requestPause(tenant, 91, runPid)).isFalse();
        assertThat(controls.requestPause(tenant, 92, runPid)).isTrue();
        assertThat(controls.progress(tenant, 91, runPid)).isEmpty();
        assertThat(controls.progress(tenant, 92, runPid).orElseThrow().pauseRequested()).isTrue();
        var json = new ObjectMapper().findAndRegisterModules();
        var loop = new StepLoopService(store, null, data, json, null, null, null,
                new com.auraboot.framework.agent.config.AgentProperties(), Runnable::run, null,
                new com.auraboot.framework.agent.runtime.JdbcDurableWorkflowCheckpointStore(jdbc, json));
        var step = new com.auraboot.framework.agent.dto.AgentPlanStep(0, "Execute task directly");
        assertThatThrownBy(() -> loop.executePlanSteps(List.of(step), 0, tenant, runPid, taskPid, "terminal-fixture",
                "system", "user", List.of(), Map.of(), null,
                com.auraboot.framework.agent.provider.LlmProviderFactory.ProviderConfig.builder().build(), null, false))
                .isInstanceOf(StepLoopService.UserPause.class);
        assertThat(runStatus()).isEqualTo("pending");
        assertThat(taskStatus()).isEqualTo("in_progress");
        assertThat(controls.progress(tenant, 92, runPid).orElseThrow().state()).isEqualTo(RunProgress.State.WAITING_USER);
        assertThat(controls.amendPausedStep(tenant, 91, runPid, "different actor")).isFalse();
        assertThat(controls.amendPausedStep(tenant, 92, runPid, "only overdue accounts")).isTrue();
        assertThat(controls.amendPausedStep(tenant, 92, runPid, "only overdue accounts")).isFalse();
        var plan = new PlanService(data, json, null).loadPlanFromRun(runPid);
        assertThat(plan.get(0).getDescription()).endsWith("only overdue accounts");
        assertThat(controls.claimPausedRun(tenant, 91, runPid, "other")).isFalse();
        assertThat(controls.claimPausedRun(tenant, 92, runPid, "first")).isTrue();
        assertThat(controls.claimPausedRun(tenant, 92, runPid, "first")).isFalse();
        assertThat(controls.amendPausedStep(tenant, 92, runPid, "too late")).isFalse();
        assertThat(jdbc.queryForObject("select count(*) from ab_agent_run_checkpoint where run_pid=? "
                + "and tenant_id=? and reason='user_pause'", Integer.class, runPid, tenant)).isEqualTo(1);
    }

    @Test void pausedAdmissionLinksOneSuccessorOrRollsBackTheClaim() {
        var controls = new AgentRuntimeDataService(data);
        jdbc.update("update ab_agent_run set initiator_user_id=92, run_status='pending', error_message='WAITING_USER' where tenant_id=? and pid=?", tenant, runPid);
        assertThat(controls.claimPausedRun(tenant, 92, runPid, "first")).isTrue();
        controls.releasePausedRun(tenant, 92, runPid, "first");
        assertThat(controls.claimPausedRun(tenant, 92, runPid, runPid)).isTrue();
        var child = new java.util.HashMap<String, Object>(Map.of("tenant_id", tenant, "pid", runPid,
                "task_id", taskPid, "agent_id", "terminal-fixture", "run_status", "running",
                "actor_user_id", 91L, "initiator_user_id", 93L, "resumed_from", runPid));
        var update = Map.<String, Object>of("task_status", "in_progress");
        assertThatThrownBy(() -> store.createClaimed(tenant, runPid, taskPid, child, update, 1)).hasMessageContaining("identity mismatch");
        child.put("initiator_user_id", 92L);
        assertThatThrownBy(() -> store.createClaimed(tenant, runPid, taskPid, child, update, 1)).isInstanceOf(RuntimeException.class);
        assertThat(controls.progress(tenant, 92, runPid).orElseThrow().state()).isEqualTo(RunProgress.State.QUEUED);
        var next = UUID.randomUUID().toString().replace("-", "").substring(0, 26);
        jdbc.update("update ab_agent_run set updated_at=now()-interval '6 minutes' where tenant_id=? and pid=?", tenant, runPid);
        store.recoverAbandonedResume(tenant, runPid);
        assertThat(controls.progress(tenant, 92, runPid).orElseThrow().state()).isEqualTo(RunProgress.State.WAITING_USER);
        assertThat(controls.claimPausedRun(tenant, 92, runPid, next)).isTrue();
        controls.releasePausedRun(tenant, 92, runPid, runPid);
        store.recoverAbandonedResume(tenant, runPid);
        assertThat(controls.progress(tenant, 92, runPid).orElseThrow().state()).isEqualTo(RunProgress.State.QUEUED);
        assertThatThrownBy(() -> store.createClaimed(tenant, runPid, taskPid, child, update, 1)).hasMessageContaining("claim");
        child.put("pid", next);
        String busy = UUID.randomUUID().toString().replace("-", "").substring(0, 26);
        assertThat(data.insert("ab_agent_run", Map.of("tenant_id", tenant, "pid", busy, "task_id", taskPid,
                "agent_id", "terminal-fixture", "run_status", "running"))).isOne();
        assertThatThrownBy(() -> store.createClaimed(tenant, next, taskPid, child, update, 1)).hasMessageContaining("capacity");
        assertThat(controls.progress(tenant, 92, runPid).orElseThrow().state()).isEqualTo(RunProgress.State.QUEUED);
        jdbc.update("update ab_agent_run set run_status='success' where tenant_id=? and pid=?", tenant, busy);
        store.createClaimed(tenant, next, taskPid, child, update, 1);
        controls.releasePausedRun(tenant, 92, runPid, next);
        jdbc.update("update ab_agent_run set updated_at=now()-interval '6 minutes' where tenant_id=? and pid=?", tenant, runPid);
        store.recoverAbandonedResume(tenant, runPid);
        assertThat(controls.claimPausedRun(tenant, 92, runPid, "first")).isFalse();
        assertThat(controls.progress(tenant, 93, runPid)).isEmpty();
        var progress = controls.progress(tenant, 92, runPid).orElseThrow();
        assertThat(progress.runPid()).isEqualTo(next);
        assertThat(progress.state()).isEqualTo(RunProgress.State.QUEUED);
        readySuccessor(next);
        assertThat(controls.progress(tenant,92,runPid).orElseThrow().state()).isEqualTo(RunProgress.State.RUNNING);
        assertThatThrownBy(() -> store.createClaimed(tenant, next, taskPid, child, update, 1)).hasMessageContaining("claim");
    }

    private void readySuccessor(String next) {
        var controls = new AgentRuntimeDataService(data);
        assertThat(controls.progress(tenant,92,runPid).orElseThrow().state()).isEqualTo(RunProgress.State.QUEUED);
        assertThat(jdbc.update("UPDATE ab_agent_run SET context_envelope='{}' WHERE tenant_id=? AND pid=?",tenant,next)).isOne();
        assertThat(controls.progress(tenant,92,runPid).orElseThrow().state()).isEqualTo(RunProgress.State.QUEUED);
        assertThat(jdbc.update("UPDATE ab_agent_run SET execution_plan='[]'::jsonb WHERE tenant_id=? AND pid=?",tenant,next)).isOne();
    }

    @Test void workerAdmissionRacingAbandonedClaimRecoveryHasOneWinner() throws Exception {
        var controls = new AgentRuntimeDataService(data);
        jdbc.update("update ab_agent_run set initiator_user_id=92, run_status='pending', error_message='WAITING_USER' where tenant_id=? and pid=?", tenant, runPid);
        String next = UUID.randomUUID().toString().replace("-", "").substring(0, 26);
        assertThat(controls.claimPausedRun(tenant, 92, runPid, next)).isTrue();
        jdbc.update("update ab_agent_run set updated_at=now()-interval '6 minutes' where tenant_id=? and pid=?", tenant, runPid);
        assertThat(store.recoverAbandonedResume(tenant + 1, runPid)).isZero();
        var barrier = new java.util.concurrent.CyclicBarrier(2);
        var workers = java.util.concurrent.Executors.newFixedThreadPool(2);
        try {
            var recovery = workers.submit(() -> {
                barrier.await(10, java.util.concurrent.TimeUnit.SECONDS);
                return store.recoverAbandonedResume(tenant, runPid);
            });
            var admission = workers.submit(() -> {
                barrier.await(10, java.util.concurrent.TimeUnit.SECONDS);
                try {
                    store.createClaimed(tenant, next, taskPid, Map.of("tenant_id", tenant, "pid", next, "task_id", taskPid,
                            "agent_id", "terminal-fixture", "run_status", "running", "actor_user_id", 91L,
                            "initiator_user_id", 92L, "resumed_from", runPid), Map.of("task_status", "in_progress"), 1);
                    return 1;
                } catch (IllegalStateException denied) {
                    assertThat(denied.getMessage()).contains("claim");
                    return 0;
                }
            });
            int inserted = admission.get(15, java.util.concurrent.TimeUnit.SECONDS);
            assertThat(inserted + recovery.get(15, java.util.concurrent.TimeUnit.SECONDS)).isOne();
            assertThat(jdbc.queryForObject("select count(*) from ab_agent_run where tenant_id=? and resumed_from=?",
                    Integer.class, tenant, runPid)).isEqualTo(inserted);
            if (inserted == 1) readySuccessor(next);
            assertThat(controls.progress(tenant, 92, runPid).orElseThrow().state())
                    .isEqualTo(inserted == 1 ? RunProgress.State.RUNNING : RunProgress.State.WAITING_USER);
        } finally {
            workers.shutdownNow();
        }
    }

    @Test void admittedExecutionRecordsOneStartAndItsOwnTerminalFact() {
        lifecycle(new AtomicInteger()).recordExecutionStarted(tenant, runPid, taskPid);
        store.started(tenant, runPid, taskPid);
        assertThat(events()).isEqualTo(1);
        assertThat(jdbc.queryForMap("SELECT event_name, user_id, payload->>'principalType' AS principal FROM ab_behavior_outcome_outbox WHERE tenant_id=? AND run_id=?",
                tenant, runPid)).containsEntry("event_name", "agent_execution_started")
                .containsEntry("user_id", 91L).containsEntry("principal", "human_delegated");
        store.complete(tenant, runPid, taskPid, runUpdate, taskUpdate, () -> {});
        assertThat(events()).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT c.caused_by_event_id = s.event_id FROM ab_behavior_outcome_outbox c JOIN ab_behavior_outcome_outbox s ON s.tenant_id=c.tenant_id AND s.run_id=c.run_id WHERE c.tenant_id=? AND c.run_id=? AND c.event_name='agent_execution_completed' AND s.event_name='agent_execution_started'",
                Boolean.class, tenant, runPid)).isTrue();
        assertThat(runStatus()).isEqualTo("success");
        assertThat(taskStatus()).isEqualTo("done");
    }

    @Test void queuedOrPendingRunCannotProduceExecutionStart() {
        for (String state : List.of("queued", "pending", "cancelled")) {
            data.update("ab_agent_run", Map.of("run_status", state), Map.of("tenant_id", tenant, "pid", runPid));
            assertThatThrownBy(() -> store.started(tenant, runPid, taskPid))
                    .hasMessage("Run is not admitted for execution");
            assertThat(events()).isZero();
        }
    }

    @Test void startRejectsWrongTenantAndTask() {
        assertThatThrownBy(() -> store.started(tenant + 1, runPid, taskPid))
                .hasMessage("Run/task relationship is unavailable");
        assertThatThrownBy(() -> store.started(tenant, runPid, "unrelated"))
                .hasMessage("Run/task relationship is unavailable");
        assertThat(events()).isZero();
    }

    @Test void startOutboxFailureRollsBackFactAndLeavesRunUnchanged() {
        context.getBean(FaultPublisher.class).failNextInsert();
        assertThatThrownBy(() -> store.started(tenant, runPid, taskPid))
                .hasMessage("injected after real outbox insert");
        assertThat(events()).isZero();
        assertThat(runStatus()).isEqualTo("running");
    }

    @Test void lifecycleCreationCommitsRunAndScopedTaskWithoutInventingStartFact() {
        String attempt = UUID.randomUUID().toString().replace("-", "").substring(0, 26);
        data.update("ab_agent_task", Map.of("task_status", "todo"), Map.of("tenant_id", tenant, "pid", taskPid));
        lifecycle(new AtomicInteger()).createRunRecord(tenant, attempt, taskPid,
                "terminal-fixture", "fixture-model", java.time.LocalDateTime.now());
        assertThat(jdbc.queryForMap("SELECT task_id, run_status, run_model FROM ab_agent_run WHERE tenant_id=? AND pid=?",
                tenant, attempt)).containsEntry("task_id", taskPid).containsEntry("run_status", "running")
                .containsEntry("run_model", "fixture-model");
        assertThat(taskStatus()).isEqualTo("in_progress");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM ab_behavior_outcome_outbox WHERE tenant_id=? AND run_id=?",
                Integer.class, tenant, attempt)).isZero();
    }

    @Test void lifecycleCreationRollbackRemovesRunAndRestoresTask() {
        String attempt = UUID.randomUUID().toString().replace("-", "").substring(0, 26);
        data.update("ab_agent_task", Map.of("task_status", "todo"), Map.of("tenant_id", tenant, "pid", taskPid));
        var tx = new TransactionTemplate(context.getBean(DataSourceTransactionManager.class));
        assertThatThrownBy(() -> tx.executeWithoutResult(status -> {
            lifecycle(new AtomicInteger()).createRunRecord(tenant, attempt, taskPid,
                    "terminal-fixture", "fixture-model", java.time.LocalDateTime.now());
            throw new IllegalStateException("injected after run/task creation");
        })).hasMessage("injected after run/task creation");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM ab_agent_run WHERE tenant_id=? AND pid=?",
                Integer.class, tenant, attempt)).isZero();
        assertThat(taskStatus()).isEqualTo("todo");
    }

    @Test void taskWriteFailureRollsBackInsertedRunThroughStoreProxy() {
        String attempt = UUID.randomUUID().toString().replace("-", "").substring(0, 26);
        assertThatThrownBy(() -> store.create(tenant, attempt, taskPid,
                Map.of("tenant_id", tenant, "pid", attempt, "task_id", taskPid,
                        "agent_id", "terminal-fixture", "run_status", "running"),
                Map.of("task_status", "x".repeat(1000))))
                .isInstanceOf(org.springframework.dao.DataIntegrityViolationException.class);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM ab_agent_run WHERE tenant_id=? AND pid=?",
                Integer.class, tenant, attempt)).isZero();
        assertThat(taskStatus()).isEqualTo("in_progress");
    }

    @Test void lifecycleCreationRejectsForeignTaskWithoutOrphanRun() {
        String attempt = UUID.randomUUID().toString().replace("-", "").substring(0, 26);
        assertThatThrownBy(() -> lifecycle(new AtomicInteger()).createRunRecord(tenant + 1, attempt, taskPid,
                "terminal-fixture", "fixture-model", java.time.LocalDateTime.now()))
                .hasMessage("Run task is unavailable");
        assertThat(jdbc.queryForObject("SELECT count(*) FROM ab_agent_run WHERE pid=?", Integer.class, attempt)).isZero();
        assertThat(taskStatus()).isEqualTo("in_progress");
    }

    @Test void lifecycleCreationRejectsDuplicateRunBeforeChangingTask() {
        data.update("ab_agent_task", Map.of("task_status", "todo"), Map.of("tenant_id", tenant, "pid", taskPid));
        assertThatThrownBy(() -> lifecycle(new AtomicInteger()).createRunRecord(tenant, runPid, taskPid,
                "terminal-fixture", "fixture-model", java.time.LocalDateTime.now()))
                .isInstanceOf(org.springframework.dao.DataIntegrityViolationException.class);
        assertThat(taskStatus()).isEqualTo("todo");
        assertThat(runStatus()).isEqualTo("running");
        assertThat(events()).isZero();
    }

    @Test void readsWinningAttemptResponseAndRejectsWrongScopeOrNonterminalState() {
        RunLifecycleService lifecycle = lifecycle(new AtomicInteger());
        assertThatThrownBy(() -> lifecycle.readTerminalOutcome(tenant, runPid, taskPid))
                .isInstanceOf(IllegalStateException.class).hasMessageContaining("terminal state");
        var result = new AgentRunService.AgentLoopResult();
        result.success = true;
        result.lastResponse = "Persisted answer";
        result.totalInputTokens = 13;
        result.totalOutputTokens = 5;
        result.totalCost = 0.0012;
        assertThat(lifecycle.completeRunRecord(tenant, runPid, taskPid,
                java.time.LocalDateTime.now(), result, "fixture")).isTrue();
        data.update("ab_agent_task", Map.of("output_data", "Later task output"),
                Map.of("tenant_id", tenant, "pid", taskPid));
        assertThat(lifecycle.readTerminalOutcome(tenant, runPid, taskPid))
                .isEqualTo(new RunOutcome.Success(runPid, "Persisted answer", 13, 5, 0.0012));
        assertThatThrownBy(() -> lifecycle.readTerminalOutcome(tenant + 1, runPid, taskPid))
                .isInstanceOf(org.springframework.dao.EmptyResultDataAccessException.class);
        assertThatThrownBy(() -> lifecycle.readTerminalOutcome(tenant, runPid, "unrelated"))
                .isInstanceOf(org.springframework.dao.EmptyResultDataAccessException.class);
    }

    @Test void commitsPairAndOutboxOnceWithPersistedActor() {
        AtomicInteger signals = new AtomicInteger();
        assertThat(store.complete(tenant, runPid, taskPid, runUpdate, taskUpdate, signals::incrementAndGet)).isTrue();
        assertThat(runStatus()).isEqualTo("success"); assertThat(taskStatus()).isEqualTo("done");
        assertThat(events()).isEqualTo(1); assertThat(signals.get()).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT user_id FROM ab_behavior_outcome_outbox WHERE tenant_id=? AND run_id=?", Long.class, tenant, runPid)).isEqualTo(91L);
        assertThat(store.complete(tenant, runPid, taskPid, runUpdate, taskUpdate, signals::incrementAndGet)).isFalse();
        assertThat(events()).isEqualTo(1); assertThat(signals.get()).isEqualTo(1);
    }
    @Test void outerRollbackRemovesAllWritesAndSuppressesSignal() {
        AtomicInteger signals = new AtomicInteger();
        var tx = new TransactionTemplate(context.getBean(DataSourceTransactionManager.class));
        assertThatThrownBy(() -> tx.executeWithoutResult(status -> {
            store.complete(tenant, runPid, taskPid, runUpdate, taskUpdate, signals::incrementAndGet);
            throw new IllegalStateException("rollback after outcome insert");
        })).hasMessage("rollback after outcome insert");
        assertThat(runStatus()).isEqualTo("running"); assertThat(taskStatus()).isEqualTo("in_progress");
        assertThat(events()).isZero(); assertThat(signals.get()).isZero();
    }
    @Test void outboxFailureRollsBackAlreadyWrittenRunAndTask() {
        context.getBean(FaultPublisher.class).failNextInsert();
        assertThatThrownBy(() -> store.complete(tenant, runPid, taskPid, runUpdate, taskUpdate, () -> fail("must not signal")))
                .hasMessage("injected after real outbox insert");
        assertThat(runStatus()).isEqualTo("running"); assertThat(taskStatus()).isEqualTo("in_progress"); assertThat(events()).isZero();
    }
    @Test void wrongTenantCannotChangeExistingPair() {
        assertThatThrownBy(() -> store.complete(tenant + 1, runPid, taskPid, runUpdate, taskUpdate, () -> fail("must not signal")))
                .hasMessage("Run/task relationship is unavailable");
        assertThat(runStatus()).isEqualTo("running"); assertThat(taskStatus()).isEqualTo("in_progress"); assertThat(events()).isZero();
    }
    @Test void competingTerminalStatesCommitOnlyOneOutcome() throws Exception {
        var pool = java.util.concurrent.Executors.newFixedThreadPool(2);
        var ready = new java.util.concurrent.CountDownLatch(2);
        var start = new java.util.concurrent.CountDownLatch(1);
        AtomicInteger signals = new AtomicInteger();
        try {
            var success = pool.submit(() -> {
                ready.countDown(); start.await();
                return store.complete(tenant, runPid, taskPid, runUpdate, taskUpdate, signals::incrementAndGet);
            });
            var failed = pool.submit(() -> {
                ready.countDown(); start.await();
                return store.complete(tenant, runPid, taskPid, Map.of("run_status", "failed"),
                        Map.of("task_status", "blocked"), signals::incrementAndGet);
            });
            assertThat(ready.await(10, java.util.concurrent.TimeUnit.SECONDS)).isTrue();
            start.countDown();
            assertThat(List.of(success.get(10, java.util.concurrent.TimeUnit.SECONDS), failed.get(10, java.util.concurrent.TimeUnit.SECONDS)))
                    .containsExactlyInAnyOrder(true, false);
            assertThat(events()).isEqualTo(1); assertThat(signals.get()).isEqualTo(1);
            String status = runStatus();
            assertThat(taskStatus()).isEqualTo("success".equals(status) ? "done" : "blocked");
            assertThat(jdbc.queryForObject("SELECT payload->>'status' FROM ab_behavior_outcome_outbox WHERE tenant_id=? AND run_id=?", String.class, tenant, runPid))
                    .isEqualTo(status);
        } finally { start.countDown(); pool.shutdownNow(); }
    }

    private RunLifecycleService lifecycle(AtomicInteger signals) {
        return new RunLifecycleService(data, new ObjectMapper(), null, null, null, jdbc,
                event -> signals.incrementAndGet(), store);
    }
    @Test void exceptionalRunFailureCommitsStatusDiagnosticAndOutcome() {
        AtomicInteger signals = new AtomicInteger();
        String childPid = UUID.randomUUID().toString().replace("-", "").substring(0, 26);
        assertThat(data.insert("ab_agent_task", Map.of("tenant_id", tenant, "pid", childPid,
                "parent_id", taskPid, "title", "Pending child", "task_status", "todo"))).isEqualTo(1);
        lifecycle(signals).failRun(tenant, runPid, taskPid, java.time.LocalDateTime.now().minusSeconds(1), "tool failed");
        assertThat(runStatus()).isEqualTo("failed");
        assertThat(taskStatus()).isEqualTo("blocked");
        assertThat(events()).isEqualTo(1); assertThat(signals.get()).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT task_status FROM ab_agent_task WHERE tenant_id=? AND pid=?", String.class, tenant, childPid))
                .isEqualTo("cancelled");
        assertThat(jdbc.queryForObject("SELECT error_message FROM ab_agent_run WHERE tenant_id=? AND pid=?", String.class, tenant, runPid))
                .isEqualTo("tool failed");
        assertThat(jdbc.queryForObject("SELECT payload->>'status' FROM ab_behavior_outcome_outbox WHERE tenant_id=? AND run_id=?", String.class, tenant, runPid))
                .isEqualTo("failed");
    }
    @Test void lateFailureCannotOverwriteCommittedSuccess() {
        AtomicInteger signals = new AtomicInteger();
        assertThat(store.complete(tenant, runPid, taskPid, runUpdate, taskUpdate, signals::incrementAndGet)).isTrue();
        lifecycle(signals).failRun(tenant, runPid, taskPid, java.time.LocalDateTime.now(), "late error");
        assertThat(runStatus()).isEqualTo("success"); assertThat(taskStatus()).isEqualTo("done");
        assertThat(events()).isEqualTo(1); assertThat(signals.get()).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT error_message FROM ab_agent_run WHERE tenant_id=? AND pid=?", String.class, tenant, runPid)).isNull();
    }

    private InterruptDispatcher dispatcher(AtomicInteger signals) {
        com.auraboot.framework.application.tenant.MetaContext.setContext(tenant, 92L, "terminal-requester", "terminal-requester");
        return new InterruptDispatcher(jdbc, event -> signals.incrementAndGet(), lifecycle(signals), null);
    }
    private InterruptClassifier.Classification replaceIntent() {
        return InterruptClassifier.Classification.builder().subPolicy(InterruptClassifier.REPLACE_INTENT)
                .tier("keyword").confidence(1.0).reason("transaction fixture").build();
    }
    @Test void interruptCancellationCommitsTaskRunAndOutcomeAndLogsActualAction() {
        AtomicInteger signals = new AtomicInteger();
        var result = dispatcher(signals).dispatch(tenant, taskPid, runPid, "stop", replaceIntent());
        assertThat(result.getActionTaken()).isEqualTo("cancelled_run");
        assertThat(runStatus()).isEqualTo("cancelled"); assertThat(taskStatus()).isEqualTo("cancelled");
        assertThat(events()).isEqualTo(1); assertThat(signals.get()).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT action_taken FROM ab_agent_interrupt_log WHERE tenant_id=? AND pid=?", String.class, tenant, result.getInterruptLogPid()))
                .isEqualTo("cancelled_run");
        assertThat(store.complete(tenant, runPid, taskPid, runUpdate, taskUpdate, signals::incrementAndGet)).isFalse();
        assertThat(runStatus()).isEqualTo("cancelled"); assertThat(events()).isEqualTo(1);
    }
    @Test void cancellationAfterSuccessAndWrongTenantReportNoop() {
        AtomicInteger signals = new AtomicInteger();
        assertThat(dispatcher(signals).dispatch(tenant + 1, taskPid, runPid, "foreign stop", replaceIntent()).getActionTaken()).isEqualTo("noop");
        assertThat(runStatus()).isEqualTo("running"); assertThat(events()).isZero();
        assertThat(store.complete(tenant, runPid, taskPid, runUpdate, taskUpdate, signals::incrementAndGet)).isTrue();
        var result = dispatcher(signals).dispatch(tenant, taskPid, runPid, "late stop", replaceIntent());
        assertThat(result.getActionTaken()).isEqualTo("noop");
        assertThat(jdbc.queryForObject("SELECT action_taken FROM ab_agent_interrupt_log WHERE tenant_id=? AND pid=?", String.class, tenant, result.getInterruptLogPid()))
                .isEqualTo("noop");
        assertThat(dispatcher(signals).dispatch(tenant + 1, taskPid, runPid, "foreign stop", replaceIntent()).getActionTaken()).isEqualTo("noop");
        assertThat(runStatus()).isEqualTo("success"); assertThat(taskStatus()).isEqualTo("done");
        assertThat(events()).isEqualTo(1); assertThat(signals.get()).isEqualTo(1);
    }
    @Test void cancellationCompetingWithSuccessPreservesWinningPairAndAudit() throws Exception {
        var pool = java.util.concurrent.Executors.newFixedThreadPool(2);
        var ready = new java.util.concurrent.CountDownLatch(2);
        var start = new java.util.concurrent.CountDownLatch(1);
        AtomicInteger signals = new AtomicInteger();
        try {
            var success = pool.submit(() -> { ready.countDown(); start.await();
                return store.complete(tenant, runPid, taskPid, runUpdate, taskUpdate, signals::incrementAndGet); });
            var cancellation = pool.submit(() -> { ready.countDown(); start.await();
                return dispatcher(signals).dispatch(tenant, taskPid, runPid, "stop", replaceIntent()); });
            assertThat(ready.await(10, java.util.concurrent.TimeUnit.SECONDS)).isTrue(); start.countDown();
            boolean won = success.get(10, java.util.concurrent.TimeUnit.SECONDS);
            var result = cancellation.get(10, java.util.concurrent.TimeUnit.SECONDS);
            String status = won ? "success" : "cancelled";
            assertThat(runStatus()).isEqualTo(status);
            assertThat(taskStatus()).isEqualTo(won ? "done" : "cancelled");
            assertThat(result.getActionTaken()).isEqualTo(won ? "noop" : "cancelled_run");
            assertThat(events()).isEqualTo(1);
            assertThat(jdbc.queryForObject("SELECT payload->>'status' FROM ab_behavior_outcome_outbox WHERE tenant_id=? AND run_id=?", String.class, tenant, runPid)).isEqualTo(status);
        } finally { start.countDown(); pool.shutdownNow(); }
    }


    private CommandWriteJournal reserve() {
        return CommandWriteJournal.begin(data, tenant, runPid, taskPid, 2, "fixture:create", "fixture", runPid);
    }

    @Test void otherJvmStopsBetweenToolsAndCannotOverwriteCancellation(@org.junit.jupiter.api.io.TempDir java.nio.file.Path work) throws Exception {
        var loader = AgentRunTerminalStoreIT.class.getClassLoader();
        String cp = loader instanceof java.net.URLClassLoader urls
                ? Arrays.stream(urls.getURLs()).filter(u -> "file".equals(u.getProtocol()))
                    .map(u -> java.nio.file.Path.of(java.net.URI.create(u.toString())).toString())
                    .collect(java.util.stream.Collectors.joining(java.io.File.pathSeparator))
                : System.getProperty("java.class.path");
        var child = new ProcessBuilder(java.nio.file.Path.of(System.getProperty("java.home"),"bin","java").toString(),
                "-Xmx192m","-XX:ActiveProcessorCount=2","-cp",cp,AgentStopWorker.class.getName(),
                Long.toString(tenant),runPid,taskPid).directory(work.toFile())
                .redirectErrorStream(true).redirectOutput(work.resolve("worker.log").toFile()).start();
        try {
            org.awaitility.Awaitility.await().atMost(15,java.util.concurrent.TimeUnit.SECONDS)
                    .until(() -> !child.isAlive() || java.nio.file.Files.exists(work.resolve("first")));
            assertThat(child.isAlive()).as("worker entered first tool").isTrue();
            var result = dispatcher(new AtomicInteger()).dispatch(tenant,taskPid,runPid,"stop",replaceIntent());
            assertThat(result.getActionTaken()).isEqualTo("cancelled_run");
            child.getOutputStream().close();
            assertThat(child.waitFor(10,java.util.concurrent.TimeUnit.SECONDS)).isTrue();
            assertThat(child.exitValue()).isZero();
            assertThat(work.resolve("second")).doesNotExist();
            assertThat(work.resolve("observed")).exists();
            assertThat(runStatus()).isEqualTo("cancelled");
            assertThat(taskStatus()).isEqualTo("cancelled");
            assertThat(events()).isOne();
            var plan = new PlanService(data,new ObjectMapper(),null);
            assertThatThrownBy(() -> plan.persistPlan(tenant,runPid,List.of(),0)).isInstanceOf(IllegalStateException.class);
            assertThat(jdbc.queryForObject("SELECT execution_plan IS NULL FROM ab_agent_run WHERE tenant_id=? AND pid=?",
                    Boolean.class,tenant,runPid)).isTrue();
        } finally {
            if (child.isAlive()) child.destroyForcibly().waitFor();
        }
    }

    @Test void heartbeatAndExecutionCheckRespectScopeDeadlineAndCommittedCancellation() {
        expireHeartbeat();
        assertThat(store.heartbeat(tenant+1,runPid,taskPid)).isFalse();
        assertThat(store.heartbeat(tenant,runPid,"wrong")).isFalse();
        assertThatThrownBy(() -> store.requireRunning(tenant+1,runPid,taskPid))
                .isInstanceOf(java.util.concurrent.CancellationException.class);
        assertThat(store.heartbeat(tenant,runPid,taskPid)).isTrue();
        store.requireRunning(tenant,runPid,taskPid);
        assertThat(store.failStale(tenant,runPid,taskPid,() -> fail("fresh"))).isFalse();
        jdbc.update("UPDATE ab_agent_run SET timeout_at=now()-interval '1 minute' WHERE tenant_id=? AND pid=?",tenant,runPid);
        assertThatThrownBy(() -> store.requireRunning(tenant,runPid,taskPid)).hasMessageContaining("timeout");
        assertThat(store.heartbeat(tenant,runPid,taskPid)).isFalse();
        jdbc.update("UPDATE ab_agent_run SET timeout_at=NULL WHERE tenant_id=? AND pid=?",tenant,runPid);
        assertThat(lifecycle(new AtomicInteger()).cancelRun(tenant,runPid)).isTrue();
        assertThatThrownBy(() -> store.requireRunning(tenant,runPid,taskPid))
                .isInstanceOf(java.util.concurrent.CancellationException.class);
        assertThat(store.heartbeat(tenant,runPid,taskPid)).isFalse();
        assertThat(runStatus()).isEqualTo("cancelled");
        assertThat(taskStatus()).isEqualTo("cancelled");
        assertThat(events()).isEqualTo(1);
    }

    @Test void workerSeesRemoteCancelEvenInsideAnOlderRepeatableReadSnapshot() throws Exception {
        var tx = new org.springframework.transaction.support.TransactionTemplate(context.getBean(DataSourceTransactionManager.class));
        tx.setIsolationLevel(org.springframework.transaction.TransactionDefinition.ISOLATION_REPEATABLE_READ);
        try (var peer = java.util.concurrent.Executors.newSingleThreadExecutor()) {
            tx.executeWithoutResult(status -> {
                assertThat(runStatus()).isEqualTo("running");
                assertThat(java.util.concurrent.CompletableFuture.supplyAsync(
                        () -> lifecycle(new AtomicInteger()).cancelRun(tenant,runPid),peer).join()).isTrue();
                assertThat(runStatus()).isEqualTo("running");
                assertThatThrownBy(() -> store.requireRunning(tenant,runPid,taskPid))
                        .isInstanceOf(java.util.concurrent.CancellationException.class);
            });
        }
        assertThat(runStatus()).isEqualTo("cancelled");
    }

    private void expireHeartbeat() {
        jdbc.update("UPDATE ab_agent_run SET updated_at=now()-interval '10 minutes' WHERE tenant_id=? AND pid=?", tenant, runPid);
    }

    private void receipt(long owner, int minutes) {
        jdbc.update("""
                INSERT INTO ab_idempotency_record (tenant_id,client_request_id,command_code,request_hash,outcome,expires_at)
                VALUES (?,?,'fixture:create','hash','{"recordPid":"original"}',now()+? * interval '1 minute')
                """, owner, "fixture:create:" + runPid, minutes);
    }

    private boolean sweep() {
        return store.failStale(tenant, runPid, taskPid, () -> {});
    }

    private int actions() {
        return jdbc.queryForObject("SELECT count(*) FROM ab_agent_action WHERE tenant_id=? AND run_id=?", Integer.class, tenant, runPid);
    }

    @Test void renewedHeartbeatAndReservationOwnershipAreRespected() {
        expireHeartbeat();
        var journal = reserve();
        assertThatThrownBy(this::reserve).isInstanceOf(IllegalStateException.class);
        assertThat(new CommandWriteJournal(tenant, runPid, taskPid).finish(data)).isFalse();
        assertThat(sweep()).isFalse();
        assertThat(journal.finish(data)).isTrue();
        expireHeartbeat();
        assertThat(sweep()).isTrue();
        assertThat(actions()).isZero();
        assertThat(new AgentRuntimeDataService(data).claimTaskRetry(tenant, taskPid, runPid, "terminal-fixture", 0)).isTrue();
    }

    @Test void interruptedReceiptAndOutboxRollBackTogether() {
        reserve();
        receipt(tenant, 60);
        expireHeartbeat();
        context.getBean(FaultPublisher.class).failNextInsert();
        assertThatThrownBy(this::sweep).hasMessageContaining("injected");
        assertThat(actions()).isZero();
        assertThat(events()).isZero();
        assertThat(runStatus()).isEqualTo("running");
    }

    @Test void interruptedWriteReconcilesOnce() {
        var journal = reserve();
        receipt(tenant, 60);
        expireHeartbeat();
        assertThat(sweep()).isTrue();
        assertThat(sweep()).isFalse();
        assertThat(events()).isOne();
        assertThat(actions()).isOne();
        assertThat(taskStatus()).isEqualTo("blocked");
        assertThat(jdbc.queryForMap("SELECT * FROM ab_agent_action WHERE tenant_id=? AND pid=?", tenant, journal.action()))
                .containsEntry("action_type", "read").containsEntry("target_record_pid","original")
                .containsEntry("actor_user_id",91L).containsEntry("command_result","replayed");
        assertThat(new AgentRuntimeDataService(data).claimTaskRetry(tenant, taskPid, runPid, "terminal-fixture", 0)).isFalse();
    }

    @Test void existingWriteAuditWinsDuringRecovery() {
        var journal = reserve();
        receipt(tenant, 60);
        jdbc.update("""
                INSERT INTO ab_agent_action (tenant_id,pid,run_id,action_code,action_type,target_model)
                VALUES (?,?,?,'fixture.create','create','fixture')
                """, tenant, journal.action(), runPid);
        expireHeartbeat();
        assertThat(sweep()).isTrue();
        assertThat(actions()).isOne();
        assertThat(jdbc.queryForObject("SELECT action_type FROM ab_agent_action WHERE tenant_id=? AND pid=?",
                String.class,tenant,journal.action())).isEqualTo("create");
    }

    @Test void expiredAndForeignReceiptsCannotAuthorizeReplay() {
        reserve();
        receipt(tenant, -60);
        receipt(tenant+1, 60);
        expireHeartbeat();
        assertThat(sweep()).isTrue();
        assertThat(actions()).isZero();
        assertThat(jdbc.queryForObject("SELECT error_message FROM ab_agent_run WHERE tenant_id=? AND pid=?",
                String.class,tenant,runPid)).startsWith("PARTIAL:");
        jdbc.update("UPDATE ab_agent_run SET error_message=NULL WHERE tenant_id=? AND pid=?", tenant, runPid);
        assertThat(new AgentRuntimeDataService(data).claimTaskRetry(tenant, taskPid, runPid, "terminal-fixture", 0)).isFalse();
    }

    @Test void declinedOutcomeWithPidDoesNotProveSuccess() {
        reserve();
        receipt(tenant, 60);
        jdbc.update("UPDATE ab_idempotency_record SET outcome=outcome || '{\"success\":false}'::jsonb WHERE tenant_id=?",tenant);
        expireHeartbeat();
        assertThat(sweep()).isTrue();
        assertThat(actions()).isZero();
        assertThat(taskStatus()).isEqualTo("blocked");
    }
}
