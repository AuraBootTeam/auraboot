package com.auraboot.framework.integration;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.service.DataPermissionEngine;
import com.auraboot.framework.notification.service.NotificationDeliveryPlanResolver.Plan;
import com.auraboot.framework.notification.service.impl.StrictInAppDeliveryWriter;
import com.auraboot.framework.permission.engine.model.PermissionResult;
import com.auraboot.framework.permission.service.PermissionFacade;
import com.auraboot.framework.plugin.extension.BackgroundDataAccessor;
import com.auraboot.framework.plugin.extension.DataPage;
import com.auraboot.framework.plugin.extension.DataPageQuery;
import com.auraboot.framework.plugin.extension.IdentityDirectoryAccessor;
import com.auraboot.framework.plugin.extension.IdentityDirectoryAccessor.TenantUserIdentity;
import com.auraboot.framework.plugin.extension.IdentityDirectoryAccessor.UserIdentity;
import com.auraboot.framework.plugin.extension.integration.IntegrationEventEnvelope;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import java.time.Instant;
import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class ReelRecallAssignmentConsumerTest {
    private static final String TRAIL = "inv_reel_recall_event";
    private static final String WAREHOUSE = "inv_warehouse";
    private static final String REEL = "inv_handling_unit";
    private static final Instant TIME = Instant.parse("2026-12-17T11:30:00Z");
    private static final Map<String, Object> WAREHOUSE_RECORD = Map.of("pid", "warehouse");
    private static final Map<String, Object> REEL_RECORD = Map.of(
            "pid", "reel", "inv_hu_type", "reel", "inv_hu_code", "TEST-REEL");

    private final BackgroundDataAccessor records = mock(BackgroundDataAccessor.class);
    private final IdentityDirectoryAccessor identities = mock(IdentityDirectoryAccessor.class);
    private final PermissionFacade permissions = mock(PermissionFacade.class);
    private final DataPermissionEngine rowPermissions = mock(DataPermissionEngine.class);
    private final StrictInAppDeliveryWriter writer = mock(StrictInAppDeliveryWriter.class);
    private final ReelRecallAssignmentConsumer consumer = new ReelRecallAssignmentConsumer(records,
            mock(InventoryOwnerModelAuthority.class), identities, permissions, rowPermissions, writer);

    @BeforeEach
    void setup() {
        MetaContext.setContext(1L, 0L, "integration-runtime", "integration-runtime");
        when(records.getById(1, TRAIL, "assignment")).thenReturn(Map.of(
                "pid", "assignment", "inv_tc_action", "assign", "inv_tc_task_pid", "reel",
                "inv_tc_occurred_at", TIME, "inv_tc_claim_version", 3, "inv_tc_to_operator", "new-operator",
                "inv_tc_from_operator", "previous-operator", "inv_tc_reel_recall_member", "member",
                "inv_tc_reel_recall_warehouse", "warehouse"));
        latest("assignment");
        when(identities.findEnabledTenantMembership(1L, "new-operator")).thenReturn(
                new TenantUserIdentity(new UserIdentity(14L, "new-operator", "new", "New operator"), "member", 15L));
        when(records.getById(1, WAREHOUSE, "warehouse")).thenReturn(WAREHOUSE_RECORD);
        when(records.getById(1, REEL, "reel")).thenReturn(REEL_RECORD);
        when(permissions.canOperate(15L, WAREHOUSE, "read", WAREHOUSE_RECORD)).thenReturn(PermissionResult.allow(List.of()));
        when(permissions.canOperate(15L, REEL, "read", REEL_RECORD)).thenReturn(PermissionResult.allow(List.of()));
        when(rowPermissions.canAccessRecord(1L, WAREHOUSE, 14L, WAREHOUSE_RECORD)).thenAnswer(call -> {
            assertEquals(15L, MetaContext.getCurrentMemberId());
            return true;
        });
        when(rowPermissions.canAccessRecord(1L, REEL, 14L, REEL_RECORD)).thenReturn(true);
    }

    @AfterEach void clear() { MetaContext.clear(); }

    @Test
    void notifiesOnlyTheCurrentAssigneeWithTheOriginalReelLink() {
        consumer.consume(event(1, Map.of()));
        var captured = ArgumentCaptor.forClass(Plan.class);
        verify(writer).persist(captured.capture());
        Plan plan = captured.getValue();
        assertEquals("new-operator", plan.recipientUserPid());
        assertEquals(REEL, plan.sourceType());
        assertEquals("reel", plan.sourceId());
        assertEquals("卷盘召回任务已转派给你", plan.title());
        assertTrue(plan.content().contains("TEST-REEL"));
        assertEquals("integration-runtime", MetaContext.getCurrentUserPid());
    }

    @Test
    void supersededAssignmentSkipsDeliveryBeforeResolvingTheFormerRecipient() {
        latest("later-event");
        consumer.consume(event(1, Map.of()));
        verifyNoInteractions(writer, identities);
    }

    @Test
    void oldMembershipCannotReceiveTheNotificationUnderANewMembership() {
        when(identities.findEnabledTenantMembership(1L, "new-operator")).thenReturn(
                new TenantUserIdentity(new UserIdentity(14L, "new-operator", "new", "New operator"), "replacement", 15L));
        consumer.consume(event(1, Map.of()));
        verifyNoInteractions(writer);
    }

    @Test
    void deniesDeliveryWhenTheAssigneeCannotReadTheSourceWarehouse() {
        doReturn(false).when(rowPermissions).canAccessRecord(1L, WAREHOUSE, 14L, WAREHOUSE_RECORD);
        consumer.consume(event(1, Map.of()));
        verifyNoInteractions(writer);
        assertEquals("integration-runtime", MetaContext.getCurrentUserPid());
    }

    @Test
    void rejectsForeignTenantAndEnvelopeRecipientClaims() {
        assertThrows(SecurityException.class, () -> consumer.consume(event(2, Map.of())));
        assertThrows(SecurityException.class, () -> consumer.consume(event(1, Map.of("recipient", "attacker"))));
        verifyNoInteractions(writer, records);
    }

    private void latest(String trailId) {
        when(records.queryPage(1, TRAIL, new DataPageQuery(Map.of("inv_tc_task_pid", "reel"), Map.of(),
                List.of(new DataPageQuery.Sort("inv_tc_claim_version", true)), 1, 1)))
                .thenReturn(new DataPage(List.of(Map.of("pid", trailId)), 1, 1, 1));
    }

    private static IntegrationEventEnvelope event(long tenant, Map<String, Object> payload) {
        String id = "inv-reel-recall-assigned:assignment";
        return new IntegrationEventEnvelope("1.0", id, "inventory.reel-recall.assigned.v1",
                "com.auraboot.inventory", "assignment", TIME, tenant, id, null, "inv-reel-recall:reel", 3,
                payload, Map.of());
    }
}
