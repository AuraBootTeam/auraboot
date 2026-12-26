package com.auraboot.framework.agent.integration.im;

import com.auraboot.framework.agent.config.AgentProperties;
import com.auraboot.framework.agent.service.AgentDispatchHandler;
import com.auraboot.framework.agent.service.AgentRuntimeDataService;
import com.auraboot.framework.agent.service.RunProgress;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.common.util.UniqueIdGenerator;
import com.auraboot.framework.im.dto.WsFrame;
import com.auraboot.framework.im.event.ImMessageSentEvent;
import com.auraboot.framework.im.model.ImConstants;
import com.auraboot.framework.im.model.ImMessage;
import com.auraboot.framework.im.pubsub.ImMessageBroadcaster;
import com.auraboot.framework.im.service.ImMessageService;
import com.auraboot.framework.permission.constants.MetaPermission;
import com.auraboot.framework.permission.service.HumanActorContext;
import com.auraboot.framework.permission.service.UserPermissionService;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.context.event.EventListener;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.stereotype.Service;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.util.Map;
import java.util.regex.Pattern;

/** Explicit text commands in the owner's single-member bot inbox. No chat or model dispatch. */
@Service
@Slf4j
@RequiredArgsConstructor
public class ImRunControls {
    private static final String DENIED = "操作未受理，请核对运行编号、状态和权限。";
    private static final String HELP = "请输入 /run progress 编号、/run pause 编号、/run instruction 编号 补充内容 或 /run resume 编号。";
    private static final Pattern COMMAND = Pattern.compile(
            "/run[ \\t]+(progress|pause|instruction|resume)[ \\t]+([A-Za-z0-9_-]{1,26})(?:[ \\t]+(.+))?", Pattern.DOTALL);

    private final HumanActorContext actors;
    private final UserPermissionService permissions;
    private final AgentProperties properties;
    private final AgentRuntimeDataService runs;
    private final AgentDispatchHandler dispatcher;
    private final ImMessageService messages;
    private final ImMessageBroadcaster broadcaster;
    private final JdbcTemplate jdbc;
    private final PlatformTransactionManager transactions;

    record Response(ImMessage message, Runnable dispatch) {}

    @EventListener
    public void onMessage(ImMessageSentEvent event) {
        if (!ImConstants.TYPE_BOT.equals(event.getConversationType())
                || !ImConstants.SENDER_TYPE_HUMAN.equals(event.getSenderType())
                || event.getContent() == null || !event.getContent().startsWith("/run ")
                || !MetaContext.exists() || event.getSenderId() == null || event.getTenantId() == null
                || !event.getSenderId().equals(MetaContext.getCurrentUserId())
                || !event.getTenantId().equals(MetaContext.getCurrentTenantId())) return;
        try {
            actors.call(event.getTenantId(), event.getSenderId(), null, MetaContext.getCurrentMemberId(), () -> {
                // Both IM transports publish after sendMessage returns. Never dispatch before the
                // receipt and the matching mutation have committed together.
                var tx = new TransactionTemplate(transactions);
                tx.setPropagationBehavior(TransactionTemplate.PROPAGATION_REQUIRES_NEW);
                Response response = tx.execute(status -> handle(event));
                if (response != null) {
                    if (response.dispatch() != null) response.dispatch().run();
                    publish(event.getTenantId(), event.getSenderId(), response.message());
                }
                return null;
            });
        } catch (RuntimeException e) {
            // A saved inbound message must not be reported as an unsuccessful send.
            log.warn("IM run control unavailable for message {} ({})", event.getMessageId(), e.getClass().getSimpleName());
        }
    }

    private Response handle(ImMessageSentEvent event) {
        long tenant = event.getTenantId();
        long user = event.getSenderId();
        long conversation = event.getConversationId();
        // Do not trust a replayed request body. Lock the stored inbound row and its private
        // conversation before checking the receipt in a fresh READ COMMITTED statement.
        var text = jdbc.queryForList("""
                SELECT m.content FROM ab_im_message m JOIN ab_im_conversation c
                  ON c.id=m.conversation_id AND c.tenant_id=m.tenant_id
                WHERE c.tenant_id=? AND c.id=? AND c.owner_id=? AND c.type='bot'
                  AND m.id=? AND m.sender_id=? AND m.sender_type='human' AND m.message_type='text'
                  AND NOT m.recalled AND m.forwarded_from_id IS NULL AND m.reply_to_id IS NULL
                  AND coalesce(m.mentions,'[]'::jsonb)='[]'::jsonb
                  AND EXISTS (SELECT 1 FROM ab_im_conversation_member a WHERE a.tenant_id=c.tenant_id
                    AND a.conversation_id=c.id AND a.member_type='human' AND a.member_id=c.owner_id)
                  AND NOT EXISTS (SELECT 1 FROM ab_im_conversation_member a WHERE a.tenant_id=c.tenant_id
                    AND a.conversation_id=c.id AND (a.member_type<>'human' OR a.member_id<>c.owner_id))
                FOR UPDATE OF m,c
                """, String.class, tenant, conversation, user, event.getMessageId(), user);
        if (text.size() != 1 || !event.getContent().equals(text.getFirst())) return null;
        String receipt = "run-control-" + event.getMessageId();
        if (Boolean.TRUE.equals(jdbc.queryForObject("""
                SELECT EXISTS (SELECT 1 FROM ab_im_message
                    WHERE tenant_id=? AND conversation_id=? AND client_msg_id=?)
                """, Boolean.class, tenant, conversation, receipt))) return null;
        var command = COMMAND.matcher(text.getFirst().strip());
        String reply = HELP;
        Runnable dispatch = null;
        if (command.matches() && "instruction".equals(command.group(1)) == (command.group(3) != null)) {
            String pid = command.group(2);
            String operation = command.group(1);
            reply = DENIED;
            if ("progress".equals(operation)) {
                reply = runs.progress(tenant, user, pid).map(ImRunControls::describe).orElse(DENIED);
            } else if (properties.isEnabled() && permissions.hasPermission(tenant, user,
                    MetaContext.getCurrentMemberId(), MetaPermission.ACP_RUNTIME_MANAGE)) {
                switch (operation) {
                    case "pause" -> {
                        if (runs.requestPause(tenant, user, pid)) reply = "已申请在步骤结束后暂停，请查询进度确认。";
                    }
                    case "instruction" -> {
                        String note = command.group(3).strip();
                        if (runs.amendPausedStep(tenant, user, pid, note)) reply = "指令已保存，恢复后生效。";
                    }
                    case "resume" -> {
                        String claim = UniqueIdGenerator.generate();
                        if (runs.claimPausedRun(tenant, user, pid, claim)) {
                            var source = runs.findRun(tenant, pid).getFirst();
                            dispatch = () -> {
                                try {
                                    dispatcher.dispatchClaimedResume(tenant, (String)source.get("task_id"),
                                            (String)source.get("agent_id"), pid, claim);
                                } catch (RuntimeException failure) {
                                    runs.releasePausedRun(tenant, user, pid, claim);
                                    throw failure;
                                }
                            };
                            reply = "已受理恢复请求，请查询进度确认。";
                        }
                    }
                }
            }
        }
        ImMessage saved = messages.sendSystemMessage(conversation, tenant, "text", reply, null, receipt);
        if (saved == null || saved.getId() == null || !"system".equals(saved.getSenderType()))
            throw new IllegalStateException("Missing IM control receipt");
        return new Response(saved, dispatch);
    }

    private static String describe(RunProgress run) {
        String state = switch (run.state()) {
            case RUNNING -> run.pauseRequested() ? "等待暂停" : "执行中";
            case QUEUED -> "排队中";
            case WAITING_USER -> "已暂停，等待补充指令";
            case WAITING_APPROVAL -> "等待审批";
            case COMPLETED -> "已完成";
            case PARTIAL -> "部分完成，请先核对已有成果";
            case BUDGET_EXCEEDED -> "已达到预算上限";
            case FAILED -> "执行失败";
            case CANCELLED -> "已取消";
        };
        return state + " · 运行编号 " + run.runPid();
    }

    private void publish(long tenant, long user, ImMessage row) {
        broadcaster.publishToTenantUser(tenant, user, WsFrame.builder().type("MESSAGE").data(Map.of(
                "messageId", row.getId(), "conversationId", row.getConversationId(),
                "senderId", row.getSenderId(), "senderType", row.getSenderType(),
                "seq", row.getSeq(), "messageType", row.getMessageType(),
                "content", row.getContent(), "createdAt", row.getCreatedAt().toString())).build());
    }
}
