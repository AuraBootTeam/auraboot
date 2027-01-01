package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.entity.AsyncTask;
import com.auraboot.framework.meta.mapper.AsyncTaskMapper;
import com.auraboot.framework.meta.service.AsyncTaskExecutor;
import com.auraboot.framework.meta.service.AsyncTaskResult;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import javax.sql.DataSource;
import java.io.IOException;
import java.sql.SQLException;
import java.util.concurrent.CompletableFuture;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class ClaimedExportRunnerTest {
    private static final String INPUT = "{\"exportTaskPid\":\"export\",\"resumeOnRestart\":true}";
    private final AsyncTaskExecutionContext.Snapshot claim =
            new AsyncTaskExecutionContext.Snapshot(12L, "code", 2L, 3L, "token");
    private final JdbcTemplate db = mock(JdbcTemplate.class);
    private final AsyncTaskMapper tasks = mock(AsyncTaskMapper.class);
    private final DomainExportTaskService service = mock(DomainExportTaskService.class);
    private final AsyncTaskCompletionService completion = mock(AsyncTaskCompletionService.class);
    private final ObjectMapper json = new ObjectMapper();
    private final ClaimedExportRunner runner = new ClaimedExportRunner(db, tasks, json, service, completion);
    private final Runnable action = mock(Runnable.class);
    private final AsyncTaskResult result = AsyncTaskResult.ok(json.createObjectNode().put("exportTaskPid", "export"))
            .withTransactionalCompletion(action);
    private boolean stopped;
    private int published;
    private ClaimedExportRunner.Generator retained;

    private class Host implements ClaimedExportRunner.Host {
        public boolean generationStopped() { return stopped; }
        public AsyncTaskResult generate(ClaimedExportRunner.Generator generator) throws IOException {
            retained = generator;
            return generator.generate("registry");
        }
        public boolean publish(AsyncTask task, Runnable callback, AsyncTaskCompletionService proxy) throws SQLException {
            published++;
            stopped = true;
            assertSame(claim, AsyncTaskExecutionContext.require());
            assertSame(action, callback);
            assertSame(completion, proxy);
            assertEquals(claim.taskId(), task.getId());
            assertEquals(claim.taskCode(), task.getTaskCode());
            assertEquals(claim.tenantId(), task.getTenantId());
            assertEquals(claim.createdBy(), task.getCreatedBy());
            assertEquals(claim.token(), task.getExecutionToken());
            assertEquals("domain-export", task.getTaskType());
            assertEquals("completed", task.getStatus());
            assertEquals(100, task.getProgress());
            assertEquals(result.getData(), task.getResultData());
            return true;
        }
    }

    private Boolean live() {
        return db.queryForObject(contains("lease_until>clock_timestamp()"), eq(Boolean.class), eq(2L), eq(12L),
                eq("code"), eq(3L), eq("token"), eq(INPUT));
    }

    @BeforeEach void setup() throws Exception {
        MetaContext.setContext(2L, 3L, "actor", "name");
        when(db.getDataSource()).thenReturn(mock(DataSource.class));
        when(live()).thenReturn(true);
        when(tasks.updateOwnedProgress(12L, 2L, "token", 99, "working")).thenReturn(1);
        when(service.executeReviewed(eq(json.readTree(INPUT)), any(), eq("registry"))).thenAnswer(call -> {
            assertSame(claim, AsyncTaskExecutionContext.require());
            call.<AsyncTaskExecutor.ProgressCallback>getArgument(1).report(100, "working");
            return result;
        });
    }

    @AfterEach void cleaned() {
        MetaContext.clear();
        assertFalse(AsyncTaskExecutionContext.isActive());
        verifyNoInteractions(action, completion);
    }

    @Test void handsOffOnlyOnce() throws Exception {
        assertTrue(runner.execute(claim, INPUT, new Host()));
        assertEquals(1, published);
        assertThrows(IllegalStateException.class, () -> retained.generate("registry"));
        verify(tasks).updateOwnedProgress(12L, 2L, "token", 99, "working");
    }

    @Test void rejectsEarlyLeaseLossAndChangedInput() {
        when(live()).thenReturn(false);
        assertThrows(AccessDeniedException.class, () -> runner.execute(claim, INPUT, new Host()));
        assertThrows(AccessDeniedException.class, () -> runner.execute(claim, INPUT + " ", new Host()));
        verifyNoInteractions(service, tasks);
    }

    @Test void checksAgainAfterRegistryRead() {
        when(live()).thenReturn(true, false);
        assertThrows(AccessDeniedException.class, () -> runner.execute(claim, INPUT, new Host()));
        verifyNoInteractions(service);
    }

    @Test void checksAgainAfterUpload() {
        when(live()).thenReturn(true, true, false);
        assertThrows(AccessDeniedException.class, () -> runner.execute(claim, INPUT, new Host()));
        assertEquals(0, published);
    }

    @Test void zeroProgressUpdateStopsAttempt() {
        when(tasks.updateOwnedProgress(12L, 2L, "token", 99, "working")).thenReturn(0);
        assertThrows(IllegalStateException.class, () -> runner.execute(claim, INPUT, new Host()));
        assertEquals(0, published);
    }

    @Test void refusesStoppedHost() {
        stopped = true;
        assertThrows(AccessDeniedException.class, () -> runner.execute(claim, INPUT, new Host()));
        verifyNoInteractions(service, tasks);
    }

    @Test void rejectsForeignThreadAndReentry() throws Exception {
        assertTrue(runner.execute(claim, INPUT, new Host() {
            @Override public AsyncTaskResult generate(ClaimedExportRunner.Generator generator) throws IOException {
                CompletableFuture.runAsync(() -> assertThrows(IllegalStateException.class,
                        () -> generator.generate("registry"))).join();
                assertThrows(IllegalStateException.class, () -> runner.execute(claim, INPUT, this));
                var generated = super.generate(generator);
                assertThrows(IllegalStateException.class, () -> generator.generate("registry"));
                return generated;
            }
        }));
    }

    @Test void refusesSubstitutedAction() {
        assertThrows(IllegalStateException.class, () -> runner.execute(claim, INPUT, new Host() {
            @Override public AsyncTaskResult generate(ClaimedExportRunner.Generator generator) throws IOException {
                return super.generate(generator).withTransactionalCompletion(() -> {});
            }
        }));
        assertEquals(0, published);
    }

    @Test void refusesWrongActorOrTenant() {
        MetaContext.setContext(2L, 4L, "other", "name");
        assertThrows(AccessDeniedException.class, () -> runner.execute(claim, INPUT, new Host()));
        MetaContext.setContext(4L, 3L, "actor", "name");
        assertThrows(AccessDeniedException.class, () -> runner.execute(claim, INPUT, new Host()));
        verifyNoInteractions(service, tasks);
    }

    @Test void refusesAmbientTransaction() {
        TransactionSynchronizationManager.initSynchronization();
        try {
            assertThrows(IllegalStateException.class, () -> runner.execute(claim, INPUT, new Host()));
        } finally {
            TransactionSynchronizationManager.clearSynchronization();
        }
        verifyNoInteractions(service);
    }

    @Test void uncertainPublicationIsNeverRetried() {
        var failure = new SQLException("unknown");
        assertSame(failure, assertThrows(SQLException.class, () -> runner.execute(claim, INPUT, new Host() {
            @Override public boolean publish(AsyncTask task, Runnable callback, AsyncTaskCompletionService proxy)
                    throws SQLException {
                super.publish(task, callback, proxy);
                throw failure;
            }
        })));
        assertEquals(1, published);
    }
}
