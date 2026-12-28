package com.auraboot.framework.aurabot.service;

import com.auraboot.framework.agent.runtime.PendingToolExecutionLedger;
import com.auraboot.framework.agent.runtime.PendingToolExecutionStatus;
import com.auraboot.framework.agent.runtime.PendingToolSnapshot;
import com.auraboot.framework.agent.runtime.PendingToolStore;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.permission.service.UserPermissionService;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Lazy;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Service;

import java.time.Duration;
import java.util.Map;
import java.util.Objects;

/** A short-lived owner index. The pending store or the durable receipt remains authoritative. */
@Service
public class ConversationDecisionRecovery {
    private record Pointer(String token, String executionKey, String tool, long createdAt) {}
    @Autowired(required = false) private StringRedisTemplate redis;
    @Autowired private ObjectMapper mapper;
    @Autowired @Lazy private ChatSessionStore sessions;
    @Autowired @Lazy private UserPermissionService permissions;
    @Autowired @Lazy private DynamicDataService data;
    @Autowired(required = false) private PendingToolExecutionLedger ledger;

    private String key(Long tenant, Long user, Long member, Long conversation) {
        return "aurabot:decision:" + tenant + ":" + user + ":" + member + ":" + conversation;
    }

    void index(String token, PendingToolSnapshot pending) throws JsonProcessingException {
        if (redis == null || !"web".equals(pending.getChannel()) || pending.getConversationId() == null
                || pending.getTenantId() == null || pending.getUserId() == null) return;
        var member = Objects.requireNonNullElse(pending.getHumanMemberId(), pending.getUserId());
        var pointer = new Pointer(token, PendingToolStore.executionKey(pending), pending.getToolName(), pending.getCreatedAt());
        redis.opsForValue().set(key(pending.getTenantId(), pending.getUserId(), member, pending.getConversationId()),
                mapper.writeValueAsString(pointer), Duration.ofHours(24));
    }

    public Map<String,Object> read(Long tenant, Long user, Long member, Long conversation) {
        if (redis == null || tenant == null || user == null || member == null || conversation == null) return Map.of();
        String raw = redis.opsForValue().get(key(tenant, user, member, conversation));
        if (raw == null) return Map.of();
        Pointer pointer;
        try {
            pointer = mapper.readValue(raw, Pointer.class);
        } catch (JsonProcessingException invalid) {
            throw new IllegalStateException("Invalid decision reference", invalid);
        }
        var pending = sessions.peekForOwner(pointer.token(), tenant, user);
        if (pending != null) {
            if (!conversation.equals(pending.getConversationId()) || !"web".equals(pending.getChannel())
                    || !member.equals(Objects.requireNonNullElse(pending.getHumanMemberId(), user))
                    || !pointer.executionKey().equals(PendingToolStore.executionKey(pending))
                    || pending.getAgentToolDefinitions() == null) return Map.of();
            var selected = pending.getAgentToolDefinitions().stream()
                    .filter(t -> Objects.equals(t.getName(), pending.getToolName()) && "dsl_command".equals(t.getToolType()))
                    .findFirst().orElse(null);
            if (selected == null) return Map.of();
            if (selected.getRequiredPermissions() != null && selected.getRequiredPermissions().stream()
                    .anyMatch(p -> !permissions.hasPermission(tenant, user, member, p))) return Map.of("status","denied");
            return Map.of("status", "pending", "pendingTurnId", pointer.token(), "toolId", pending.getToolId(),
                    "toolName", pending.getToolName(), "input", pending.getInput(), "createdAt", pointer.createdAt());
        }
        if (ledger == null || pointer.tool() == null || !pointer.tool().startsWith("cmd_")) return Map.of();
        var receipt = ledger.lookup(tenant, pointer.executionKey());
        if (receipt == null) return Map.of();
        if (receipt.status() != PendingToolExecutionStatus.SUCCEEDED) return Map.of("status", "unverified");
        if (!(receipt.result().get("data") instanceof Map<?,?> result)
                || !(result.get("recordPid") instanceof String pid)) return Map.of();
        var inserts = result.entrySet().stream().filter(e -> e.getKey() instanceof String name
                && name.matches("[a-z][a-z0-9_]*_inserted") && Integer.valueOf(1).equals(e.getValue())).toList();
        if (inserts.size() != 1) return Map.of();
        String field = (String) inserts.get(0).getKey();
        String model = field.substring(0, field.length() - "_inserted".length());
        if (!permissions.hasPermission(tenant, user, member, "model." + model + ".read")) return Map.of();
        var current = data.getById(model, pid);
        if (current == null || !pid.equals(current.get("pid"))) return Map.of();
        return Map.of("status", "created", "toolName", pointer.tool(), "createdAt", receipt.updatedAt(),
                "data", Map.of(field, 1, "recordPid", pid));
    }
}
