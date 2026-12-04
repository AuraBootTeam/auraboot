package com.auraboot.framework.notification.wechat.official;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.auth.dao.entity.AuthIdentity;
import com.auraboot.framework.notification.entity.NotificationSendLog;
import com.auraboot.framework.notification.mapper.NotificationSendLogMapper;
import com.auraboot.framework.notification.service.NotificationDeliveryPlanResolver;
import com.auraboot.framework.notification.service.NotificationDeliveryPlanResolver.Plan;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.SimpleTransactionStatus;
import org.springframework.transaction.support.TransactionSynchronizationManager;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class WechatOfficialDeliveryTest {
    private static final String CHANNEL = "wechat_official";
    private static final String REF = "ns1.fixture";
    private static final String PAGE = "pages/notification-entry/index?kind=quote&id=quote-a";
    private final WechatOfficialNotificationProperties properties = new WechatOfficialNotificationProperties();
    private final WechatOfficialIdentity identities = mock(WechatOfficialIdentity.class);
    private final WechatOfficialClient client = mock(WechatOfficialClient.class);
    private final NotificationSendLogMapper ledger = mock(NotificationSendLogMapper.class);
    private final PlatformTransactionManager transactions = mock(PlatformTransactionManager.class);
    private final Plan plan = new Plan(1L, REF, "user-a", "source-hash", "quote", "notice-a",
            Instant.parse("2026-12-04T05:30:00Z"), "New inquiry", "Awaiting quote", PAGE, Map.of("number", "RFQ-123"));
    private Optional<Plan> live = Optional.of(plan);
    private WechatOfficialDelivery delivery;

    @BeforeEach
    void setup() {
        properties.setEnabled(true);
        properties.setTenantId(1);
        properties.setNotBefore(Instant.EPOCH);
        properties.setAppId("wx0000000000000001");
        properties.setMiniAppId("wx0000000000000002");
        properties.setRoutes(Map.of("quote", new WechatOfficialNotificationProperties.Route("approved-template",
                Map.of("character_string1", "number", "time2", "occurredAt"))));
        AuthIdentity identity = new AuthIdentity();
        identity.setPid("official-a");
        identity.setOpenid("official-openid");
        identity.setUnionid("verified-union");
        when(identities.find(1L, "user-a")).thenReturn(Optional.of(identity));
        when(transactions.getTransaction(any())).thenReturn(new SimpleTransactionStatus());
        NotificationDeliveryPlanResolver resolver = (tenant, ref) ->
                tenant == 1 && REF.equals(ref) ? live : Optional.empty();
        delivery = new WechatOfficialDelivery(properties, identities, client, ledger, List.of(resolver), transactions);
        MetaContext.setContext(1L, 1L, "operator", "operator");
        TransactionSynchronizationManager.setActualTransactionActive(true);
    }

    @AfterEach
    void cleanup() {
        TransactionSynchronizationManager.clear();
        MetaContext.clear();
    }

    @Test
    void twoEnqueuesUseOneDurableIntentAndNeverCallWechatInTheSourceTransaction() {
        NotificationSendLog row = queue();
        assertThat(row.getChannel()).isEqualTo(CHANNEL);
        assertThat(row.getRecipient()).isEqualTo("user-a");
        assertThat(row.getRequestSnapshot()).contains("RFQ-123", "2026-12-04 13:30:00", PAGE)
                .doesNotContain("official-openid", "verified-union");
        when(ledger.findChannelIntent(1L, row.getDeliveryKey(), CHANNEL)).thenReturn(row);
        assertThat(delivery.enqueue(plan)).isTrue();
        verify(ledger).insertDurableIntent(any());
        verifyNoInteractions(client);
    }

    @Test
    void dispatchUsesTheBoundOpenIdAndStopsWhenTheCurrentSourceIsGone() {
        var row = queue();
        prepareDispatch(row);
        when(client.follower("official-openid")).thenReturn(new WechatOfficialClient.Follower(true, "verified-union"));
        when(client.send(eq("official-openid"), eq("approved-template"), eq(PAGE), anyString(), anyMap()))
                .thenReturn(new WechatOfficialClient.Result("accepted", 0L, null));
        delivery.dispatch();
        verify(client).send(eq("official-openid"), eq("approved-template"), eq(PAGE),
                eq(row.getDeliveryKey().substring(0, 48)), eq(Map.of("character_string1", "RFQ-123", "time2", "2026-12-04 13:30:00")));
        verify(ledger).finishChannelIntent(eq(1L), eq(row.getDeliveryKey()), eq(row.getRequestHash()), anyString(),
                eq("accepted"), eq(0L), isNull(), eq(CHANNEL));

        clearInvocations(client);
        live = Optional.empty();
        delivery.dispatch();
        verifyNoInteractions(client);
        verify(ledger).finishChannelIntent(eq(1L), eq(row.getDeliveryKey()), eq(row.getRequestHash()), anyString(),
                eq("not_attempted"), isNull(), eq("WECHAT_OFFICIAL_SOURCE_UNAVAILABLE"), eq(CHANNEL));
    }

    @Test
    void unmatchedAccountAndAnUnfollowedRecipientCannotSend() {
        when(identities.find(1L, "user-a")).thenReturn(Optional.empty());
        assertThat(delivery.enqueue(plan)).isFalse();
        verify(ledger, never()).insertDurableIntent(any());
        verifyNoInteractions(client);
    }

    @Test
    void providerFollowerIdentityMustStillMatchBeforeAnySend() {
        var row = queue();
        prepareDispatch(row);
        when(client.follower("official-openid")).thenReturn(new WechatOfficialClient.Follower(true, "different-union"));
        delivery.dispatch();
        verify(client, never()).send(any(), any(), any(), any(), any());
        verify(ledger).finishChannelIntent(eq(1L), eq(row.getDeliveryKey()), eq(row.getRequestHash()), anyString(),
                eq("not_attempted"), isNull(), eq("WECHAT_OFFICIAL_FOLLOWER_UNVERIFIED"), eq(CHANNEL));
    }

    @Test
    void transientFollowerLookupNeverClaimsAnAttemptAndAContendedClaimNeverSends() {
        var row = queue();
        prepareDispatch(row);
        when(client.follower("official-openid")).thenThrow(new IllegalStateException("unavailable"));
        delivery.dispatch();
        verify(ledger, never()).claimChannelIntent(anyLong(), anyString(), anyString(), anyString(), anyString());
        doReturn(new WechatOfficialClient.Follower(true, "verified-union")).when(client).follower("official-openid");
        doReturn(0).when(ledger).claimChannelIntent(eq(1L), eq(row.getDeliveryKey()), eq(row.getRequestHash()), anyString(), eq(CHANNEL));
        delivery.dispatch();
        verify(client, never()).send(any(), any(), any(), any(), any());
    }

    @Test
    void preCutoverSourcesCannotBeSentThroughTheNewChannel() {
        properties.setNotBefore(plan.occurredAt().plusSeconds(1));
        assertThat(delivery.enqueue(plan)).isTrue();
        verifyNoInteractions(ledger, identities, client);
    }

    private NotificationSendLog queue() {
        assertThat(delivery.enqueue(plan)).isTrue();
        var row = ArgumentCaptor.forClass(NotificationSendLog.class);
        verify(ledger).insertDurableIntent(row.capture());
        return row.getValue();
    }

    private void prepareDispatch(NotificationSendLog row) {
        TransactionSynchronizationManager.setActualTransactionActive(false);
        when(ledger.dueChannelIntents(1L, 20, CHANNEL)).thenReturn(List.of(row.getDeliveryKey()));
        when(ledger.findChannelIntent(1L, row.getDeliveryKey(), CHANNEL)).thenReturn(row);
        when(ledger.claimChannelIntent(eq(1L), eq(row.getDeliveryKey()), eq(row.getRequestHash()), anyString(), eq(CHANNEL)))
                .thenReturn(1);
        when(ledger.finishChannelIntent(eq(1L), eq(row.getDeliveryKey()), eq(row.getRequestHash()), anyString(),
                anyString(), nullable(Long.class), nullable(String.class), eq(CHANNEL))).thenReturn(1);
    }
}
