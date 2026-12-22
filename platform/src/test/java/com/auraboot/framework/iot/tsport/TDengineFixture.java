package com.auraboot.framework.iot.tsport;

import static org.awaitility.Awaitility.await;
import static org.junit.jupiter.api.Assumptions.assumeTrue;

import com.auraboot.framework.iot.tsport.impl.TDengineTimeSeriesPort;
import com.zaxxer.hikari.HikariConfig;
import com.zaxxer.hikari.HikariDataSource;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.time.Duration;
import java.util.UUID;
import org.testcontainers.containers.GenericContainer;

/**
 * One disposable database per suite. Set IOT_TDENGINE_IT_PORT to the REST port
 * of a local test server, or enable the suite's Testcontainers switch.
 */
public final class TDengineFixture implements AutoCloseable {
    private final String database = "iot_it_" + UUID.randomUUID().toString().replace("-", "");
    private GenericContainer<?> container;
    private HikariDataSource pool;
    private String adminUrl;
    private boolean created;

    public TDengineTimeSeriesPort start(String containerSwitch) throws SQLException {
        String localPort = System.getenv("IOT_TDENGINE_IT_PORT");
        boolean local = localPort != null && !localPort.isBlank();
        assumeTrue(local || Boolean.parseBoolean(System.getenv(containerSwitch)),
                "Set IOT_TDENGINE_IT_PORT or " + containerSwitch + "=true");

        String host = "127.0.0.1";
        int port;
        if (local) {
            port = Integer.parseInt(localPort);
            if (port < 1 || port > 65535) {
                throw new IllegalArgumentException("Invalid IOT_TDENGINE_IT_PORT");
            }
        } else {
            container = new GenericContainer<>("tdengine/tdengine:3.3.4.3").withExposedPorts(6041);
            container.start();
            host = container.getHost();
            port = container.getMappedPort(6041);
        }

        adminUrl = "jdbc:TAOS-RS://" + host + ":" + port + "/";
        // taosAdapter can accept sockets before the server accepts SQL.
        await().atMost(Duration.ofSeconds(60)).pollInterval(Duration.ofMillis(500))
                .ignoreExceptionsInstanceOf(SQLException.class)
                .until(() -> execute("SELECT SERVER_VERSION()"));
        execute("CREATE DATABASE " + database + " PRECISION 'ms'");
        created = true;

        // USE is connection-local. Bind every physical connection to our own database.
        HikariConfig config = new HikariConfig();
        // In taos-jdbcdriver 3.10, batchfetch=true switches to WebSocket (server >= 3.3.6).
        // Keep the pinned 3.3.4.3 server on the REST transport used by the readiness check.
        config.setJdbcUrl(adminUrl + database);
        config.setUsername("root");
        config.setPassword("taosdata");
        config.setMaximumPoolSize(4);
        pool = new HikariDataSource(config);
        var store = new TDengineTimeSeriesPort(pool);
        store.ensureSuperTable();
        return store;
    }

    private boolean execute(String sql) throws SQLException {
        try (var connection = DriverManager.getConnection(adminUrl, "root", "taosdata");
                var statement = connection.createStatement()) {
            return statement.execute(sql);
        }
    }

    @Override
    public void close() throws SQLException {
        try {
            if (pool != null) pool.close();
            if (created) execute("DROP DATABASE " + database);
        } finally {
            if (container != null) container.stop();
        }
    }
}
