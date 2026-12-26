package com.auraboot.framework.agent.integration.im;

import com.auraboot.framework.agent.config.AgentProperties;
import com.auraboot.framework.agent.service.AgentDispatchHandler;
import com.auraboot.framework.agent.service.AgentRuntimeDataService;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.im.event.ImMessageSentEvent;
import com.auraboot.framework.im.model.ImMessage;
import com.auraboot.framework.im.pubsub.ImMessageBroadcaster;
import com.auraboot.framework.im.service.ImMessageService;
import com.auraboot.framework.permission.constants.MetaPermission;
import com.auraboot.framework.permission.service.HumanActorContext;
import com.auraboot.framework.permission.service.UserPermissionService;
import org.apache.ibatis.datasource.unpooled.UnpooledDataSource;
import org.junit.jupiter.api.*;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;

import java.time.Instant;
import java.util.List;
import java.util.UUID;
import java.util.function.Supplier;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;

/** Real PostgreSQL ownership, receipt locking and rollback, with isolated permission and IM ports. */
class ImRunControlsIT {
    private final long tenant = UUID.randomUUID().getMostSignificantBits() & Long.MAX_VALUE;
    private final UserPermissionService permissions = mock(UserPermissionService.class);
    private final AgentRuntimeDataService runs = mock(AgentRuntimeDataService.class);
    private final ImMessageService messages = mock(ImMessageService.class);
    private final ImMessageBroadcaster push = mock(ImMessageBroadcaster.class);
    private JdbcTemplate db;
    private ImRunControls controls;
    private long conversation;
    private long message;
    private final String command = "/run pause fixture";

    @BeforeEach void setup() {
        var ds = new UnpooledDataSource("org.postgresql.Driver", System.getenv("TEST_DATABASE_URL"),
                System.getenv("TEST_DATABASE_USERNAME"), System.getenv("TEST_DATABASE_PASSWORD"));
        db = new JdbcTemplate(ds);
        conversation = db.queryForObject("""
                INSERT INTO ab_im_conversation(tenant_id,owner_id,type) VALUES (?,91,'bot') RETURNING id
                """, Long.class, tenant);
        db.update("INSERT INTO ab_im_conversation_member(tenant_id,conversation_id,member_id) VALUES (?,?,91)",tenant,conversation);
        message = db.queryForObject("""
                INSERT INTO ab_im_message(tenant_id,conversation_id,seq,sender_id,sender_type,message_type,content)
                VALUES (?,?,1,91,'human','text',?) RETURNING id
                """, Long.class,tenant,conversation,command);
        MetaContext.setContext(tenant,91L,"actor","fixture");
        MetaContext.setMemberId(99L);
        var actors = mock(HumanActorContext.class);
        when(actors.call(eq(tenant),eq(91L),isNull(),eq(99L),any())).thenAnswer(call ->
                call.getArgument(4, Supplier.class).get());
        var properties = mock(AgentProperties.class);
        when(properties.isEnabled()).thenReturn(true);
        controls = new ImRunControls(actors,permissions,properties,runs,mock(AgentDispatchHandler.class),
                messages,push,db,new DataSourceTransactionManager(ds));
    }

    @AfterEach void clear() { MetaContext.clear(); }

    private void receive(String content) {
        controls.onMessage(new ImMessageSentEvent(this,conversation,tenant,91L,"human",content,List.of(),message,"bot",1L));
    }

    @ParameterizedTest
    @ValueSource(strings={"shared","recalled","forwarded","group","mismatch","inactive","foreign","mention"})
    void rejectsIneligibleMessagesBeforePermissionCheck(String reason) {
        switch (reason) {
            case "shared" -> db.update("INSERT INTO ab_im_conversation_member(tenant_id,conversation_id,member_id) VALUES (?,?,92)",tenant,conversation);
            case "recalled" -> db.update("UPDATE ab_im_message SET recalled=true WHERE id=?",message);
            case "forwarded" -> db.update("UPDATE ab_im_message SET forwarded_from_id=1 WHERE id=?",message);
            case "group" -> db.update("UPDATE ab_im_conversation SET type='group' WHERE id=?",conversation);
            case "inactive" -> db.update("DELETE FROM ab_im_conversation_member WHERE tenant_id=? AND conversation_id=?",tenant,conversation);
            case "foreign" -> MetaContext.setContext(tenant+1,91L,"actor","fixture");
            case "mention" -> db.update("UPDATE ab_im_message SET mentions='[\"ai\"]' WHERE id=?",message);
        }
        receive("mismatch".equals(reason) ? "/run resume fixture" : command);
        verifyNoInteractions(permissions,runs,messages,push);
    }

    @Test void missingManagementPermissionDoesNotMutateRun() {
        receive(command);
        verify(permissions).hasPermission(tenant,91L,99L,MetaPermission.ACP_RUNTIME_MANAGE);
        verifyNoInteractions(runs,push);
        verify(messages).sendSystemMessage(eq(conversation),eq(tenant),eq("text"),contains("未受理"),isNull(),anyString());
    }

    @Test void missingReceiptRollsBackMutationAndReplayedEventDoesNotReapply() {
        when(permissions.hasPermission(tenant,91L,99L,MetaPermission.ACP_RUNTIME_MANAGE)).thenReturn(true);
        when(runs.requestPause(tenant,91L,"fixture")).thenAnswer(call -> {
            db.update("UPDATE ab_im_conversation SET max_seq=17 WHERE id=?",conversation);
            return true;
        });
        var reply = new ImMessage();
        reply.setId(10L);
        reply.setSenderType("system");
        reply.setSenderId(0L);
        reply.setSeq(2L);
        reply.setConversationId(conversation);
        reply.setContent("accepted");
        reply.setMessageType("text");
        reply.setCreatedAt(Instant.now());
        when(messages.sendSystemMessage(eq(conversation),eq(tenant),eq("text"),anyString(),isNull(),anyString()))
                .thenReturn(null).thenAnswer(call -> {
                    db.update("""
                            INSERT INTO ab_im_message(tenant_id,conversation_id,seq,sender_id,sender_type,client_msg_id)
                            VALUES (?,?,2,0,'system',?)
                            """,tenant,conversation,call.getArgument(5,String.class));
                    return reply;
                });
        receive(command);
        assertThat(db.queryForObject("SELECT coalesce(max_seq,0) FROM ab_im_conversation WHERE id=?",Long.class,conversation)).isZero();
        verifyNoInteractions(push);
        receive(command);
        receive(command);
        assertThat(db.queryForObject("SELECT max_seq FROM ab_im_conversation WHERE id=?",Long.class,conversation)).isEqualTo(17);
        verify(runs,times(2)).requestPause(tenant,91L,"fixture");
        verify(push).publishToTenantUser(anyLong(),eq(91L),any());
    }
}
