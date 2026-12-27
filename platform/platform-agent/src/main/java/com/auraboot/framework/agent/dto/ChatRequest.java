package com.auraboot.framework.agent.dto;

import lombok.Data;

import java.util.List;
import java.util.Map;

/**
 * Chat request DTO for AuraBot.
 *
 * @since 1.0.0
 */
@Data
public class ChatRequest {

    /** Reference only; execution goals and provenance are always loaded server-side. */
    private com.auraboot.framework.agent.integration.behavior.AnalyticsConversationTaskStore.Request analyticsExecution;

    /**
     * Session ID for conversation continuity.
     */
    private String sessionId;

    /**
     * OTel W3C traceId, snapshotted by the controller on the request thread (before
     * the async hop) so the self-built AI trace bridges to the distributed trace
     * (A-G1, P1). Server-set only; not part of the client request contract.
     */
    private String otelTraceId;

    /**
     * User message content.
     */
    private String message;

    /**
     * Conversation history.
     */
    private List<ChatMessage> history;

    /**
     * Current context (model, page, etc.) — legacy, kept for backward compatibility.
     */
    private Map<String, Object> context;

    /**
     * Structured page context from the frontend copilot panel.
     */
    private PageContext pageContext;

    /** Explicit draft-only extraction mode. */
    private FormFillRequest formFill;

    /**
     * Agent code to route the chat to a specific ACP agent.
     * Default "aurabot" routes to the built-in AuraBot assistant.
     */
    private String agentCode;

    /**
     * Phase B.1: target conversation row in {@code ab_im_message}. Required for
     * server-side persistence (TurnSideEffects.Persistence). When null the server
     * falls back to legacy non-persisting behavior so the API stays binary-compat
     * with frontends that have not yet migrated.
     */
    private Long conversationId;

    /**
     * Phase B.1: client-side dedup key for the inbound message. Maps to
     * {@code ab_im_message.client_msg_id}; deduped via
     * {@code idx_ab_im_message_dedup (conversation_id, client_msg_id)}.
     * Resending the same {@code clientMsgId} for the same {@code conversationId}
     * returns the previously persisted row instead of inserting a duplicate.
     */
    private String clientMsgId;

    /**
     * Knowledge base PIDs for RAG context augmentation.
     * If set, the system prompt will include relevant chunks from these KBs.
     */
    private List<String> knowledgeBaseIds;

    /**
     * Chat options.
     */
    private ChatOptions options;

    @Data
    public static class PageContext {
        /** Page kind: list, detail, form, dashboard */
        private String kind;
        /** DSL page slug */
        private String pageKey;
        /** Model code */
        private String modelCode;
        /** Current record PID */
        private String recordPid;
        private Map<String, Object> listScope;
        /** Field:value pairs of the current record */
        private Map<String, Object> recordData;
        /** Navigation breadcrumb */
        private List<String> breadcrumb;
    }

    /**
     * Phase B.6: payload for {@code POST /api/ai/aurabot/execute}. Replaces the
     * legacy {@code sessionId} key with {@code pendingTurnId} (per design v3.3
     * §3.10 step 3) so the resume entry looks up suspended state by turnId
     * rather than sessionId, eliminating cross-turn key conflicts.
     */
    @Data
    public static class ExecuteRequest {
        /** {@code TurnContext.turnId()} of the suspended turn — frontend
         *  receives it on the {@code confirm_required} SSE event. */
        private String pendingTurnId;
        /** The pending tool's id (mirror of the suspended {@code tool_use} block). */
        private String toolId;
        /** {@code true} = APPROVED; {@code false} = DENIED.
         *  CANCELLED (frontend abort / timeout) is a future extension. */
        private boolean confirmed;
    }

    @Data
    public static class ChatOptions {
        private String model;
        /** Explicit provider override (e.g. "anthropic", "openai", "deepseek") */
        private String provider;
        private Double temperature = 0.7;
        private Integer maxTokens = 4096;
        private Boolean stream = true;
        /** Explicit execution policy flags consumed by the canonical turn planner. */
        private Boolean explicitDurableRequest;
        private Boolean durableWorkflow;
        private Boolean durable;
        private Boolean requiresApproval;
        private Boolean externalSideEffect;
        private Boolean batch;
    }
}
