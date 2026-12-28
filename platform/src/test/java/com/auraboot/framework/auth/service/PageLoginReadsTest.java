package com.auraboot.framework.auth.service;

import com.auraboot.framework.user.mapper.UserMapper.LoginRow;
import org.junit.jupiter.api.Test;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicInteger;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.mock;

class PageLoginReadsTest {
    private final PageLoginReads.Key subject = new PageLoginReads.Key("actor", 1L, "session");

    @Test void enrollmentClosesBeforeTheDatabaseSnapshotAndOtherScopesCannotJoin() throws Exception {
        var entered = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var count = new AtomicInteger();
        var reads = new PageLoginReads<LoginRow>(() -> {
            if (count.incrementAndGet() != 1) return;
            entered.countDown();
            try {
                if (!release.await(5, TimeUnit.SECONDS)) throw new AssertionError("collection timeout");
            } catch (InterruptedException e) {
                throw new AssertionError(e);
            }
        });
        var active = mock(LoginRow.class);
        var revoked = mock(LoginRow.class);
        reads.begin(subject);
        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            var leader = pool.submit(() -> reads.read(subject, () -> {
                assertThat(reads.read(subject, () -> revoked)).isSameAs(revoked);
                return active;
            }));
            assertThat(entered.await(5, TimeUnit.SECONDS)).isTrue();
            for (var other : java.util.List.of(new PageLoginReads.Key("actor", 2L, "session"),
                    new PageLoginReads.Key("other", 1L, "session"), new PageLoginReads.Key("actor", 1L, "other"))) {
                reads.begin(other);
                assertThat(reads.read(other, () -> revoked)).isSameAs(revoked);
            }
            var follower = new FutureTask<>(() -> reads.read(subject, () -> revoked));
            var thread = Thread.ofPlatform().daemon().start(follower);
            try {
                long deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(3);
                while (thread.getState() != Thread.State.WAITING && !follower.isDone() && System.nanoTime() < deadline)
                    Thread.sleep(1);
                assertThat(thread.getState()).isEqualTo(Thread.State.WAITING);
            } finally {
                release.countDown();
            }
            assertThat(leader.get(5, TimeUnit.SECONDS)).isSameAs(active);
            assertThat(follower.get(5, TimeUnit.SECONDS)).isSameAs(active);
            assertThat(reads.read(subject, () -> revoked)).isSameAs(revoked);
        }
    }

    @Test void failuresAreNeverReusedAndUnmarkedRequestsDoNotWait() {
        var collected = new AtomicInteger();
        var reads = new PageLoginReads<LoginRow>(collected::incrementAndGet);
        reads.read(subject, () -> null);
        assertThat(collected).hasValue(0);
        reads.begin(subject);
        assertThatThrownBy(() -> reads.read(subject, () -> { throw new IllegalStateException(); }))
                .isInstanceOf(IllegalStateException.class);
        assertThat(reads.read(subject, () -> null)).isNull();
        assertThat(collected).hasValue(2);
    }
}
