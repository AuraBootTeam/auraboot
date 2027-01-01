package com.auraboot.framework.scheduler.service;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.integration.BaseIntegrationTest;
import com.auraboot.framework.scheduler.dto.ScheduledTaskCreateRequest;
import com.auraboot.framework.scheduler.entity.ScheduledTask;
import com.auraboot.framework.scheduler.mapper.ScheduledTaskMapper;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.dao.OptimisticLockingFailureException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.bean.override.mockito.MockitoBean;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.support.TransactionTemplate;

import java.time.Instant;
import java.util.UUID;
import java.util.concurrent.*;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

@Transactional(propagation = Propagation.NOT_SUPPORTED)
class SchedulerDefinitionPostgresIT extends BaseIntegrationTest {
    @Autowired ScheduledTaskService service;
    @Autowired ScheduledTaskMapper mapper;
    @Autowired JdbcTemplate db;
    @Autowired PlatformTransactionManager transactions;
    @MockitoBean SchedulerEngine engine;

    private ScheduledTaskCreateRequest request() {
        var request = new ScheduledTaskCreateRequest();
        request.setName("definition-" + UUID.randomUUID());
        request.setTaskType("one_time");
        request.setNextRunAt(Instant.parse("2040-01-01T12:00:00Z"));
        request.setHandlerBean("testDefinitionHandler");
        request.setParams("{\"test\":true}");
        return request;
    }

    private String history(String pid) {
        return db.queryForObject("""
                SELECT string_agg(operation || revision,',' ORDER BY revision)
                FROM ab_schedule_definition_change WHERE task_pid=?
                """,String.class,pid);
    }

    @Test void legacyMutationsCannotRebindClusterTasks() {
        String pid = UUID.randomUUID().toString().replace("-", "");
        db.update("""
                INSERT INTO ab_scheduled_task(pid,name,handler_bean,task_type,scheduler_type)
                VALUES (?,'owned','owned','interval','cluster')
                """,pid);
        try {
            assertThat(mapper.findByPid(pid)).isNull();
            MetaContext.runWithoutTenantFilter(() -> {
                assertThat(mapper.findByPid(pid).getSchedulerType()).isEqualTo("cluster");
                assertThat(mapper.bindExternal(pid,1,"executor")).isZero();
                assertThat(mapper.updateEnabled(pid,false,1)).isZero();
                assertThat(mapper.deleteDefinition(pid,1)).isZero();
                assertThat(mapper.currentLocal(pid,1)).isZero();
                assertThatThrownBy(() -> service.triggerManually(pid))
                        .isInstanceOf(IllegalStateException.class).hasMessageContaining("request ID");
                verifyNoInteractions(engine);
                return true;
            });
        } finally {
            db.update("DELETE FROM ab_scheduled_task WHERE pid=?",pid);
        }
    }

    @Test void rollbackDoesNotRegisterOrRetireAnySchedule() {
        var tx = new TransactionTemplate(transactions);
        String rolled = tx.execute(status -> {
            var task = service.create(request());
            assertThat(history(task.getPid())).isEqualTo("CREATE1");
            status.setRollbackOnly();
            return task.getPid();
        });
        assertThat(history(rolled)).isNull();
        assertThat(service.getByPid(rolled)).isNull();
        verifyNoInteractions(engine);
        String pid = service.create(request()).getPid();
        try {
            verify(engine,timeout(5000)).scheduleTask(argThat(t -> pid.equals(t.getPid()) && t.getDefinitionRevision()==1));
            clearInvocations(engine);
            tx.executeWithoutResult(status -> {
                service.update(pid,request());
                service.disable(pid,2L);
                service.delete(pid,3L);
                assertThat(history(pid)).isEqualTo("CREATE1,EDIT2,DISABLE3,DELETE4");
                verifyNoInteractions(engine);
                status.setRollbackOnly();
            });
            assertThat(history(pid)).isEqualTo("CREATE1");
            assertThat(mapper.currentLocal(pid,1)).isOne();
            verifyNoInteractions(engine);
        } finally {
            service.delete(pid);
            verify(engine,timeout(5000)).unscheduleTask(pid);
        }
    }

    @Test void staleWritesCannotEraseNewPlanOrReuseDeletedIdentity() {
        var request = request();
        String pid = service.create(request).getPid();
        verify(engine,timeout(5000)).scheduleTask(argThat(t -> pid.equals(t.getPid())));
        Instant next = request.getNextRunAt().plusSeconds(3600);
        request.setExpectedRevision(1L);
        request.setNextRunAt(next);
        var edited = service.update(pid,request);
        assertThat(edited.getDefinitionRevision()).isEqualTo(2L);
        assertThat(mapper.currentLocal(pid,1)).isZero();
        assertThat(mapper.recordCompletion(pid,1,Instant.now())).isZero();
        assertThat(mapper.recordCompletion(pid,2,Instant.parse("2026-01-02T00:00:00Z"))).isOne();
        assertThat(mapper.recordCompletion(pid,2,Instant.parse("2026-01-01T00:00:00Z"))).isZero();
        assertThat(service.getByPid(pid).getNextRunAt()).isEqualTo(next);
        assertThat(history(pid)).isEqualTo("CREATE1,EDIT2");
        assertThatThrownBy(()->service.update(pid,request)).isInstanceOf(OptimisticLockingFailureException.class);
        assertThatThrownBy(()->service.delete(pid,1L)).isInstanceOf(OptimisticLockingFailureException.class);
        service.disable(pid,2L);
        verify(engine,timeout(5000).atLeastOnce()).unscheduleTask(pid);
        assertThat(mapper.currentLocal(pid,3L)).isZero();
        assertThatThrownBy(()->service.triggerManually(pid)).isInstanceOf(IllegalStateException.class);
        service.enable(pid,3L);
        assertThat(mapper.currentLocal(pid,4L)).isOne();
        service.delete(pid,4L);
        assertThat(history(pid)).isEqualTo("CREATE1,EDIT2,DISABLE3,ENABLE4,DELETE5");
        assertThatThrownBy(()->db.update("""
                INSERT INTO ab_scheduled_task(pid,name,task_type,handler_bean)
                VALUES (?, ?, 'one_time','test')
                """,pid,request.getName())).isInstanceOf(DuplicateKeyException.class);
        assertThat(service.getByPid(pid)).isNull();
    }

    @Test void externalBindingChangesOwnerButOnlyCurrentReceiptCanMarkItSynced() {
        String pid = service.create(request()).getPid();
        try {
            assertThat(mapper.bindExternal(pid,1L,"app-a")).isOne();
            var external = service.getByPid(pid);
            assertThat(external.getDefinitionRevision()).isEqualTo(2L);
            assertThat(external.getExternalSyncStatus()).isEqualTo("pending");
            assertThat(mapper.currentLocal(pid,2L)).isZero();
            external.setExternalSyncStatus("synced");
            external.setExternalJobId("job-a");
            assertThat(mapper.recordExternalState(external)).isOne();
            assertThat(service.getByPid(pid).getDefinitionRevision()).isEqualTo(2L);
            assertThat(mapper.bindExternal(pid,2L,"app-b")).isOne();
            assertThat(mapper.recordExternalState(external)).isZero();
            assertThat(service.getByPid(pid).getExternalSyncStatus()).isEqualTo("pending");
            assertThat(history(pid)).isEqualTo("CREATE1,EDIT2,EDIT3");
        } finally { service.delete(pid); }
    }

    @Test void concurrentEditorsCannotBothCommitTheSameRevision() throws Exception {
        String pid = service.create(request()).getPid();
        var ready = new CyclicBarrier(2);
        Callable<Integer> edit = () -> {
            applyTestMetaContext();
            try {
                var current = mapper.findByPid(pid);
                current.setName(UUID.randomUUID().toString());
                ready.await(10,TimeUnit.SECONDS);
                return mapper.editDefinition(current);
            } finally { MetaContext.clear(); }
        };
        try (var pool = Executors.newFixedThreadPool(2)) {
            var left = pool.submit(edit);
            var right = pool.submit(edit);
            assertThat(left.get(15,TimeUnit.SECONDS)+right.get(15,TimeUnit.SECONDS)).isOne();
            assertThat(history(pid)).isEqualTo("CREATE1,EDIT2");
        } finally { service.delete(pid); }
    }

    @Test void concurrentSystemInitializationHonorsTombstone() throws Exception {
        var system = new ScheduledTask();
        String pid = UUID.randomUUID().toString().replace("-","");
        system.setPid(pid);
        system.setName(pid);
        system.setTaskType("interval");
        system.setIntervalMs(60000L);
        system.setHandlerBean("testDefinitionHandler");
        system.setHandlerMethod("execute");
        var ready = new CyclicBarrier(2);
        Callable<Integer> seed = () -> {
            ready.await(10,TimeUnit.SECONDS);
            return MetaContext.runWithoutTenantFilter(()->mapper.initializeSystemTask(system));
        };
        try (var pool = Executors.newFixedThreadPool(2)) {
            var left = pool.submit(seed);
            var right = pool.submit(seed);
            assertThat(left.get(15,TimeUnit.SECONDS)+right.get(15,TimeUnit.SECONDS)).isOne();
        }
        MetaContext.runWithoutTenantFilter(()->{
            assertThat(mapper.deleteDefinition(pid,1)).isOne();
            assertThat(mapper.initializeSystemTask(system)).isZero();
        });
        assertThat(history(pid)).isEqualTo("CREATE1,DELETE2");
    }
}
