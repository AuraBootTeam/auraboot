package com.auraboot.framework.aurabot.service;

import com.auraboot.framework.agent.entity.AgentDefinition;
import com.auraboot.framework.agent.mapper.AgentDefinitionMapper;
import com.auraboot.framework.common.util.UniqueIdGenerator;
import com.auraboot.framework.aurabot.dto.AuraBotConversationItem;
import com.auraboot.framework.aurabot.dto.AuraBotConversationMessage;
import com.auraboot.framework.im.dto.ConversationLastMessageRow;
import com.auraboot.framework.im.dto.SendMessageRequest;
import com.auraboot.framework.im.mapper.ImConversationMapper;
import com.auraboot.framework.im.mapper.ImConversationMemberMapper;
import com.auraboot.framework.im.mapper.ImMessageMapper;
import com.auraboot.framework.im.model.ImConstants;
import com.auraboot.framework.im.model.ImConversation;
import com.auraboot.framework.im.model.ImConversationMember;
import com.auraboot.framework.im.model.ImMessage;
import com.auraboot.framework.im.service.ImConversationService;
import com.auraboot.framework.im.service.ImMessageService;
import com.baomidou.mybatisplus.core.conditions.query.QueryWrapper;
import com.fasterxml.jackson.core.type.TypeReference;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;

@Service
@RequiredArgsConstructor
public class AuraBotConversationService {

    private static final String CHAT_KIND_KEY = "chat_kind";
    private static final String CHAT_KIND_VALUE = "aurabot_panel";
    private static final String AGENT_CODE_KEY = "agent_code";
    private static final String AGENT_NAME_KEY = "agent_name";

    private final ImConversationMapper conversationMapper;
    private final ImConversationMemberMapper memberMapper;
    private final ImMessageMapper messageMapper;
    private final ImConversationService imConversationService;
    private final ImMessageService imMessageService;
    private final AgentDefinitionMapper agentDefinitionMapper;
    private final ObjectMapper objectMapper;
    private final com.auraboot.framework.agent.integration.behavior.AnalyticsResultHistory analyticsHistory;

    public List<AuraBotConversationItem> listConversations(Long tenantId, Long memberId) {
        List<Long> conversationIds = memberMapper.findVisibleConversationIdsByMember(
                tenantId, ImConstants.MEMBER_TYPE_HUMAN, memberId);
        if (conversationIds.isEmpty()) {
            return List.of();
        }

        List<AuraBotConversationItem> items = new ArrayList<>();
        var visible = panelConversations(tenantId, conversationIds);
        for (int from = 0; from < visible.size(); from += BATCH) {
            var batch = visible.subList(from, Math.min(from + BATCH, visible.size()));
            var ids = batch.stream().map(ImConversation::getId).toList();
            Map<Long, ConversationLastMessageRow> latest = new LinkedHashMap<>();
            for (var row : messageMapper.findLastMessagesByConversationIds(tenantId, ids)) {
                latest.put(row.getConversationId(), row);
            }
            Map<Long, Integer> counts = new LinkedHashMap<>();
            for (var row : messageMapper.selectMaps(new QueryWrapper<ImMessage>()
                    .select("conversation_id AS cid", "COUNT(*) AS total")
                    .eq("tenant_id", tenantId).in("conversation_id", ids).groupBy("conversation_id"))) {
                counts.put(((Number) row.get("cid")).longValue(),
                        Math.toIntExact(((Number) row.get("total")).longValue()));
            }
            for (var conversation : batch) {
                var last = latest.get(conversation.getId());
                items.add(item(conversation, counts.getOrDefault(conversation.getId(), 0),
                        last == null ? null : last.getContent(), last == null ? null : last.getMessageType()));
            }
        }
        items.sort((a, b) -> {
            Instant at = a.getUpdatedAt() != null ? a.getUpdatedAt() : Instant.EPOCH;
            Instant bt = b.getUpdatedAt() != null ? b.getUpdatedAt() : Instant.EPOCH;
            return bt.compareTo(at);
        });
        return items;
    }

    private static final int BATCH = 256;

    // Keep membership order for equal timestamps. Never hydrate message details
    // for unrelated IM channels, absent records or a different tenant.
    private List<ImConversation> panelConversations(Long tenantId, List<Long> ids) {
        List<ImConversation> result = new ArrayList<>();
        for (int from = 0; from < ids.size(); from += BATCH) {
            var batch = ids.subList(from, Math.min(from + BATCH, ids.size()));
            Map<Long, ImConversation> panels = new LinkedHashMap<>();
            for (var row : conversationMapper.selectBatchIds(batch)) {
                if (tenantId.equals(row.getTenantId()) && isAuraBotConversation(row)) {
                    panels.put(row.getId(), row);
                }
            }
            for (var id : batch) {
                if (panels.containsKey(id)) result.add(panels.get(id));
            }
        }
        return result;
    }

    @Transactional
    public AuraBotConversationItem ensureConversation(Long tenantId, Long memberId, String agentCode, boolean newConversation) {
        String resolvedAgentCode = (agentCode == null || agentCode.isBlank()) ? "aurabot" : agentCode.trim();

        List<Long> conversationIds = newConversation ? List.of() : memberMapper.findConversationIdsByMember(
                tenantId, ImConstants.MEMBER_TYPE_HUMAN, memberId);
        List<ImConversation> matching = new ArrayList<>();
        for (var existing : panelConversations(tenantId, conversationIds)) {
            if (resolvedAgentCode.equals(readMetadata(existing).get(AGENT_CODE_KEY))) {
                matching.add(existing);
            }
        }
        // Membership rows have no ordering contract. Reopen the most recently
        // active transcript, with a stable tie-break for newly created chats.
        var latest = matching.stream().max(Comparator
                .comparing(AuraBotConversationService::lastActivity)
                .thenComparing(ImConversation::getId));
        if (latest.isPresent()) {
            return toConversationItem(latest.get(), tenantId);
        }

        ImConversation conversation = new ImConversation();
        conversation.setPid(UniqueIdGenerator.generate());
        conversation.setTenantId(tenantId);
        conversation.setType(ImConstants.TYPE_BOT);
        conversation.setOwnerId(memberId);
        conversation.setName(resolveAgentName(tenantId, resolvedAgentCode));
        conversation.setMaxSeq(0L);
        conversation.setCreatedAt(Instant.now());
        conversation.setUpdatedAt(Instant.now());
        conversation.setMetadata(writeMetadata(Map.of(
                CHAT_KIND_KEY, CHAT_KIND_VALUE,
                AGENT_CODE_KEY, resolvedAgentCode,
                AGENT_NAME_KEY, conversation.getName()
        )));

        AgentDefinition agent = resolveAgentDefinition(tenantId, resolvedAgentCode);
        if (agent != null) {
            conversation.setConductorAgentId(agent.getId());
        }
        conversationMapper.insert(conversation);

        ImConversationMember humanMember = new ImConversationMember();
        humanMember.setConversationId(conversation.getId());
        humanMember.setMemberType(ImConstants.MEMBER_TYPE_HUMAN);
        humanMember.setMemberId(memberId);
        humanMember.setTenantId(tenantId);
        humanMember.setRole(ImConstants.ROLE_OWNER);
        humanMember.setLastReadSeq(0L);
        humanMember.setLastPullSeq(0L);
        humanMember.setMuted(false);
        humanMember.setPinned(false);
        humanMember.setHidden(false);
        humanMember.setJoinedAt(Instant.now());
        memberMapper.insert(humanMember);

        if (agent != null) {
            ImConversationMember agentMember = new ImConversationMember();
            agentMember.setConversationId(conversation.getId());
            agentMember.setMemberType(ImConstants.MEMBER_TYPE_AGENT);
            agentMember.setMemberId(agent.getId());
            agentMember.setTenantId(tenantId);
            agentMember.setRole(ImConstants.ROLE_MEMBER);
            agentMember.setLastReadSeq(0L);
            agentMember.setLastPullSeq(0L);
            agentMember.setMuted(false);
            agentMember.setPinned(false);
            agentMember.setHidden(false);
            agentMember.setJoinedAt(Instant.now());
            memberMapper.insert(agentMember);
        }

        return toConversationItem(conversation, tenantId);
    }

    private static Instant lastActivity(ImConversation conversation) {
        if (conversation.getLastMessageAt() != null) return conversation.getLastMessageAt();
        return conversation.getUpdatedAt() != null ? conversation.getUpdatedAt() : Instant.EPOCH;
    }

    public List<AuraBotConversationMessage> getMessages(Long conversationId, Long tenantId, Long memberId, int limit) {
        ensureMember(conversationId, tenantId, memberId);
        return imMessageService.getMessagesBeforeSeq(conversationId, Long.MAX_VALUE, limit, tenantId).stream()
                .sorted((a, b) -> Long.compare(
                        a.getSeq() != null ? a.getSeq() : 0L,
                        b.getSeq() != null ? b.getSeq() : 0L))
                .map(this::toMessage)
                .toList();
    }

    // Phase B.1: appendUserMessage / appendAssistantMessage removed. Server now
    // writes both inbound + outbound rows from /chat/stream via
    // AuraBotTurnPersistence — eliminating the frontend-driven persistence
    // detour design §1.4 called out. The corresponding controller endpoints
    // under /{id}/messages/user and /{id}/messages/assistant are also gone.

    public boolean isDirectWebConversation(Long conversationId, Long tenantId) {
        ImConversation conversation = conversationMapper.selectOne(new QueryWrapper<ImConversation>()
                .eq("id", conversationId).eq("tenant_id", tenantId));
        return conversation != null && isAuraBotConversation(conversation);
    }

    public void assertMember(Long conversationId, Long tenantId, Long memberId) {
        ensureMember(conversationId, tenantId, memberId);
    }

    private void ensureMember(Long conversationId, Long tenantId, Long memberId) {
        if (!imConversationService.isMember(conversationId, ImConstants.MEMBER_TYPE_HUMAN, memberId, tenantId)) {
            throw new org.springframework.security.access.AccessDeniedException("Not a member of this conversation");
        }
    }

    private AuraBotConversationItem toConversationItem(ImConversation conversation, Long tenantId) {
        List<ImMessage> lastMessages = messageMapper.findBeforeSeq(
                conversation.getId(), tenantId, Long.MAX_VALUE, 1);
        ImMessage lastMessage = lastMessages.isEmpty() ? null : lastMessages.get(0);
        Integer messageCount = Math.toIntExact(messageMapper.selectCount(
                new QueryWrapper<ImMessage>()
                        .eq("conversation_id", conversation.getId())
                        .eq("tenant_id", tenantId)
        ));

        return item(conversation, messageCount, lastMessage == null ? null : lastMessage.getContent(),
                lastMessage == null ? null : lastMessage.getMessageType());
    }

    private AuraBotConversationItem item(ImConversation conversation, int messageCount, String content, String type) {
        var metadata = readMetadata(conversation);
        return AuraBotConversationItem.builder()
                .conversationId(conversation.getId())
                .title(conversation.getName())
                .agentCode(metadata.getOrDefault(AGENT_CODE_KEY, "aurabot"))
                .agentName(metadata.getOrDefault(AGENT_NAME_KEY, conversation.getName()))
                .lastMessagePreview(content == null ? null : abbreviate(content))
                .lastMessageType(type)
                .messageCount(messageCount)
                .updatedAt(conversation.getLastMessageAt() != null ? conversation.getLastMessageAt() : conversation.getUpdatedAt())
                .build();
    }

    private AuraBotConversationMessage toMessage(ImMessage message) {
        com.fasterxml.jackson.databind.JsonNode metadata = readMessageMetadata(message.getCardPayload());
        String sender;
        if (ImConstants.SENDER_TYPE_HUMAN.equals(message.getSenderType())) {
            sender = "user";
        } else if (ImConstants.SENDER_TYPE_SYSTEM.equals(message.getSenderType())) {
            sender = "system";
        } else {
            sender = "assistant";
        }
        return AuraBotConversationMessage.builder()
                .id(message.getId())
                .conversationId(message.getConversationId())
                .seq(message.getSeq())
                .sender(sender)
                .type(message.getMessageType())
                .content(message.getContent())
                .traceId(metadata.path("traceId").asText(null))
                // D.1: surface persisted thinking so the frontend can render
                // the reasoning pane after a page reload.
                .thinkingContent(message.getThinkingContent())
                .thinkingSignature(message.getThinkingSignature())
                .retrievalEvidence(readRetrievalEvidence(metadata))
                .resultContracts(restoreResultContracts(metadata))
                .createdAt(message.getCreatedAt())
                .build();
    }

    /** Historical snapshots share transcript membership checks; restoring them never dispatches tools. */
    private List<com.auraboot.framework.agent.dto.ResultContract> restoreResultContracts(
            com.fasterxml.jackson.databind.JsonNode metadata) {
        List<com.auraboot.framework.agent.dto.ResultContract> result = new ArrayList<>(
                analyticsHistory.restore(metadata.path("analyticsReferences")));
        var snapshots = metadata.path("resultContracts");
        if (snapshots.isMissingNode() || snapshots.isNull()) return result;
        if (metadata.path("resultContractsVersion").asInt() != 1 || !snapshots.isArray()) {
            return result;
        }
        for (var snapshot : snapshots) {
            var contract = objectMapper.convertValue(snapshot, com.auraboot.framework.agent.dto.ResultContract.class);
            if (contract != null && !"aurabot:chat-bi".equals(contract.getSkillCode())) result.add(contract);
        }
        return List.copyOf(result);
    }

    private com.fasterxml.jackson.databind.JsonNode readMessageMetadata(String rawMetadata) {
        if (rawMetadata == null || rawMetadata.isBlank()) {
            return objectMapper.createObjectNode();
        }
        try {
            return objectMapper.readTree(rawMetadata);
        } catch (Exception e) {
            return objectMapper.createObjectNode();
        }
    }

    private java.util.List<RagContextProvider.RetrievalEvidence> readRetrievalEvidence(
            com.fasterxml.jackson.databind.JsonNode metadata) {
        if (metadata == null || !metadata.path("retrievalEvidence").isArray()) {
            return java.util.List.of();
        }
        return objectMapper.convertValue(
                metadata.path("retrievalEvidence"),
                new com.fasterxml.jackson.core.type.TypeReference<
                        java.util.List<RagContextProvider.RetrievalEvidence>>() {});
    }

    private boolean isAuraBotConversation(ImConversation conversation) {
        return ImConstants.TYPE_BOT.equals(conversation.getType())
                && CHAT_KIND_VALUE.equals(readMetadata(conversation).get(CHAT_KIND_KEY));
    }

    private Map<String, String> readMetadata(ImConversation conversation) {
        return readMetadata(conversation.getMetadata());
    }

    private Map<String, String> readMetadata(String rawMetadata) {
        if (rawMetadata == null || rawMetadata.isBlank()) {
            return Map.of();
        }
        try {
            return objectMapper.readValue(rawMetadata, new TypeReference<Map<String, String>>() {});
        } catch (Exception e) {
            return Map.of();
        }
    }

    private String writeMetadata(Map<String, String> metadata) {
        try {
            return objectMapper.writeValueAsString(new LinkedHashMap<>(metadata));
        } catch (Exception e) {
            return "{}";
        }
    }

    private AgentDefinition resolveAgentDefinition(Long tenantId, String agentCode) {
        if (Objects.equals(agentCode, "aurabot")) {
            return null;
        }
        return agentDefinitionMapper.selectOne(new QueryWrapper<AgentDefinition>()
                .eq("tenant_id", tenantId)
                .eq("agent_code", agentCode)
                .eq("status", "active")
                .last("LIMIT 1"));
    }

    private String resolveAgentName(Long tenantId, String agentCode) {
        if (Objects.equals(agentCode, "aurabot")) {
            return "AuraBot";
        }
        AgentDefinition agent = resolveAgentDefinition(tenantId, agentCode);
        return agent != null && agent.getName() != null && !agent.getName().isBlank()
                ? agent.getName()
                : agentCode;
    }

    private String abbreviate(String content) {
        if (content == null || content.isBlank()) {
            return null;
        }
        String normalized = content.trim().replaceAll("\\s+", " ");
        return normalized.length() > 80 ? normalized.substring(0, 80) : normalized;
    }

    private void maybePromoteConversationTitle(Long conversationId, Long tenantId, String content) {
        String title = abbreviate(content);
        if (title == null) {
            return;
        }

        ImConversation conversation = conversationMapper.selectById(conversationId);
        if (conversation == null || !Objects.equals(conversation.getTenantId(), tenantId)) {
            return;
        }

        Integer messageCount = Math.toIntExact(messageMapper.selectCount(
                new QueryWrapper<ImMessage>()
                        .eq("conversation_id", conversationId)
                        .eq("tenant_id", tenantId)
        ));
        if (messageCount != 0) {
            return;
        }

        conversation.setName(title);
        conversation.setUpdatedAt(Instant.now());
        conversationMapper.updateById(conversation);
    }
}
