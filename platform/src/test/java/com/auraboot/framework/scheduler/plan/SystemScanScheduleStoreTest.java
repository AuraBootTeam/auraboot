package com.auraboot.framework.scheduler.plan;

import com.auraboot.framework.scheduler.plan.SystemScanScheduleStore.Fence;
import com.auraboot.framework.scheduler.plan.SystemScanScheduleStore.Scan;
import com.auraboot.framework.scheduler.plan.SystemScanScheduleStore.Target;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.dao.DataAccessException;
import org.springframework.transaction.TransactionSystemException;

import javax.sql.DataSource;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.contains;
import static org.mockito.Mockito.*;

class SystemScanScheduleStoreTest {
    private final Connection writer = mock(Connection.class);
    private final PreparedStatement definition = mock(PreparedStatement.class);
    private final Fence fence = mock(Fence.class);
    private final Target poll = new Target(Scan.POLL, 2);
    private SystemScanScheduleStore store;

    @BeforeEach void setup() throws SQLException {
        var db = mock(DataSource.class);
        when(db.getConnection()).thenReturn(writer);
        when(writer.getAutoCommit()).thenReturn(true);
        when(writer.getTransactionIsolation()).thenReturn(Connection.TRANSACTION_READ_COMMITTED);
        when(writer.createStatement()).thenReturn(mock(Statement.class));
        when(writer.prepareStatement(contains("FROM ab_scheduled_task"))).thenReturn(definition);
        store = new SystemScanScheduleStore(db, UUID.randomUUID(), fence);
    }

    @Test void contendedPollReturnsOnlyAfterRollback() throws SQLException {
        when(definition.executeQuery()).thenThrow(new SQLException("busy", "55P03"));
        assertThat(store.tick(poll)).isEmpty();
        verify(writer).prepareStatement(contains("NOWAIT"));
        verify(writer).rollback();
        verify(writer, never()).commit();
        verify(writer).close();
        verifyNoInteractions(fence);
    }

    @Test void rollbackFailureCannotLookLikeAnEmptyPoll() throws SQLException {
        when(definition.executeQuery()).thenThrow(new SQLException("busy", "55P03"));
        doThrow(new SQLException("disconnected", "08006")).when(writer).rollback();
        assertThatThrownBy(() -> store.tick(poll)).isInstanceOf(TransactionSystemException.class)
                .hasRootCauseMessage("disconnected");
        verify(writer, never()).commit();
        verifyNoInteractions(fence);
    }

    @Test void unrelatedSqlStatePropagates() throws SQLException {
        when(definition.executeQuery()).thenThrow(new SQLException("denied", "42501"));
        assertThatThrownBy(() -> store.tick(poll)).isInstanceOf(DataAccessException.class)
                .hasRootCauseMessage("denied");
        verify(writer).rollback();
        verifyNoInteractions(fence);
    }
}
