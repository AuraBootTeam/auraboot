package com.auraboot.framework.integration;

import com.auraboot.framework.meta.mapper.OutboxEventMapper;
import java.sql.Connection;
import java.sql.DriverManager;
import java.util.HashMap;
import java.util.Map;
import org.apache.ibatis.session.Configuration;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;

import static org.junit.jupiter.api.Assertions.assertEquals;

/** Exercise both mapper statements on private temporary relations with the migrated column types. */
@EnabledIfEnvironmentVariable(named = "RETURN_DELIVERY_NATIVE", matches = "true")
class ReturnDeliveryPostgresIT {
    @Test
    void quarantineIsEventAndTenantScopedAndDoesNotImplyApplication() throws Exception {
        try (var db = DriverManager.getConnection(System.getenv("TEST_DATABASE_URL"),
                System.getenv("TEST_DATABASE_USERNAME"), System.getenv("TEST_DATABASE_PASSWORD"))) {
            db.setAutoCommit(false);
            try (var stmt = db.createStatement()) {
                for (String table : new String[]{"ab_outbox", "ab_integration_dead_letter", "ab_integration_receipt"}) {
                    stmt.execute("CREATE TEMP TABLE " + table + " ON COMMIT DROP AS SELECT * FROM public." + table + " WITH NO DATA");
                }
                stmt.execute("""
                        INSERT INTO pg_temp.ab_outbox(id,tenant_id,event_id,subject,event_type,event_source,
                            event_sequence,status,replay_count,payload)
                        SELECT n, CASE WHEN n = 6 THEN 8 ELSE 7 END, 'e'||n, 'inv_material_return/r'||n,
                            'inventory.production_material.returned.v1','inventory',1,'failed',1,
                            jsonb_build_object('materialReturnId','r'||n,'eventId','e'||n,
                                'warehouseId',CASE WHEN n = 5 THEN 'other' ELSE 'wh' END)
                        FROM generate_series(1,6) n
                        """);
                stmt.execute("""
                        INSERT INTO pg_temp.ab_integration_dead_letter(outbox_id,tenant_id,event_id,status)
                        VALUES (1,7,'e1','quarantined'), (2,8,'e2','quarantined'),
                               (3,7,'other','quarantined'), (4,7,'e4','open')
                        """);
                var config = new Configuration();
                config.addMapper(OutboxEventMapper.class);
                var args = new HashMap<String,Object>(Map.of("tenantId", 7L, "warehouseId", "wh"));
                var expected = Map.of("e1","quarantined", "e2","failed", "e3","failed", "e4","failed");
                assertEquals(expected, query(db, config, args, true));
                for (var row : expected.entrySet()) {
                    args.put("returnId", "r" + row.getKey().substring(1));
                    args.put("eventId", row.getKey());
                    args.put("version", 1);
                    assertEquals(Map.of(row.getKey(), row.getValue()), query(db, config, args, true));
                    assertEquals(Map.of(row.getKey(), row.getValue()), query(db, config, args, false));
                }
                stmt.execute("""
                        INSERT INTO pg_temp.ab_integration_receipt(tenant_id,event_id,consumer_code,status,applied_at)
                        VALUES (7,'e4','manufacturing.material-return-receipt.v1','applied',now())
                        """);
                args.put("returnId", "r4");
                assertEquals(Map.of(), query(db, config, args, true));
            } finally {
                db.rollback();
            }
        }
    }

    private Map<String,String> query(Connection db, Configuration config, Map<String,Object> args,
                                     boolean queue) throws Exception {
        String name = queue ? "pendingReturnDeliveries" : "readProductionReturnReceipt";
        var bound = config.getMappedStatement(OutboxEventMapper.class.getName() + "." + name).getBoundSql(args);
        var result = new HashMap<String,String>();
        try (var stmt = db.prepareStatement(bound.getSql())) {
            int index = 1;
            for (var mapping : bound.getParameterMappings()) stmt.setObject(index++, args.get(mapping.getProperty()));
            try (var rows = stmt.executeQuery()) {
                while (rows.next()) {
                    String event = queue ? rows.getString("event_id") : (String) args.get("eventId");
                    result.put(event, rows.getString(queue ? "status" : "transport_state"));
                }
            }
        }
        return result;
    }
}
