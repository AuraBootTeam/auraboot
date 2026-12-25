package com.auraboot.framework.integration;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.plugin.extension.integration.ManufacturingDeliveryRecovery;
import lombok.RequiredArgsConstructor;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** Narrow command capability. The operator API remains tenant-admin only. */
@Service
@RequiredArgsConstructor
public class ManufacturingDeliveryRecoveryService implements ManufacturingDeliveryRecovery {
    private static final String ORDER = "mfg_work_order_pcba_execution";
    private final JdbcTemplate jdbc;
    private final ReliableIntegrationOperatorService operator;

    // Replay is event-wide. Never manufacture a new envelope or reset a consumer receipt.
    static final String ELIGIBLE = """
            SELECT o.id FROM ab_outbox o
            JOIN ab_integration_dead_letter d ON d.tenant_id=o.tenant_id AND d.outbox_id=o.id
              AND d.event_id=o.event_id AND d.event_type=o.event_type AND d.status='open'
            WHERE o.tenant_id=? AND o.event_id=? AND o.payload->>'workOrderPid'=?
              AND o.event_source='pcba-manufacturing' AND o.event_sequence=1
              AND o.payload->>'tenantId'=o.tenant_id::text AND o.payload->>'eventId'=o.event_id
              AND o.payload->>'eventType'=o.event_type AND o.status='failed' AND o.replay_count=?
              AND ((o.event_type='manufacturing.finished-output.completed.v1'
                    AND o.subject='mfg_work_order_output/' || NULLIF(o.payload->>'sourcePid','')
                    AND ? IN ('inventory.finished-output-intake.v1','oi.production-conversion-cost.v1'))
                OR (o.event_type='manufacturing.work-order.reservation.released.v1'
                    AND o.subject='mfg_work_order_pcba_execution/' || (o.payload->>'workOrderPid')
                    AND ?='inventory.work-order-reservation-release.v1'))
              AND NOT EXISTS (SELECT 1 FROM ab_integration_receipt r WHERE r.tenant_id=o.tenant_id
                    AND r.event_id=o.event_id AND r.consumer_code=? AND r.status='applied')
              AND NOT EXISTS (SELECT 1 FROM ab_outbox n WHERE n.tenant_id=o.tenant_id
                    AND n.subject=o.subject AND n.event_type=o.event_type AND n.event_sequence>o.event_sequence)
            FOR UPDATE OF o
            """;

    @Override
    @Transactional(propagation = Propagation.MANDATORY)
    public int replay(String orderPid, String eventId, String receiver, int expectedReplayCount, String reason) {
        Long tenant = MetaContext.getCurrentTenantId();
        String actor = MetaContext.getCurrentUserPid();
        if (tenant == null || tenant <= 0 || actor == null || actor.isBlank()
                || !MetaContext.isRootAuthorizedCommand()
                || !(ORDER + ":replay_receipt").equals(MetaContext.getAuthorizedCommandCode())
                || orderPid == null || !orderPid.equals(MetaContext.getCommandPermitTargetFor(ORDER))) {
            throw new AccessDeniedException("Production order recovery requires a bound command");
        }
        String consumer = switch (receiver) {
            case "inventory_intake" -> "inventory.finished-output-intake.v1";
            case "conversion_cost" -> "oi.production-conversion-cost.v1";
            case "reservation_release" -> "inventory.work-order-reservation-release.v1";
            default -> throw new IllegalArgumentException("Unsupported receiver");
        };
        if (jdbc.queryForList(ELIGIBLE, tenant, eventId, orderPid, expectedReplayCount,
                consumer, consumer, consumer).size() != 1) {
            throw new IllegalStateException("Delivery unavailable for recovery");
        }
        return operator.replay(tenant, eventId, actor, reason, expectedReplayCount).replayCount();
    }
}
