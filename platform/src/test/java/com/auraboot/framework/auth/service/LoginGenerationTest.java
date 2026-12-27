package com.auraboot.framework.auth.service;

import com.auraboot.framework.user.mapper.UserMapper.LoginRow;
import org.junit.jupiter.api.Test;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.RowMapper;
import java.sql.ResultSet;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.function.Supplier;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

class LoginGenerationTest {
    @Test
    void sharesOnlyAccountDataAndChecksEachSessionAndRevision() throws Exception {
        var rs = mock(ResultSet.class);
        when(rs.getObject(6, Long.class)).thenReturn(1L, 2L, null, 1L, 1L);
        when(rs.getObject(7, Boolean.class)).thenReturn(false, true, null, false, false);
        var service = new LoginGeneration(mock(JdbcTemplate.class,
                call -> call.getArgument(1, RowMapper.class).mapRow(rs, 0)));
        var count = new AtomicInteger();
        Supplier<LoginRow> loader = () -> new LoginRow(42L, "u", "user", null, null, null,
                true, true, true, true, count.incrementAndGet(), 9L, "active", null, 1L, false, null, 3L);
        assertThat(service.read("u", 8L, "a", loader).row().securityVersion()).isOne();
        var revoked = service.read("u", 8L, "b", loader).row();
        assertThat(revoked.sessionId()).isEqualTo(2L);
        assertThat(revoked.revoked()).isTrue();
        assertThat(service.read("u", 8L, "missing", loader).row().sessionId()).isNull();
        when(rs.getLong(2)).thenReturn(1L);
        assertThat(service.read("u", 8L, "a", loader).row().securityVersion()).isEqualTo(2);
        assertThat(service.read("u", 9L, "a", loader).row().securityVersion()).isEqualTo(3);
        assertThat(service.read("u", 9L, null, loader).stamp()).isNull();
    }
}
