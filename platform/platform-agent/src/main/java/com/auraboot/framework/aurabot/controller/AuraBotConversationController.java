package com.auraboot.framework.aurabot.controller;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.aurabot.dto.AuraBotConversationCreateRequest;
import com.auraboot.framework.aurabot.dto.AuraBotConversationItem;
import com.auraboot.framework.aurabot.dto.AuraBotConversationMessage;
import com.auraboot.framework.aurabot.dto.AuraBotMessageCreateRequest;
import com.auraboot.framework.aurabot.service.AuraBotConversationService;
import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.permission.annotation.AuthenticatedAccess;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.*;

import java.util.List;

@RestController
@RequestMapping("/api/ai/aurabot/conversations")
@RequiredArgsConstructor
@AuthenticatedAccess("operates only on the caller's own aurabot conversations (currentHumanMemberId)")
public class AuraBotConversationController {

    private final AuraBotConversationService conversationService;
    private final com.auraboot.framework.conversation.WebConversationTurnCoordinator webTurns;

    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private com.auraboot.framework.aurabot.service.ConversationDecisionRecovery recovery;

    @GetMapping
    public ApiResponse<List<AuraBotConversationItem>> listConversations() {
        return ApiResponse.success(conversationService.listConversations(
                MetaContext.getCurrentTenantId(),
                currentHumanMemberId()
        ));
    }

    @PostMapping
    public ApiResponse<AuraBotConversationItem> ensureConversation(
            @RequestBody(required = false) AuraBotConversationCreateRequest request) {
        String agentCode = request != null ? request.getAgentCode() : null;
        return ApiResponse.success(conversationService.ensureConversation(
                MetaContext.getCurrentTenantId(),
                currentHumanMemberId(),
                agentCode,
                request != null && request.isNewConversation()
        ));
    }

    @GetMapping("/{conversationId}/messages")
    public ApiResponse<List<AuraBotConversationMessage>> getMessages(
            @PathVariable Long conversationId,
            @RequestParam(defaultValue = "100") int limit) {
        return ApiResponse.success(conversationService.getMessages(
                conversationId,
                MetaContext.getCurrentTenantId(),
                currentHumanMemberId(),
                limit
        ));
    }

    /** Owner-checked, read-only process state; this is not a distributed execution SLA. */
    @GetMapping("/{conversationId}/execution")
    public ApiResponse<java.util.Map<String,Object>> execution(@PathVariable Long conversationId) {
        conversationService.assertMember(conversationId, MetaContext.getCurrentTenantId(), currentHumanMemberId());
        var status = new java.util.LinkedHashMap<>(webTurns.status(MetaContext.getCurrentTenantId(), conversationId));
        if (recovery != null && "idle".equals(status.get("state"))) {
            var decision = recovery.read(MetaContext.getCurrentTenantId(), MetaContext.getCurrentUserId(),
                    currentHumanMemberId(), conversationId);
            if (!decision.isEmpty()) status.put("decision", decision);
        }
        return ApiResponse.success(status);
    }

    // Phase B.1 deletion: POST /{id}/messages/user and POST /{id}/messages/assistant
    // were the frontend-driven persistence detour the design called out as the
    // anti-pattern fix point (design §1.4). With AuraBotTurnPersistence in place
    // the server now writes both inbound + outbound rows from /chat/stream itself,
    // so these endpoints have no reason to exist. Per dev-stage rule
    // (feedback_dev_stage_breaking_ok) we delete them outright instead of keeping
    // a deprecated stub.

    private Long currentHumanMemberId() {
        Long memberId = MetaContext.getCurrentMemberId();
        return memberId != null ? memberId : MetaContext.getCurrentUserId();
    }
}
