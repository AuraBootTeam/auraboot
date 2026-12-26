package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.lock.DistributedLock;
import static org.mockito.Mockito.*;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.junit.jupiter.api.Test;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import static org.junit.jupiter.api.Assertions.*;

class RequestAdmissionTest {
    @Test
    void tenantScopeIgnoresPayloadAndSeparatesGroupsAndTenants() {
        var lock = mock(DistributedLock.class);
        var gate = new RequestAdmission("suggest=@tenant:stock,receive=@tenant:stock,check=@tenant:billing", 250, lock);
        gate.call("suggest", 1L, null, () -> true);
        gate.call("receive", 1L, Map.of("@tenant:stock", "spoof", "pid", "B"), () -> true);
        gate.call("suggest", 2L, Map.of(), () -> true);
        gate.call("check", 1L, Map.of(), () -> true);
        var keys = org.mockito.ArgumentCaptor.forClass(String.class);
        verify(lock, times(4)).tryLock(keys.capture(), anyLong(), eq(TimeUnit.NANOSECONDS));
        var lanes = keys.getAllValues();
        assertEquals(lanes.get(0), lanes.get(1));
        assertNotEquals(lanes.get(0), lanes.get(2));
        assertNotEquals(lanes.get(0), lanes.get(3));
        assertThrows(IllegalArgumentException.class, () -> new RequestAdmission("suggest=@tenant|pid", 250));
    }

    @Test
    void sharedLaneSpansCommandsAndReleasesOnlyOnAcquisitionEvenWhenBusinessFails() {
        var lock = mock(DistributedLock.class);
        when(lock.tryLock(anyString(), longThat(n -> n > 0 && n <= 250_000_000), eq(TimeUnit.NANOSECONDS)))
                .thenReturn(true, false);
        var first = new RequestAdmission("claim=task", 250, lock);
        var second = new RequestAdmission("release=pid", 250, lock);
        assertThrows(IllegalStateException.class, () -> first.call("claim", 1L, Map.of("task", " A "), () -> {
            throw new IllegalStateException();
        }));
        assertEquals("fallback", second.call("release", 1L, Map.of("pid", "A"), () -> "fallback"));
        var key = org.mockito.ArgumentCaptor.forClass(String.class);
        verify(lock).unlock(key.capture());
        verify(lock, times(2)).tryLock(eq(key.getValue()), anyLong(), eq(TimeUnit.NANOSECONDS));
        verifyNoMoreInteractions(lock);
    }

    @Test
    void sameTaskWaitsAcrossCommandsButOtherTenantsAndTasksProceed() throws Exception {
        var gate = new RequestAdmission("claim=task|pid,release=task|pid", 2000);
        var entered = new CountDownLatch(1);
        var started = new CountDownLatch(1);
        var resume = new CountDownLatch(1);
        try (var pool = Executors.newFixedThreadPool(3)) {
            var first = pool.submit(() -> gate.call("claim", 1L, Map.of("task", "A"), () -> {
                entered.countDown();
                try { return resume.await(3, TimeUnit.SECONDS); }
                catch (InterruptedException ex) { throw new AssertionError(ex); }
            }));
            assertTrue(entered.await(2, TimeUnit.SECONDS));
            var next = pool.submit(() -> {
                started.countDown();
                return gate.call("release", 1L, Map.of("pid", "A"), () -> true);
            });
            assertTrue(started.await(1, TimeUnit.SECONDS));
            assertTrue(pool.submit(() -> gate.call("claim", 2L, Map.of("task", "A"), () -> true))
                    .get(1, TimeUnit.SECONDS));
            assertTrue(gate.call("claim", 1L, Map.of("task", "B"), () -> true));
            assertFalse(next.isDone());
            resume.countDown();
            assertTrue(first.get());
            assertTrue(next.get());
        }
    }

    @Test
    void invalidConfigurationAndFailureDoNotChangeBusinessResults() {
        assertThrows(IllegalArgumentException.class, () -> new RequestAdmission("a=k,a=k", 100));
        assertThrows(IllegalArgumentException.class, () -> new RequestAdmission("a=", 100));
        var gate = new RequestAdmission("a=k", 1);
        assertFalse(gate.enabled("b"));
        assertThrows(IllegalStateException.class, () -> gate.call("a", 1L, Map.of("k", "A"), () -> {
            throw new IllegalStateException();
        }));
        assertEquals("ok", gate.call("a", 1L, Map.of("k", "A"), () -> "ok"));
        TransactionSynchronizationManager.setActualTransactionActive(true);
        try {
            assertEquals("nested", gate.call("a", 1L, Map.of("k", "A"), () -> "nested"));
        } finally {
            TransactionSynchronizationManager.setActualTransactionActive(false);
        }
    }
}
