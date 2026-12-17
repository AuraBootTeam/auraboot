package com.auraboot.framework.integration;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.service.DataPermissionEngine;
import com.auraboot.framework.notification.service.NotificationDeliveryPlanResolver.Plan;
import com.auraboot.framework.notification.service.impl.StrictInAppDeliveryWriter;
import com.auraboot.framework.permission.service.PermissionFacade;
import com.auraboot.framework.plugin.extension.BackgroundDataAccessor;
import com.auraboot.framework.plugin.extension.DataPageQuery;
import com.auraboot.framework.plugin.extension.IdentityDirectoryAccessor;
import com.auraboot.framework.plugin.extension.IdentityDirectoryAccessor.TenantUserIdentity;
import com.auraboot.framework.plugin.extension.integration.IntegrationEventEnvelope;
import com.auraboot.framework.plugin.extension.integration.ReliableEventConsumerExtension;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Component;

import java.time.Instant;
import java.time.LocalDateTime;
import java.time.OffsetDateTime;
import java.time.ZoneOffset;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.regex.Pattern;

/** Delivers one in-app notification for a current Inventory reel assignment. */
@Component
@RequiredArgsConstructor
public final class ReelRecallAssignmentConsumer implements ReliableEventConsumerExtension, HostSerializableEventConsumer {
    private static final String EVENT_TYPE = "inventory.reel-recall.assigned.v1";
    private static final String TRAIL = "inv_reel_recall_event";
    private static final String WAREHOUSE = "inv_warehouse";
    private static final String REEL = "inv_handling_unit";
    private static final Pattern PID = Pattern.compile("[A-Za-z0-9_-]{1,64}");

    private final BackgroundDataAccessor records;
    private final InventoryOwnerModelAuthority modelAuthority;
    private final IdentityDirectoryAccessor identities;
    private final PermissionFacade permissions;
    private final DataPermissionEngine rowPermissions;
    private final StrictInAppDeliveryWriter notifications;

    @Override public String consumerCode() { return "core.inventory.reel-recall.in-app.v1"; }
    @Override public Set<String> subscribedEventTypes() { return Set.of(EVENT_TYPE); }
    @Override public boolean requiresSerializableTransaction(IntegrationEventEnvelope event) {
        return EVENT_TYPE.equals(event.eventType());
    }

    @Override
    public void consume(IntegrationEventEnvelope event) {
        long tenant = event.tenantId();
        String trailId = pid(event.subject());
        if (!EVENT_TYPE.equals(event.eventType()) || !Objects.equals(MetaContext.getCurrentTenantId(), tenant)
                || !"com.auraboot.inventory".equals(event.source()) || !event.payload().isEmpty()
                || !event.headers().isEmpty()) throw invalidSource();

        modelAuthority.resolve(tenant, TRAIL, false);
        var assignment = records.getById(tenant, TRAIL, trailId);
        if (assignment == null || !"assign".equals(assignment.get("inv_tc_action"))) throw invalidSource();
        String reelId = pid(assignment.get("inv_tc_task_pid"));
        String eventId = "inv-reel-recall-assigned:" + trailId;
        if (!new IntegrationEventEnvelope(IntegrationEventEnvelope.VERSION_1, eventId, EVENT_TYPE,
                "com.auraboot.inventory", trailId, instant(assignment.get("inv_tc_occurred_at")), tenant,
                eventId, null, "inv-reel-recall:" + reelId, version(assignment), Map.of(), Map.of()).equals(event)) {
            throw invalidSource();
        }

        var latest = records.queryPage(tenant, TRAIL, new DataPageQuery(Map.of("inv_tc_task_pid", reelId),
                Map.of(), List.of(new DataPageQuery.Sort("inv_tc_claim_version", true)), 1, 1)).records();
        if (latest.isEmpty() || !trailId.equals(latest.getFirst().get("pid"))) return;

        String userPid = pid(assignment.get("inv_tc_to_operator"));
        var recipient = identities.findEnabledTenantMembership(tenant, userPid);
        if (recipient == null || recipient.user().id() == null || !userPid.equals(recipient.user().pid())
                || recipient.memberId() == null || recipient.memberPid() == null
                || !recipient.memberPid().equals(assignment.get("inv_tc_reel_recall_member"))) {
            return;
        }

        modelAuthority.resolve(tenant, WAREHOUSE, false);
        modelAuthority.resolve(tenant, REEL, false);
        var warehouse = records.getById(tenant, WAREHOUSE, pid(assignment.get("inv_tc_reel_recall_warehouse")));
        var reel = records.getById(tenant, REEL, reelId);
        if (warehouse == null || reel == null || !"reel".equals(reel.get("inv_hu_type"))) return;
        if (!canRead(tenant, recipient, warehouse, reel)) return;

        boolean reassigned = assignment.get("inv_tc_from_operator") != null;
        String title = reassigned ? "卷盘召回任务已转派给你" : "你有新的卷盘召回任务";
        String content = "请查看卷盘 " + reel.get("inv_hu_code") + " 的召回任务。";
        notifications.persist(new Plan(tenant, eventId, userPid, EVENT_TYPE, REEL, reelId,
                event.occurredAt(), title, content));
    }

    private boolean canRead(long tenant, TenantUserIdentity recipient,
                            Map<String, Object> warehouse, Map<String, Object> reel) {
        var prior = MetaContext.snapshot();
        try {
            var user = recipient.user();
            MetaContext.setContext(tenant, user.id(), user.pid(), user.username());
            MetaContext.setMemberId(recipient.memberId());
            return canRead(tenant, recipient, WAREHOUSE, warehouse)
                    && canRead(tenant, recipient, REEL, reel);
        } finally {
            MetaContext.restore(prior);
        }
    }

    private boolean canRead(long tenant, TenantUserIdentity recipient, String model, Map<String, Object> record) {
        var check = permissions.canOperate(recipient.memberId(), model, "read", record);
        return check != null && check.granted() && rowPermissions.canAccessRecord(tenant, model, recipient.user().id(), record);
    }

    private static String pid(Object value) {
        if (value instanceof String text && PID.matcher(text).matches()) return text;
        throw invalidSource();
    }

    private static long version(Map<String, Object> assignment) {
        if (assignment.get("inv_tc_claim_version") instanceof Number n && n.longValue() > 0) return n.longValue();
        throw invalidSource();
    }

    private static Instant instant(Object value) {
        if (value instanceof Instant timestamp) return timestamp;
        if (value instanceof OffsetDateTime timestamp) return timestamp.toInstant();
        if (value instanceof LocalDateTime timestamp) return timestamp.toInstant(ZoneOffset.UTC);
        if (value instanceof java.util.Date timestamp) return timestamp.toInstant();
        if (value instanceof String timestamp) return Instant.parse(timestamp);
        throw invalidSource();
    }

    private static SecurityException invalidSource() {
        return new SecurityException("Reel recall delivery does not match a committed assignment");
    }
}
