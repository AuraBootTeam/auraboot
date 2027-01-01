package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.meta.entity.AsyncTask;
import com.auraboot.framework.meta.mapper.AsyncTaskMapper;
import org.apache.ibatis.mapping.Environment;
import org.apache.ibatis.session.Configuration;
import org.apache.ibatis.session.SqlSessionFactoryBuilder;
import org.mybatis.spring.SqlSessionTemplate;
import org.mybatis.spring.transaction.SpringManagedTransactionFactory;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.jdbc.datasource.DriverManagerDataSource;
import org.springframework.transaction.support.TransactionSynchronization;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Instant;
import java.util.UUID;

/** Disposable claimant. Death before/after commit is the test stimulus, never called inside the test worker. */
public final class AsyncAttemptProcess {
    private static void awaitObserver(Path dir) {
        try {
            Files.createFile(dir.resolve("ready"));
            long end = System.nanoTime()+java.time.Duration.ofSeconds(15).toNanos();
            while (!Files.exists(dir.resolve("exit"))) {
                if (System.nanoTime()>end) throw new IllegalStateException("Observer timeout");
                Thread.sleep(25);
            }
        } catch (java.io.IOException | InterruptedException failure) {
            throw new IllegalStateException(failure);
        }
    }

    public static void main(String[] args) throws Exception {
        var dir = Path.of(args[0]);
        var id = Long.valueOf(args[1]);
        var tenant = 991_000_001L;
        var taskCode = args[2];
        boolean committed = "after".equals(args[3]);
        var source = new DriverManagerDataSource(System.getenv("TEST_DATABASE_URL"),
                System.getenv("TEST_DATABASE_USERNAME"),System.getenv("TEST_DATABASE_PASSWORD"));
        var sql = new JdbcTemplate(source);
        if (!sql.queryForObject("SELECT current_database()",String.class).equals(System.getenv("TEST_EXPECTED_DATABASE"))
                || sql.queryForObject("SELECT count(*) FROM ab_async_task WHERE id=? AND tenant_id=? AND task_code=? AND task_type='lease-fixture'",
                Integer.class,id,tenant,taskCode)!=1) throw new IllegalStateException("Unexpected test database");
        var cfg = new Configuration(new Environment("fixture",new SpringManagedTransactionFactory(),source));
        cfg.addMapper(AsyncTaskMapper.class);
        var mapper = new SqlSessionTemplate(new SqlSessionFactoryBuilder().build(cfg)).getMapper(AsyncTaskMapper.class);
        String token = UUID.randomUUID().toString();
        if (mapper.claimPending(id,tenant,token)!=1) throw new IllegalStateException("Already claimed");
        var task = new AsyncTask();
        task.setId(id);
        task.setTenantId(tenant);
        task.setTaskCode(taskCode);
        task.setExecutionToken(token);
        task.setStatus("completed");
        task.setProgress(100);
        task.setRetryCount(0);
        task.setCreatedBy(991_000_002L);
        task.setCompletedAt(Instant.now());
        var completion = new AsyncTaskCompletionService(mapper);
        var claim = new AsyncTaskExecutionContext.Snapshot(id,taskCode,tenant,task.getCreatedBy(),token);
        try (var scope = AsyncTaskExecutionContext.enter(claim)) {
            var tx = new TransactionTemplate(new DataSourceTransactionManager(source));
            if ("suspended".equals(args[3]) || "cancelled".equals(args[3])) {
                awaitObserver(dir);
                boolean published = Boolean.TRUE.equals(tx.execute(state -> completion.complete(task, () -> {
                    sql.update("UPDATE ab_export_task SET status='failed' WHERE pid=? AND tenant_id=?", taskCode, tenant);
                    sql.update("INSERT INTO ab_outbox(tenant_id,event_id,event_type,payload) VALUES(?,?,'stale','{}')",
                            tenant,taskCode);
                    throw new AssertionError("Stale publication callback was entered");
                })));
                if (published || mapper.renewLease(id,tenant,token)!=0
                        || mapper.updateOwnedProgress(id,tenant,token,99,"late")!=0
                        || mapper.finishOwned(task)!=0) throw new AssertionError("Stale attempt retained authority");
                return;
            }
            tx.executeWithoutResult(state -> {
                if (!completion.complete(task, () -> {
                    if (sql.update("UPDATE ab_async_task SET task_name=? WHERE id=? AND tenant_id=?",taskCode,id,tenant)!=1
                            || sql.update("INSERT INTO ab_outbox(tenant_id,event_id,event_type,payload) VALUES(?,?,'fixture','{}')",
                            tenant,taskCode)!=1) throw new IllegalStateException("Partial fixture write");
                })) throw new IllegalStateException("Not owned");
                TransactionSynchronizationManager.registerSynchronization(new TransactionSynchronization() {
                    @Override public void beforeCommit(boolean readOnly) {
                        awaitObserver(dir);
                        if (!committed) Runtime.getRuntime().halt(71);
                    }
                    @Override public void afterCommit() { Runtime.getRuntime().halt(72); }
                });
            });
        }
        throw new IllegalStateException("Fault did not fire");
    }
}
