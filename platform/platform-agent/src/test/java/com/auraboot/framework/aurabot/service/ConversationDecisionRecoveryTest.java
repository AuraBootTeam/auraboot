package com.auraboot.framework.aurabot.service;

import com.auraboot.framework.agent.dto.AgentToolDefinition;
import com.auraboot.framework.agent.runtime.PendingToolExecutionLedger;
import com.auraboot.framework.agent.runtime.PendingToolExecutionRecord;
import com.auraboot.framework.agent.runtime.PendingToolSnapshot;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.permission.service.UserPermissionService;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;
import org.springframework.test.util.ReflectionTestUtils;

import java.time.Duration;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.entry;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class ConversationDecisionRecoveryTest {
    private final ConversationDecisionRecovery service = new ConversationDecisionRecovery();
    private final UserPermissionService permissions = mock(UserPermissionService.class);
    private final ChatSessionStore sessions = mock(ChatSessionStore.class);
    private final PendingToolExecutionLedger ledger = mock(PendingToolExecutionLedger.class);
    private final DynamicDataService data = mock(DynamicDataService.class);
    private final Map<String,String> index = new HashMap<>();
    private final PendingToolSnapshot pending = PendingToolSnapshot.builder()
            .tenantId(1L).userId(2L).humanMemberId(3L).conversationId(4L).channel("web")
            .idempotencyKey("execution").turnId("original").toolId("action").toolName("cmd_order")
            .input(Map.of("qty", 8)).apiKey("not-for-web").systemPrompt("private")
            .agentToolDefinitions(List.of(AgentToolDefinition.builder().toolType("dsl_command")
                    .name("cmd_order").requiredPermissions(Set.of("order.create")).build())).build();

    @BeforeEach
    @SuppressWarnings("unchecked")
    void setup() throws Exception {
        var redis = mock(StringRedisTemplate.class);
        ValueOperations<String,String> values = mock(ValueOperations.class);
        when(redis.opsForValue()).thenReturn(values);
        doAnswer(call -> index.put(call.getArgument(0), call.getArgument(1)))
                .when(values).set(anyString(), anyString(), any(Duration.class));
        when(values.get(anyString())).thenAnswer(call -> index.get(call.getArgument(0)));
        ReflectionTestUtils.setField(service,"redis",redis);
        ReflectionTestUtils.setField(service,"mapper",new ObjectMapper());
        ReflectionTestUtils.setField(service,"permissions",permissions);
        ReflectionTestUtils.setField(service,"sessions",sessions);
        ReflectionTestUtils.setField(service,"ledger",ledger);
        ReflectionTestUtils.setField(service,"data",data);
        service.index("rotated", pending);
    }

    @Test void scopesByAllFourIdentifiersAndDoesNotConsumeOrDiscloseTheSnapshot() {
        assertThat(service.read(9L,2L,3L,4L)).isEmpty();
        assertThat(service.read(1L,9L,3L,4L)).isEmpty();
        assertThat(service.read(1L,2L,9L,4L)).isEmpty();
        assertThat(service.read(1L,2L,3L,9L)).isEmpty();
        verifyNoInteractions(sessions,ledger);
        when(sessions.peekForOwner("rotated",1L,2L)).thenReturn(pending);
        assertThat(service.read(1L,2L,3L,4L)).containsOnly(entry("status","denied"));
        when(permissions.hasPermission(1L,2L,3L,"order.create")).thenReturn(true);
        assertThat(service.read(1L,2L,3L,4L)).containsEntry("pendingTurnId","rotated")
                .containsOnlyKeys("pendingTurnId","input","toolName","toolId","createdAt","status");
        assertThat(index.toString()).doesNotContain("not-for-web","private","qty");
        verify(sessions, never()).consumePendingForOwner(anyString(),anyLong(),anyLong());
        verifyNoInteractions(ledger);
    }

    @Test void neverReplaysAndRequiresProofAndCurrentRecordAccessForAReceipt() {
        assertThat(service.read(1L,2L,3L,4L)).isEmpty();
        when(ledger.lookup(1L,"execution")).thenReturn(PendingToolExecutionRecord.running("execution"));
        assertThat(service.read(1L,2L,3L,4L)).containsOnly(entry("status","unverified"));
        when(ledger.lookup(1L,"execution")).thenReturn(PendingToolExecutionRecord.succeeded("execution",
                Map.of("data", Map.of("recordPid","pid","order_inserted",1,"hidden","secret"))));
        assertThat(service.read(1L,2L,3L,4L)).isEmpty();
        verifyNoInteractions(data);
        when(permissions.hasPermission(1L,2L,3L,"model.order.read")).thenReturn(true);
        assertThat(service.read(1L,2L,3L,4L)).isEmpty();
        when(data.getById("order","pid")).thenReturn(Map.of("pid","pid"));
        assertThat(service.read(1L,2L,3L,4L)).containsEntry("status","created")
                .containsEntry("data",Map.of("recordPid","pid","order_inserted",1));
        verify(ledger,never()).claim(any());
    }
}
