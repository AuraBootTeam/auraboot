package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.application.TestApplication;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.common.util.UniqueIdGenerator;
import com.auraboot.framework.meta.dto.AsyncTaskDTO;
import com.auraboot.framework.meta.dto.AsyncTaskSubmitRequest;
import com.auraboot.framework.meta.entity.AsyncTask;
import com.auraboot.framework.meta.exception.MetaServiceException;
import com.auraboot.framework.meta.mapper.AsyncTaskMapper;
import com.baomidou.mybatisplus.core.metadata.IPage;
import lombok.extern.slf4j.Slf4j;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;

import java.time.Instant;
import java.util.concurrent.atomic.AtomicLong;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertThrows;
import static org.junit.jupiter.api.Assertions.assertTrue;

/**
 * Real-stack coverage IT for {@link AsyncTaskServiceImpl} — read/cancel/delete lifecycle over a
 * directly-seeded task (getTask, listTasks with/without filters, cancelTask + its
 * not-cancellable guard, deleteTask) + submitTask executor-validation. Dedicated synthetic tenant.
 * A fixture executor also covers submission through the real async proxy and fenced completion.
 */
@Slf4j
@SpringBootTest(classes = TestApplication.class)
@ActiveProfiles("integration-test")
@org.springframework.context.annotation.Import(AsyncTaskServiceImplCoverageIT.ExecutorFixture.class)
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
@DisplayName("AsyncTaskServiceImpl Coverage IT — task read/cancel/delete lifecycle")
class AsyncTaskServiceImplCoverageIT {

    @org.springframework.boot.test.context.TestConfiguration
    static class ExecutorFixture {
        @org.springframework.context.annotation.Bean
        com.auraboot.framework.meta.service.AsyncTaskExecutor leaseFixtureExecutor(JdbcTemplate jdbc, com.auraboot.framework.meta.service.OutboxWriter outbox) {
            return new com.auraboot.framework.meta.service.AsyncTaskExecutor() {
                public String getTaskType() { return "lease-fixture"; }
                public com.auraboot.framework.meta.service.AsyncTaskResult execute(
                        com.fasterxml.jackson.databind.JsonNode input, ProgressCallback callback) {
                    callback.report(50, "fixture progress");
                    var result=com.auraboot.framework.meta.service.AsyncTaskResult.ok(
                            com.fasterxml.jackson.databind.node.JsonNodeFactory.instance.objectNode().put("value", 42));
                    if(input!=null && input.has("commitMarker")) {
                        var claimed=AsyncTaskExecutionContext.require();
                        result.withTransactionalCompletion(()->{
                            assertTrue(org.springframework.transaction.support.TransactionSynchronizationManager.isActualTransactionActive());
                            assertEquals(claimed,AsyncTaskExecutionContext.require());
                            assertTrue(!MetaContext.isTenantFilterBypassed());
                            assertEquals(1,jdbc.update("UPDATE ab_async_task SET task_name=? WHERE tenant_id=? AND id=?",input.path("commitMarker").asText(),claimed.tenantId(),claimed.taskId()));
                            outbox.write(java.util.Map.of("task",claimed.taskCode()),input.path("commitMarker").asText(),claimed.tenantId());
                            if(input.path("failCommit").asBoolean(false)) throw new IllegalArgumentException("fixture completion rejected");
                        });
                    }
                    return result;
                }
            };
        }
    }

    @Test
    void submittedTaskCompletesThroughRealProxyAndFencedMapper() {
        AsyncTaskSubmitRequest request = new AsyncTaskSubmitRequest();
        request.setTaskType("lease-fixture");
        request.setTaskName("execution lease integration");
        AsyncTaskDTO submitted = asyncTaskService.submitTask(request, TENANT_ID, USER_ID);
        MetaContext.Snapshot identity = MetaContext.snapshot();
        org.awaitility.Awaitility.await().atMost(java.time.Duration.ofSeconds(10)).untilAsserted(() -> MetaContext.runWithSnapshot(identity, () -> {
            AsyncTask task = asyncTaskMapper.findByTaskCode(submitted.getTaskCode());
            assertEquals(AsyncTask.STATUS_COMPLETED, task.getStatus());
            assertEquals(100, task.getProgress());
            assertEquals(42, task.getResultData().get("value").asInt());
            org.junit.jupiter.api.Assertions.assertNull(task.getExecutionToken());
            org.junit.jupiter.api.Assertions.assertNull(task.getLeaseUntil());
        }));
    }

    @Test
    void persistedTaskCanBeDispatchedWithoutACallerTenantContext() {
        String expected=System.getenv("TEST_EXPECTED_DATABASE");
        org.assertj.core.api.Assertions.assertThat(expected).isNotBlank().isEqualTo(System.getenv("POSTGRES_DB"));
        assertEquals(expected,jdbcTemplate.queryForObject("SELECT current_database()",String.class));
        AsyncTask task=seedTask("lease-fixture");
        MetaContext.Snapshot identity=MetaContext.snapshot();
        try {
            MetaContext.clear();
            asyncTaskService.executeTaskAsync(task.getId(),TENANT_ID);
        } finally {MetaContext.restore(identity);}
        org.awaitility.Awaitility.await().atMost(java.time.Duration.ofSeconds(5)).untilAsserted(()->MetaContext.runWithSnapshot(identity,()->{
            var persisted=asyncTaskMapper.findByTaskCode(task.getTaskCode());
            assertEquals(AsyncTask.STATUS_COMPLETED,persisted.getStatus());
            assertEquals(100,persisted.getProgress());
            assertEquals(42,persisted.getResultData().path("value").asInt());
            org.junit.jupiter.api.Assertions.assertNull(persisted.getExecutionToken());
        }));
    }

    @Test
    void domainPublicationAndQueueCompletionCommitTogetherOrRollbackTogether() {
        String expected=System.getenv("TEST_EXPECTED_DATABASE");
        org.assertj.core.api.Assertions.assertThat(expected).isNotBlank().isEqualTo(System.getenv("POSTGRES_DB"));
        assertEquals(expected,jdbcTemplate.queryForObject("SELECT current_database()",String.class));
        for(boolean reject:new boolean[]{false,true}) {
            AsyncTask task=seedTask("lease-fixture");String originalName=task.getTaskName(),marker="commit-"+UniqueIdGenerator.generate();
            task.setInputParams(com.fasterxml.jackson.databind.node.JsonNodeFactory.instance.objectNode().put("commitMarker",marker).put("failCommit",reject));
            asyncTaskMapper.updateById(task);
            var identity=MetaContext.snapshot();
            try {MetaContext.clear();asyncTaskService.executeTaskAsync(task.getId(),TENANT_ID);} finally {MetaContext.restore(identity);}
            org.awaitility.Awaitility.await().atMost(java.time.Duration.ofSeconds(5)).untilAsserted(()->MetaContext.runWithSnapshot(identity,()->{
                var persisted=asyncTaskMapper.findByTaskCode(task.getTaskCode());
                assertEquals(reject ? AsyncTask.STATUS_FAILED : AsyncTask.STATUS_COMPLETED,persisted.getStatus());
                assertEquals(reject ? originalName : marker,persisted.getTaskName());
                assertEquals(reject ? 0 : 1,jdbcTemplate.queryForObject(
                        "SELECT count(*) FROM ab_outbox WHERE tenant_id=? AND command_code=?",Integer.class,TENANT_ID,marker));
                if(reject) assertTrue(persisted.getErrorMessage().contains("fixture completion rejected"));
                else assertEquals(42,persisted.getResultData().path("value").asInt());
            }));
        }
    }

    private static final long TENANT_ID = 991_000_001L;
    private static final long USER_ID = 991_000_002L;
    private static final long OTHER_USER_ID = 991_000_003L;
    private final AtomicLong seq = new AtomicLong();

    @Autowired
    private AsyncTaskServiceImpl asyncTaskService;
    @Autowired
    private AsyncTaskMapper asyncTaskMapper;
    @Autowired
    private JdbcTemplate jdbcTemplate;

    @BeforeEach
    void setUp() {
        MetaContext.setContext(TENANT_ID, 991_000_002L, "async-test-pid", "async-test-user");
    }

    @AfterAll
    void cleanup() {
        try {
            jdbcTemplate.update("DELETE FROM ab_outbox WHERE tenant_id=? AND command_code IN (SELECT task_name FROM ab_async_task WHERE tenant_id=?)",TENANT_ID,TENANT_ID);
            jdbcTemplate.update("DELETE FROM ab_async_task WHERE tenant_id = ?", TENANT_ID);
        } finally {
            MetaContext.clear();
        }
    }

    @Test
    void onlyTheClaimingTokenCanReturnUnstartedWork() {
        AsyncTask task = seedTask("lease-fixture");
        try {
            Long id = task.getId();
            String token = UniqueIdGenerator.generate();
            assertEquals(1, asyncTaskMapper.claimPending(id, TENANT_ID, token));
            assertEquals(id, asyncTaskMapper.probeClaim(id, TENANT_ID));
            assertEquals(0, asyncTaskMapper.releaseUnstarted(id, TENANT_ID, "stale"));
            assertEquals(0, asyncTaskMapper.releaseUnstarted(id, TENANT_ID + 1, token));
            assertEquals(1, asyncTaskMapper.releaseUnstarted(id, TENANT_ID, token));
            assertEquals(AsyncTask.STATUS_PENDING, asyncTaskMapper.selectById(id).getStatus());
        } finally {
            asyncTaskMapper.deleteById(task.getId());
        }
    }

    private AsyncTask seedTask(String taskType) {
        return seedTaskForUser(taskType, USER_ID);
    }

    private AsyncTask seedTaskForUser(String taskType, long createdBy) {
        AsyncTask t = new AsyncTask();
        t.setTenantId(TENANT_ID);
        t.setTaskCode(UniqueIdGenerator.generate());
        t.setTaskType(taskType);
        t.setTaskName("seed " + taskType);
        t.setStatus(AsyncTask.STATUS_PENDING);
        t.setPriority(5);
        t.setProgress(0);
        t.setRetryCount(0);
        t.setMaxRetries(3);
        t.setCreatedBy(createdBy);
        t.setCreatedAt(Instant.now());
        asyncTaskMapper.insert(t);
        return t;
    }

    @Test
    @DisplayName("listTasks is scoped to the caller — a tenant member cannot enumerate another member's tasks")
    void listTasksScopedToCaller() {
        AsyncTask mine = seedTaskForUser("scope_mine_" + seq.incrementAndGet(), USER_ID);
        AsyncTask others = seedTaskForUser("scope_other_" + seq.incrementAndGet(), OTHER_USER_ID);

        IPage<AsyncTaskDTO> asMe = asyncTaskService.listTasks(TENANT_ID, USER_ID, null, null, 1, 50);

        assertTrue(asMe.getRecords().stream().anyMatch(r -> r.getTaskCode().equals(mine.getTaskCode())),
                "caller should see their own task");
        assertTrue(asMe.getRecords().stream().noneMatch(r -> r.getTaskCode().equals(others.getTaskCode())),
                "caller must NOT see another member's task (cross-user enumeration)");
    }

    @Test
    @DisplayName("getTask + listTasks (all + filtered) + cancelTask + not-cancellable guard + deleteTask")
    void lifecycle() {
        AsyncTask seeded = seedTask("export_" + seq.incrementAndGet());

        AsyncTaskDTO dto = asyncTaskService.getTask(seeded.getTaskCode());
        assertEquals(seeded.getTaskCode(), dto.getTaskCode());

        IPage<AsyncTaskDTO> all = asyncTaskService.listTasks(TENANT_ID, USER_ID, null, null, 1, 20);
        assertTrue(all.getRecords().stream().anyMatch(r -> r.getTaskCode().equals(seeded.getTaskCode())));

        IPage<AsyncTaskDTO> filtered = asyncTaskService.listTasks(
                TENANT_ID, USER_ID, AsyncTask.STATUS_PENDING, seeded.getTaskType(), 1, 20);
        assertTrue(filtered.getRecords().stream().anyMatch(r -> r.getTaskCode().equals(seeded.getTaskCode())));

        AsyncTaskDTO cancelled = asyncTaskService.cancelTask(seeded.getTaskCode());
        assertEquals(AsyncTask.STATUS_CANCELLED, cancelled.getStatus());
        // already cancelled -> not cancellable
        assertThrows(MetaServiceException.class, () -> asyncTaskService.cancelTask(seeded.getTaskCode()));

        asyncTaskService.deleteTask(seeded.getTaskCode());
        assertThrows(MetaServiceException.class, () -> asyncTaskService.getTask(seeded.getTaskCode()));
    }

    @Test
    @DisplayName("getTask throws for an unknown code; submitTask rejects an unregistered task type")
    void notFoundAndUnregistered() {
        assertThrows(MetaServiceException.class, () -> asyncTaskService.getTask("no_such_task_code"));

        AsyncTaskSubmitRequest req = new AsyncTaskSubmitRequest();
        req.setTaskType("no_such_executor_type");
        req.setTaskName("x");
        assertThrows(MetaServiceException.class,
                () -> asyncTaskService.submitTask(req, TENANT_ID, 991_000_002L));
    }

    @Autowired AsyncTaskCompletionService completion;
    @Autowired org.springframework.transaction.PlatformTransactionManager manager;
    @Autowired com.auraboot.framework.meta.service.OutboxWriter outbox;

    private AsyncTask owned() {
        var task = seedTask("lease-fixture");
        String token = UniqueIdGenerator.generate();
        assertEquals(1, asyncTaskMapper.claimPending(task.getId(),TENANT_ID,token));
        task.setExecutionToken(token);
        task.setStatus("completed");
        task.setCompletedAt(Instant.now());
        return task;
    }

    private boolean publish(AsyncTask task,Runnable action) {
        var claim = new AsyncTaskExecutionContext.Snapshot(task.getId(),task.getTaskCode(),
                TENANT_ID,USER_ID,task.getExecutionToken());
        try (var ignored = AsyncTaskExecutionContext.enter(claim)) {
            return completion.complete(task,action);
        }
    }

    @Test void negativeControlIndependentOutboxWriteEscapesPublicationRollback() {
        var task = owned();
        String marker = "escape-" + task.getTaskCode();
        try {
            var unsafe = new org.springframework.transaction.support.TransactionTemplate(manager);
            unsafe.setPropagationBehavior(org.springframework.transaction.TransactionDefinition.PROPAGATION_REQUIRES_NEW);
            assertThrows(AsyncTaskCompletionService.PublicationRejected.class, () -> publish(task, () -> {
                unsafe.executeWithoutResult(status -> outbox.write(java.util.Map.of("ref", marker),marker,TENANT_ID));
                throw new IllegalStateException("Force outer rollback");
            }));
            assertEquals("running", asyncTaskMapper.selectById(task.getId()).getStatus());
            assertEquals(1,jdbcTemplate.queryForObject(
                    "SELECT count(*) FROM ab_outbox WHERE command_code=? AND tenant_id=?",Integer.class,marker,TENANT_ID));
        } finally {
            jdbcTemplate.update("DELETE FROM ab_outbox WHERE command_code=? AND tenant_id=?",marker,TENANT_ID);
            asyncTaskMapper.deleteById(task.getId());
        }
    }

    @Test void earlyExpiryRollsBackBusinessAndOutboxButExpiryAfterFinalUpdateKeepsTheCommit() {
        for (boolean early : new boolean[]{true,false}) {
            var task = owned();
            var marker = "deadline-"+task.getTaskCode();
            try {
                var tx = new org.springframework.transaction.support.TransactionTemplate(manager);
                Runnable body = () -> tx.executeWithoutResult(status -> {
                    assertTrue(publish(task, () -> {
                        assertEquals(1,jdbcTemplate.update("""
                            UPDATE ab_async_task SET task_name=?,lease_until=clock_timestamp()+interval '600 milliseconds'
                            WHERE id=? AND tenant_id=?
                            """,marker,task.getId(),TENANT_ID));
                        outbox.write(java.util.Map.of("task",task.getTaskCode()),marker,TENANT_ID);
                        if (early) jdbcTemplate.execute("SELECT pg_sleep(0.75)");
                    }));
                    jdbcTemplate.execute("SELECT pg_sleep(0.75)");
                    // An independent connection must still see the old status and cannot acquire the task lock.
                    var independent = new org.springframework.transaction.support.TransactionTemplate(manager);
                    independent.setPropagationBehavior(org.springframework.transaction.TransactionDefinition.PROPAGATION_REQUIRES_NEW);
                    assertThrows(org.springframework.dao.DataAccessException.class, () -> independent.executeWithoutResult(other -> {
                        assertEquals("running",jdbcTemplate.queryForObject("SELECT status FROM ab_async_task WHERE id=?",String.class,task.getId()));
                        jdbcTemplate.queryForObject("SELECT id FROM ab_async_task WHERE id=? FOR UPDATE NOWAIT", Long.class,task.getId());
                    }));
                });
                if (early) assertThrows(org.springframework.dao.CannotAcquireLockException.class,body::run);
                else body.run();
                assertEquals(early ? "running" : "completed",asyncTaskMapper.selectById(task.getId()).getStatus());
                assertEquals(early ? 0 : 1,jdbcTemplate.queryForObject(
                        "SELECT count(*) FROM ab_outbox WHERE command_code=? AND tenant_id=?",Integer.class,marker,TENANT_ID));
                assertEquals(early ? "seed lease-fixture" : marker,asyncTaskMapper.selectById(task.getId()).getTaskName());
            } finally {
                jdbcTemplate.update("DELETE FROM ab_outbox WHERE command_code=? AND tenant_id=?",marker,TENANT_ID);
                asyncTaskMapper.deleteById(task.getId());
            }
        }
    }

    @Test void cancellationAndLeaseReplacementRequireTheObservedAttempt() {
        var task = owned();
        var id = task.getId();
        assertEquals(0,asyncTaskMapper.cancelActive(id,TENANT_ID,"pending",null));
        assertEquals(0,asyncTaskMapper.cancelActive(id,TENANT_ID,"running","stale"));
        assertEquals(0,asyncTaskMapper.cancelActive(id,TENANT_ID+1,"running",task.getExecutionToken()));
        assertEquals(1,asyncTaskMapper.cancelActive(id,TENANT_ID,"running",task.getExecutionToken()));
        assertTrue(!publish(task, () -> org.junit.jupiter.api.Assertions.fail("stale action invoked")));
        assertEquals("cancelled",asyncTaskMapper.selectById(id).getStatus());
    }

    @org.springframework.test.context.bean.override.mockito.MockitoSpyBean
    com.auraboot.framework.meta.service.AsyncTaskDispatcher dispatcher;

    private String childCheckpoint(AsyncTask parent, String revision, int quantity, boolean rollback) {
        var claim = new AsyncTaskExecutionContext.Snapshot(parent.getId(),parent.getTaskCode(),TENANT_ID,
                USER_ID,parent.getExecutionToken());
        try (var scope = AsyncTaskExecutionContext.enter(claim, () -> false,parent.getInputParams(),asyncTaskMapper)) {
            AsyncTaskExecutionContext.authorizeCheckpoints(() -> assertEquals(USER_ID,MetaContext.getCurrentUserId()));
            var bridge = new com.auraboot.framework.plugin.pf4j.AsyncTaskAccessorImpl(
                    asyncTaskService,new com.fasterxml.jackson.databind.ObjectMapper(),TENANT_ID,USER_ID);
            var guard = new AsyncTaskExecutionContext.Checkpoint();
            var tx = new org.springframework.transaction.support.TransactionTemplate(manager);
            return tx.execute(state -> guard.apply(() -> {
                var code = bridge.submitCheckpointCommandTask("activate",revision,"fixture:activate",
                        "membership","member-1",java.util.Map.of("quantity",quantity));
                if (rollback) state.setRollbackOnly();
                return code;
            }));
        }
    }

    @Test void checkpointMarkerCommitsWithStepAndProtectsStandaloneTasks() {
        var job=owned();
        var rolledBack=owned();
        try {
            new org.springframework.transaction.support.TransactionTemplate(manager).executeWithoutResult(status -> {
                assertEquals(1,asyncTaskMapper.checkpointOwned(rolledBack.getId(),TENANT_ID,rolledBack.getExecutionToken()));
                status.setRollbackOnly();
            });
            assertEquals(0,asyncTaskMapper.checkpointOwned(job.getId(),TENANT_ID,"stale"));
            assertEquals(1,asyncTaskMapper.checkpointOwned(job.getId(),TENANT_ID,job.getExecutionToken()));
            for (var task : java.util.List.of(job,rolledBack)) {
                assertTrue(publish(task,() -> {}));
                jdbcTemplate.update("UPDATE ab_async_task SET created_at=clock_timestamp()-interval '30 days' WHERE id=?",task.getId());
            }
            assertThrows(MetaServiceException.class,() -> asyncTaskService.deleteTask(job.getTaskCode()));
            asyncTaskService.cleanupOldTasks();
            assertEquals(1,jdbcTemplate.queryForObject("SELECT count(*) FROM ab_async_task WHERE id=? AND checkpoint_at IS NOT NULL",
                    Integer.class,job.getId()));
            assertEquals(0,jdbcTemplate.queryForObject("SELECT count(*) FROM ab_async_task WHERE id=?",Integer.class,rolledBack.getId()));
        } finally {
            asyncTaskMapper.deleteById(job.getId());
            asyncTaskMapper.deleteById(rolledBack.getId());
        }
    }

    @Test void checkpointChildReplaysOnlyEquivalentCommittedSubmissions() throws Exception {
        var parent = owned();
        var signals = new java.util.concurrent.atomic.AtomicInteger();
        org.mockito.Mockito.doAnswer(call -> {
            signals.incrementAndGet();
            return null;
        }).when(dispatcher).signal(org.mockito.ArgumentMatchers.eq(TENANT_ID),org.mockito.ArgumentMatchers.anyLong());
        var discarded = childCheckpoint(parent,"v1",1,true);
        assertEquals(0,signals.get());
        assertEquals(0,jdbcTemplate.queryForObject("SELECT count(*) FROM ab_async_task WHERE tenant_id=? AND task_code=?",
                Integer.class,TENANT_ID,discarded));
        var snapshot = MetaContext.snapshot();
        var start = new java.util.concurrent.CyclicBarrier(2);
        java.util.concurrent.Callable<String> submit = () -> {
            MetaContext.restore(snapshot);
            try {
                start.await(5,java.util.concurrent.TimeUnit.SECONDS);
                return childCheckpoint(parent,"v1",1,false);
            } finally { MetaContext.clear(); }
        };
        try (var executor = java.util.concurrent.Executors.newFixedThreadPool(2)) {
            var first = executor.submit(submit);
            var second = executor.submit(submit);
            assertEquals(discarded,first.get(8,java.util.concurrent.TimeUnit.SECONDS));
            assertEquals(discarded,second.get(8,java.util.concurrent.TimeUnit.SECONDS));
        }
        assertThrows(IllegalStateException.class,() -> childCheckpoint(parent,"v1",2,false));
        assertThrows(IllegalStateException.class,() -> childCheckpoint(parent,"v2",1,false));
        assertEquals(1,signals.get());
        var child = asyncTaskMapper.findByTaskCode(discarded);
        assertEquals("pending",child.getStatus());
        assertEquals(parent.getTaskCode(),child.getInputParams().path("checkpointParent").path("taskCode").asText());
        assertTrue(publish(parent,() -> {}));
        assertThrows(RuntimeException.class,() -> asyncTaskService.deleteTask(parent.getTaskCode()));
        assertEquals(1,asyncTaskMapper.claimPending(child.getId(),TENANT_ID,"separate-token"));
        assertEquals(0,asyncTaskMapper.renewLease(child.getId(),TENANT_ID,parent.getExecutionToken()));
        assertEquals(1,asyncTaskMapper.cancelActive(child.getId(),TENANT_ID,"running","separate-token"));
        assertThrows(RuntimeException.class,() -> asyncTaskService.deleteTask(child.getTaskCode()));
        assertEquals(2,jdbcTemplate.update("""
                UPDATE ab_async_task SET created_at=clock_timestamp()-interval '8 days'
                WHERE tenant_id=? AND id IN (?,?)
                """,TENANT_ID,parent.getId(),child.getId()));
        asyncTaskService.cleanupOldTasks();
        assertEquals(2,jdbcTemplate.queryForObject(
                "SELECT count(*) FROM ab_async_task WHERE tenant_id=? AND id IN (?,?)",
                Integer.class,TENANT_ID,parent.getId(),child.getId()));
    }

    @Test void completionAndCancellationSerializeOnTheBusinessConnection() throws Exception {
        for (boolean cancelFirst : new boolean[]{true,false}) {
            var task = owned();
            var snapshot = MetaContext.snapshot();
            var waiterPid = new java.util.concurrent.CompletableFuture<Integer>();
            var tx = new org.springframework.transaction.support.TransactionTemplate(manager);
            var key = task.getTaskCode();
            Runnable effect = () -> outbox.write(java.util.Map.of("ref",key),key,TENANT_ID);
            java.util.function.BooleanSupplier cancel = () -> asyncTaskMapper.cancelActive(
                    task.getId(),TENANT_ID,"running",task.getExecutionToken()) == 1;
            java.util.function.BooleanSupplier commit = () -> publish(task,effect);
            var winner = cancelFirst ? cancel : commit;
            var loser = cancelFirst ? commit : cancel;
            try (var executor = java.util.concurrent.Executors.newSingleThreadExecutor()) {
                var pending = tx.execute(state -> {
                    assertTrue(winner.getAsBoolean());
                    var waiting = executor.submit(() -> {
                        MetaContext.restore(snapshot);
                        try {
                            return tx.execute(other -> {
                                waiterPid.complete(jdbcTemplate.queryForObject("SELECT pg_backend_pid()",Integer.class));
                                return loser.getAsBoolean();
                            });
                        } finally { MetaContext.clear(); }
                    });
                    var pid = waiterPid.orTimeout(5,java.util.concurrent.TimeUnit.SECONDS).join();
                    org.awaitility.Awaitility.await().pollInSameThread().pollDelay(java.time.Duration.ZERO)
                            .pollInterval(java.time.Duration.ofMillis(10)).atMost(java.time.Duration.ofMillis(850))
                            .until(() -> Boolean.TRUE.equals(jdbcTemplate.queryForObject(
                                    "SELECT pg_backend_pid()=ANY(pg_blocking_pids(?))",Boolean.class,pid)));
                    return waiting;
                });
                assertEquals(false,pending.get(5,java.util.concurrent.TimeUnit.SECONDS));
                assertEquals(cancelFirst ? "cancelled" : "completed",asyncTaskMapper.selectById(task.getId()).getStatus());
                assertEquals(cancelFirst ? 0 : 1,jdbcTemplate.queryForObject(
                        "SELECT count(*) FROM ab_outbox WHERE tenant_id=? AND command_code=?",Integer.class,TENANT_ID,key));
            } finally {
                jdbcTemplate.update("DELETE FROM ab_outbox WHERE tenant_id=? AND command_code=?",TENANT_ID,key);
            }
        }
    }

    @Test void committedRenewalWithLostReplyAndZeroRowRenewalBothStopOnlyTheirAttempt() throws Exception {
        for (boolean loseReply : new boolean[]{true,false}) {
            var task = seedTask("lease-fixture");
            var started = new java.util.concurrent.CountDownLatch(1);
            var interrupted = new java.util.concurrent.atomic.AtomicBoolean();
            var mapper = org.mockito.Mockito.mock(AsyncTaskMapper.class,
                    org.mockito.AdditionalAnswers.delegatesTo(asyncTaskMapper));
            if (loseReply) org.mockito.Mockito.doAnswer(call -> {
                assertEquals(1,asyncTaskMapper.renewLease(task.getId(),TENANT_ID,call.getArgument(2)));
                throw new org.springframework.dao.DataAccessResourceFailureException("Lost response after commit");
            }).when(mapper).renewLease(org.mockito.ArgumentMatchers.eq(task.getId()),
                    org.mockito.ArgumentMatchers.eq(TENANT_ID),org.mockito.ArgumentMatchers.anyString());
            var handler = new com.auraboot.framework.meta.service.AsyncTaskExecutor() {
                public String getTaskType() { return "lease-fixture"; }
                public com.auraboot.framework.meta.service.AsyncTaskResult execute(
                        com.fasterxml.jackson.databind.JsonNode input,ProgressCallback callback) {
                    started.countDown();
                    try { Thread.sleep(10000); }
                    catch (InterruptedException expected) { interrupted.set(true); }
                    return com.auraboot.framework.meta.service.AsyncTaskResult.retryableFailure("uncertain");
                }
            };
            var isolated = new AsyncTaskServiceImpl(mapper,java.util.List.of(handler));
            isolated.init();
            try (var executor = java.util.concurrent.Executors.newSingleThreadExecutor()) {
                var work = executor.submit(() -> isolated.executeTaskAsync(task.getId(),TENANT_ID));
                assertTrue(started.await(5,java.util.concurrent.TimeUnit.SECONDS));
                var original = asyncTaskMapper.selectById(task.getId());
                String token = original.getExecutionToken();
                if (loseReply) {
                    assertEquals(1,jdbcTemplate.update("""
                        UPDATE ab_async_task SET lease_until=clock_timestamp()+interval '10 seconds'
                        WHERE id=? AND tenant_id=? AND execution_token=?
                        """,task.getId(),TENANT_ID,token));
                } else token = recoverConfirmedRollback(original).getExecutionToken();
                isolated.renewExecutionLeases();
                work.get(5,java.util.concurrent.TimeUnit.SECONDS);
                assertTrue(interrupted.get());
                var durable = asyncTaskMapper.selectById(task.getId());
                assertEquals("running",durable.getStatus());
                assertEquals(token,durable.getExecutionToken());
                assertEquals(loseReply ? 0 : 1,durable.getRetryCount());
                assertTrue(jdbcTemplate.queryForObject("""
                        SELECT lease_until>clock_timestamp()+interval '60 seconds' FROM ab_async_task WHERE id=?
                        """,Boolean.class,task.getId()));
            }
        }
    }

    @Test void blockedRenewalDoesNotConsumeTheRestOfTheMaintenanceBudget() {
        var a = owned();
        var b = owned();
        var c = owned();
        new org.springframework.transaction.support.TransactionTemplate(manager).executeWithoutResult(status -> {
            jdbcTemplate.queryForObject("SELECT id FROM ab_async_task WHERE id=? FOR UPDATE",Long.class,a.getId());
            long start = System.nanoTime();
            var separate = new org.springframework.transaction.support.TransactionTemplate(manager);
            separate.setPropagationBehavior(org.springframework.transaction.TransactionDefinition.PROPAGATION_REQUIRES_NEW);
            assertThrows(org.springframework.dao.DataAccessException.class, () -> separate.executeWithoutResult(other ->
                    asyncTaskMapper.renewLease(a.getId(),TENANT_ID,a.getExecutionToken())));
            for (var task : java.util.List.of(b,c)) separate.executeWithoutResult(other ->
                    assertEquals(1,asyncTaskMapper.renewLease(task.getId(),TENANT_ID,task.getExecutionToken())));
            long elapsed = java.time.Duration.ofNanos(System.nanoTime()-start).toMillis();
            assertTrue(elapsed<3000,"Maintenance exceeded the 3s fixture budget: "+elapsed);
            log.info("Isolated renewal round elapsedMs={}",elapsed);
        });
    }

    private Process launchClaimant(java.nio.file.Path folder,AsyncTask task,String phase) throws Exception {
        var entries = new java.util.LinkedHashSet<String>();
        for (ClassLoader loader = getClass().getClassLoader(); loader!=null; loader=loader.getParent()) {
            if (loader instanceof java.net.URLClassLoader urls)
                for (var url : urls.getURLs()) if ("file".equals(url.getProtocol()))
                    entries.add(java.nio.file.Path.of(url.toURI()).toString());
        }
        entries.add(System.getProperty("java.class.path"));
        return new ProcessBuilder(java.nio.file.Path.of(System.getProperty("java.home"),"bin","java").toString(),
                    "-XX:TieredStopAtLevel=1","-Xmx256m","-cp",String.join(java.io.File.pathSeparator,entries),
                    AsyncAttemptProcess.class.getName(),folder.toString(),task.getId().toString(),task.getTaskCode(),phase)
                    .directory(folder.toFile()).redirectErrorStream(true).redirectOutput(folder.resolve("process.log").toFile()).start();
    }

    private AsyncTask recoverConfirmedRollback(AsyncTask seen) {
        String next = java.util.UUID.randomUUID().toString();
        assertEquals(0,asyncTaskMapper.replaceExpiredAttempt(seen,next), "live lease cannot be stolen");
        assertEquals(1,jdbcTemplate.update("""
                UPDATE ab_async_task SET lease_until=clock_timestamp()-interval '1 second'
                 WHERE id=? AND tenant_id=? AND execution_token=? AND status='running'
                """,seen.getId(),TENANT_ID,seen.getExecutionToken()));
        assertEquals(0,asyncTaskMapper.replaceExpiredAttempt(seen,next), "stale lease observation");
        seen = asyncTaskMapper.selectById(seen.getId());
        assertEquals(0,asyncTaskMapper.replaceExpiredAttempt(seen,seen.getExecutionToken()));
        seen.setCreatedBy(OTHER_USER_ID);
        assertEquals(0,asyncTaskMapper.replaceExpiredAttempt(seen,next));
        seen.setCreatedBy(USER_ID);
        seen.setInputParams(com.fasterxml.jackson.databind.node.JsonNodeFactory.instance.objectNode().put("different",true));
        assertEquals(0,asyncTaskMapper.replaceExpiredAttempt(seen,next));
        seen = asyncTaskMapper.selectById(seen.getId());
        assertEquals(1,asyncTaskMapper.replaceExpiredAttempt(seen,next));
        assertEquals(0,asyncTaskMapper.replaceExpiredAttempt(seen,java.util.UUID.randomUUID().toString()));
        var current = asyncTaskMapper.selectById(seen.getId());
        assertEquals(next,current.getExecutionToken());
        assertEquals(1,current.getRetryCount());
        current.setStatus("completed");
        current.setCompletedAt(Instant.now());
        current.setProgress(100);
        return current;
    }

    @Test void staleAttemptCounterCannotRestoreConsumedRetryBudget() {
        var first = owned();
        var claimed = recoverConfirmedRollback(asyncTaskMapper.selectById(first.getId()));
        claimed.setRetryCount(0);
        assertTrue(publish(claimed,() -> {}));
        assertEquals(1,asyncTaskMapper.selectById(first.getId()).getRetryCount());
    }

    @Test void resumedJvmCannotPublishAfterReplacementOrCancellation(
            @org.junit.jupiter.api.io.TempDir java.nio.file.Path dir) throws Exception {
        for (var phase : java.util.List.of("suspended","cancelled")) {
            var task = seedTask("lease-fixture");
            String key = task.getTaskCode();
            var folder = java.nio.file.Files.createDirectory(dir.resolve(phase));
            assertEquals(1,jdbcTemplate.update("""
                INSERT INTO ab_export_task(pid,tenant_id,created_by,query_code,status)
                 VALUES(?,?,?,'lease-fixture','running')
                """, key,TENANT_ID,USER_ID));
            var child = launchClaimant(folder,task,phase);
            try {
                org.awaitility.Awaitility.await().atMost(java.time.Duration.ofSeconds(30))
                        .until(() -> !child.isAlive() || java.nio.file.Files.exists(folder.resolve("ready")));
                assertTrue(child.isAlive(),() -> diagnostics(folder));
                var seen = asyncTaskMapper.selectById(task.getId());
                boolean replaced = phase.equals("suspended");
                if (replaced) {
                    var winner = recoverConfirmedRollback(seen);
                    // Resume the old JVM while the replacement is still running.
                    java.nio.file.Files.createFile(folder.resolve("exit"));
                    assertTrue(child.waitFor(10,java.util.concurrent.TimeUnit.SECONDS));
                    assertEquals(0,child.exitValue(),() -> diagnostics(folder));
                    assertEquals(winner.getExecutionToken(),asyncTaskMapper.selectById(task.getId()).getExecutionToken());
                    assertEquals(0,jdbcTemplate.queryForObject("SELECT count(*) FROM ab_outbox WHERE tenant_id=? AND event_id=?",
                            Integer.class,TENANT_ID,key));
                    assertTrue(publish(winner, () -> {
                        assertEquals(1,jdbcTemplate.update("""
                                UPDATE ab_export_task SET status='completed'
                                 WHERE tenant_id=? AND pid=? AND status='running' AND created_by=?
                                """, TENANT_ID,key,USER_ID));
                        outbox.write(java.util.Map.of("ref",key),key,TENANT_ID);
                    }));
                } else {
                    assertEquals(1,asyncTaskMapper.cancelActive(task.getId(),TENANT_ID,"running",seen.getExecutionToken()));
                    java.nio.file.Files.createFile(folder.resolve("exit"));
                    assertTrue(child.waitFor(10,java.util.concurrent.TimeUnit.SECONDS));
                    assertEquals(0,child.exitValue(),() -> diagnostics(folder));
                }
                assertEquals(replaced ? "completed" : "cancelled",asyncTaskMapper.selectById(task.getId()).getStatus());
                assertEquals(replaced ? "completed" : "running",jdbcTemplate.queryForObject(
                        "SELECT status FROM ab_export_task WHERE tenant_id=? AND pid=?",String.class,TENANT_ID,key));
                assertEquals(replaced ? 1 : 0,jdbcTemplate.queryForObject(
                        "SELECT count(*) FROM ab_outbox WHERE tenant_id=? AND command_code=?",Integer.class,TENANT_ID,key));
            } finally {
                if (child.isAlive()) child.destroyForcibly().waitFor();
                jdbcTemplate.update("DELETE FROM ab_export_task WHERE tenant_id=? AND pid=?",TENANT_ID,key);
                jdbcTemplate.update("DELETE FROM ab_outbox WHERE tenant_id=? AND command_code=?",TENANT_ID,key);
                asyncTaskMapper.deleteById(task.getId());
            }
        }
    }

    @Test void competingJvmDistinguishesRollbackFromCommittedButUnacknowledgedPublication(
            @org.junit.jupiter.api.io.TempDir java.nio.file.Path dir) throws Exception {
        for (String phase : java.util.List.of("before","after")) {
            var task = seedTask("lease-fixture");
            var folder = java.nio.file.Files.createDirectory(dir.resolve(phase));
            var child = launchClaimant(folder,task,phase);
            try {
                org.awaitility.Awaitility.await().atMost(java.time.Duration.ofSeconds(30))
                        .until(() -> !child.isAlive() || java.nio.file.Files.exists(folder.resolve("ready")));
                assertTrue(child.isAlive(),() -> diagnostics(folder));
                assertEquals("running",asyncTaskMapper.selectById(task.getId()).getStatus());
                assertEquals(0,jdbcTemplate.queryForObject("SELECT count(*) FROM ab_outbox WHERE tenant_id=? AND event_id=?",
                        Integer.class,TENANT_ID,task.getTaskCode()));
                assertThrows(org.springframework.dao.DataAccessException.class,() -> asyncTaskMapper.probeClaim(task.getId(),TENANT_ID));
                java.nio.file.Files.createFile(folder.resolve("exit"));
                assertTrue(child.waitFor(10,java.util.concurrent.TimeUnit.SECONDS));
                boolean committed = phase.equals("after");
                assertEquals(committed ? 72 : 71,child.exitValue(),() -> diagnostics(folder));
                var durable = asyncTaskMapper.selectById(task.getId());
                assertEquals(committed ? "completed" : "running",durable.getStatus());
                assertEquals(committed ? task.getTaskCode() : task.getTaskName(),durable.getTaskName());
                assertEquals(committed ? 1 : 0,jdbcTemplate.queryForObject("SELECT count(*) FROM ab_outbox WHERE tenant_id=? AND event_id=?",
                        Integer.class,TENANT_ID,task.getTaskCode()));
                assertEquals(0,asyncTaskMapper.claimPending(task.getId(),TENANT_ID,"blind-retry"));
                if (committed) {
                    assertEquals(0,asyncTaskMapper.replaceExpiredAttempt(durable,java.util.UUID.randomUUID().toString()));
                } else {
                    var winner = recoverConfirmedRollback(durable);
                    assertTrue(publish(winner, () -> {
                        assertEquals(1,jdbcTemplate.update("UPDATE ab_async_task SET task_name=? WHERE tenant_id=? AND id=?",
                                task.getTaskCode(),TENANT_ID,task.getId()));
                        assertEquals(1,jdbcTemplate.update("""
                                INSERT INTO ab_outbox(tenant_id,event_id,event_type,payload) VALUES(?,?,'fixture','{}')
                                """,TENANT_ID,task.getTaskCode()));
                    }));
                }
                assertEquals("completed",asyncTaskMapper.selectById(task.getId()).getStatus());
                assertEquals(1,jdbcTemplate.queryForObject("SELECT count(*) FROM ab_outbox WHERE tenant_id=? AND event_id=?",
                        Integer.class,TENANT_ID,task.getTaskCode()));
            } finally {
                if (child.isAlive()) child.destroyForcibly().waitFor();
                jdbcTemplate.update("DELETE FROM ab_outbox WHERE tenant_id=? AND event_id=?",TENANT_ID,task.getTaskCode());
                asyncTaskMapper.deleteById(task.getId());
            }
        }
    }

    private static String diagnostics(java.nio.file.Path folder) {
        try {
            return java.nio.file.Files.readString(folder.resolve("process.log"));
        } catch (java.io.IOException failure) {
            throw new java.io.UncheckedIOException(failure);
        }
    }
}
