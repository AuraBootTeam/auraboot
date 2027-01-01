package com.auraboot.framework.meta.service.impl;

import java.sql.SQLException;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.*;
import static com.auraboot.framework.meta.service.impl.CommandHandlerAsyncTaskExecutor.appendTerminal;

class CommandTerminalRetryTest {
    private RuntimeException failure(String state) {
        return new IllegalStateException(new SQLException("fixture", state));
    }

    @Test void startsFreshCheckpointsOnlyAfterRejectedAppends() {
        var begins = new AtomicInteger();
        var writes = new AtomicInteger();
        appendTerminal(work -> { begins.incrementAndGet(); work.run(); },
                () -> { if (writes.incrementAndGet() < 3) throw failure("40001"); });
        assertThat(begins.get()).isEqualTo(3);
        assertThat(writes.get()).isEqualTo(3);
    }

    @Test void boundsRetriesAndPreservesCause() {
        var count = new AtomicInteger();
        var original = failure("40001");
        assertThatThrownBy(() -> appendTerminal(Runnable::run, () -> {
            count.incrementAndGet();
            throw original;
        })).isSameAs(original);
        assertThat(count.get()).isEqualTo(3);
    }

    @Test void refusesOtherStates() {
        for (String state : new String[]{"08006", "23505", "40P01", "57014", "P0001"}) {
            var count = new AtomicInteger();
            var original = failure(state);
            assertThatThrownBy(() -> appendTerminal(Runnable::run, () -> {
                count.incrementAndGet();
                throw original;
            })).isSameAs(original);
            assertThat(count.get()).isOne();
        }
    }

    @Test void doesNotRetryFailedCommitRollbackOrAuthorization() {
        for (String phase : new String[]{"begin", "commit", "rollback"}) {
            var count = new AtomicInteger();
            var outer = failure("40001");
            assertThatThrownBy(() -> appendTerminal(work -> {
                count.incrementAndGet();
                if (phase.equals("begin")) throw outer;
                try { work.run(); } catch (RuntimeException rejected) { throw outer; }
                throw outer;
            }, () -> { if (phase.equals("rollback")) throw failure("40001"); })).isSameAs(outer);
            assertThat(count.get()).isOne();
        }
    }
}
