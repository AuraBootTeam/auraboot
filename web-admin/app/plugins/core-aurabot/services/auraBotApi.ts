import { agentFetch } from '~/shared/services/application-capabilities';
import type { FormFillSnapshot } from '~/framework/meta/rendering/formFill';
/**
 * AuraBot API Service
 *
 * Handles communication with the backend AuraBot API.
 * Supports SSE streaming for real-time responses.
 *
 * @since 1.0.0
 */

import type {
  ChatRequest,
  ChatOptions,
  ExecuteRequest,
  ExecuteResponse,
  UndoRequest,
  UndoResponse,
  AuraBotContext,
  IntentResult,
} from '../types';
import type { ResultContract } from '../types/ResultContract';

// ============================================================================
// Configuration
// ============================================================================

const API_BASE_URL = '/api/ai/aurabot';

function formatFetchError(error: unknown, scope: 'chat' | 'execute'): string {
  // This is a plain service module with no request locale, so we cannot call
  // useI18n().t() here. Mirror the backend #1256 pattern: emit a `$i18n:<key>`
  // sentinel and let the chat panel (AuraBotChat.tsx MessageBubble) resolve it
  // via useSmartText, where the browser locale is known. Do NOT append anything
  // to the sentinel — useSmartText treats everything after `$i18n:` as the key.
  //
  // The raw cause is logged to the console for debugging so we never surface
  // internal detail (or leak the BFF/backend port numbers, as the previous
  // hardcoded message did) to end users.
  if (error instanceof Error && error.message.startsWith('$i18n:application.agent.')) return error.message;
  const raw =
    error instanceof Error ? error.message : typeof error === 'string' ? error : 'Unknown error';
  console.error(`[auraBotApi] ${scope} request failed:`, raw);
  return scope === 'chat'
    ? '$i18n:aurabot.error.connect_chat'
    : '$i18n:aurabot.error.connect_execute';
}

async function readErrorMessage(response: Response): Promise<string> {
  const fallback = `HTTP ${response.status}: ${response.statusText}`;
  try {
    const payload = await response.json();
    if (payload?.message) return `${fallback} - ${payload.message}`;
    if (payload?.context?.detail) return `${fallback} - ${payload.context.detail}`;
    return fallback;
  } catch {
    return fallback;
  }
}

// ============================================================================
// Types
// ============================================================================

/**
 * SSE event names actually emitted by the backend stream
 * (source of truth: OSS SseResponseSink — keep in sync, see
 * docs/backlog/2026-06-10-agent-system-review-and-remediation.md C2).
 */
export type AuraBotSseEventName =
  | 'chunk'
  | 'thinking'
  | 'tool_start'
  | 'tool_result'
  | 'result_contract'
  | 'retrieval_evidence'
  | 'warning'
  | 'confirm_required'
  | 'done'
  | 'error';

/**
 * Simple chat stream callbacks for the copilot panel.
 * Supports tool-calling SSE events (tool_start, tool_result, confirm_required).
 */
export interface ChatStreamOptions {
  onChunk: (chunk: string) => void;
  onDone: (fullContent: string, traceId?: string) => void;
  onError: (error: string, traceId?: string) => void;
  onToolStart?: (toolId: string, toolName: string, input: Record<string, any>) => void;
  onToolResult?: (toolId: string, result: Record<string, any>, success: boolean) => void;
  /** Structured Skill/tool output from the backend (spec: ResultContract). */
  onResultContract?: (contract: ResultContract) => void;
  /** Trusted retrieval provenance used to render source cards and links. */
  onRetrievalEvidence?: (evidence: RetrievalEvidence[]) => void;
  onConfirmRequired?: (
    toolId: string,
    toolName: string,
    description: string,
    input: Record<string, any>,
    pendingTurnId: string,
    /**
     * C-5 T7: optional extension metadata propagated from the backend
     * {@code PendingTool.extension} map. Skill confirmations populate this
     * with {@code _aurabot_skill / previewToken / preview / riskLevel /
     * skillName}; the chat panel inspects {@code _aurabot_skill === true} to
     * route to {@code SkillPreviewCard} instead of the generic
     * {@code ConfirmCard}.
     */
    extension?: Record<string, any>,
  ) => void;
  /**
   * P0-2: Anthropic Extended Thinking — chain-of-thought trace emitted before
   * the assistant's final answer. {@code tokens} may be -1 when the upstream
   * stream did not surface a per-block usage figure (the renderer estimates
   * from word count in that case). {@code signature} is opaque resume metadata
   * carried through for forward compatibility (Phase P1).
   */
  onThinking?: (content: string, tokens: number, signature?: string) => void;
  /**
   * D.2: non-fatal advisories from the LLM provider (e.g. Anthropic
   * auto-extending max_tokens when Extended Thinking budget exceeds the
   * caller's value). Each string surfaces as a yellow toast on the panel.
   * The default handler dispatches `aura:toast` window events; callers can
   * override to suppress or relabel.
   */
  onWarning?: (warnings: string[]) => void;
}

export interface RetrievalEvidence {
  evidenceId: string;
  kbPid?: string;
  kbName?: string;
  indexReleasePid?: string;
  documentPid?: string;
  documentVersionPid?: string;
  documentName?: string;
  chunkPid: string;
  chunkIndex: number;
  path: string;
  vectorScore: number;
  lexicalScore: number;
  fusedScore: number;
  rerankScore: number;
  citationLocator?: string;
  warnings: string[];
}

export interface AuraBotConversationItem {
  conversationId: number;
  title: string;
  agentCode: string;
  agentName: string;
  lastMessagePreview: string | null;
  lastMessageType: string | null;
  messageCount: number;
  updatedAt: string;
}

export interface AuraBotConversationMessage {
  resultContracts?: import('../types/ResultContract').ResultContract[];
  id: number;
  conversationId: number;
  seq: number;
  sender: 'user' | 'assistant' | 'system';
  type: string;
  content: string;
  traceId?: string | null;
  /**
   * D.1 (2026-05-07): Anthropic Extended Thinking reasoning prose persisted
   * server-side on the assistant row. Present when the row carries any
   * reasoning; null/undefined for legacy rows, non-thinking turns, or
   * non-Anthropic providers.
   */
  thinkingContent?: string | null;
  thinkingSignature?: string | null;
  retrievalEvidence?: RetrievalEvidence[];
  createdAt: string;
}

// ============================================================================
// API Client
// ============================================================================

/**
 * AuraBot API client
 */
export const auraBotApi = {
  async listConversations(): Promise<AuraBotConversationItem[]> {
    const response = await agentFetch(`${API_BASE_URL}/conversations`, {
      method: 'get',
      credentials: 'include',
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const result = await response.json();
    return result.data || [];
  },

  async ensureConversation(
    agentCode?: string,
    newConversation = false,
  ): Promise<AuraBotConversationItem> {
    const response = await agentFetch(`${API_BASE_URL}/conversations`, {
      method: 'post',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({ agentCode, newConversation }),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const result = await response.json();
    return result.data;
  },

  async getConversationExecution(conversationId: number): Promise<{ state: 'idle' | 'running'; startedAt?: string; phase?: string;
    decision?:
      | { status: 'pending'; pendingTurnId: string; toolId: string; toolName: string; input: Record<string, unknown>; createdAt: number }
      | { status: 'created'; toolName: string; data: Record<string, unknown>; createdAt: number }
      | { status: 'unverified' | 'denied' };
  }> {
    const response = await agentFetch(`${API_BASE_URL}/conversations/${conversationId}/execution`, { method: 'get', credentials: 'include' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const result = await response.json();
    if (String(result.code) !== '0' || !['idle', 'running'].includes(result.data?.state)) throw new Error('Execution state unavailable');
    return result.data;
  },

  async getConversationMessages(conversationId: number): Promise<AuraBotConversationMessage[]> {
    const response = await agentFetch(
      `${API_BASE_URL}/conversations/${conversationId}/messages?limit=100`,
      {
        method: 'get',
        credentials: 'include',
      },
    );
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const result = await response.json();
    return result.data || [];
  },

  // Phase B.1: appendUserMessage and appendAssistantMessage removed. Server now
  // persists both inbound + outbound rows from /chat/stream itself (via
  // AuraBotTurnPersistence). Pass conversationId + clientMsgId on ChatRequest
  // so server can write the inbound row keyed by clientMsgId for dedup.

  /**
   * Send a chat message (non-streaming)
   */
  async chatSync(
    sessionId: string,
    message: string,
    context: Partial<AuraBotContext>,
    options?: ChatOptions,
  ): Promise<IntentResult> {
    const response = await agentFetch(`${API_BASE_URL}/chat/sync`, {
      method: 'post',
      headers: {
        'Content-Type': 'application/json',
      },
      credentials: 'include',
      body: JSON.stringify({
        sessionId,
        message,
        context,
        options,
      } as ChatRequest),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ message: 'Request failed' }));
      throw new Error(error.message || `HTTP ${response.status}`);
    }

    const result = await response.json();
    return result.data as IntentResult;
  },

  /**
   * Execute planned operations
   */
  async execute(request: ExecuteRequest): Promise<ExecuteResponse> {
    const response = await agentFetch(`${API_BASE_URL}/execute`, {
      method: 'post',
      headers: {
        'Content-Type': 'application/json',
      },
      credentials: 'include',
      body: JSON.stringify(request),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ message: 'Request failed' }));
      throw new Error(error.message || `HTTP ${response.status}`);
    }

    const result = await response.json();
    return result.data as ExecuteResponse;
  },

  /**
   * Undo previous operations
   */
  async undo(request: UndoRequest): Promise<UndoResponse> {
    const response = await agentFetch(`${API_BASE_URL}/undo`, {
      method: 'post',
      headers: {
        'Content-Type': 'application/json',
      },
      credentials: 'include',
      body: JSON.stringify(request),
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ message: 'Request failed' }));
      throw new Error(error.message || `HTTP ${response.status}`);
    }

    const result = await response.json();
    return result.data as UndoResponse;
  },

  /**
   * Start a wizard flow
   */
  async startWizard(
    sessionId: string,
    wizard: string,
    params: Record<string, unknown>,
    callbacks: {
      onStep?: (step: { step: number; total: number; description: string; status: string }) => void;
      onComplete?: (result: unknown) => void;
      onError?: (error: { message: string }) => void;
    },
    signal?: AbortSignal,
  ): Promise<void> {
    const response = await agentFetch(`${API_BASE_URL}/wizard`, {
      method: 'post',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      credentials: 'include',
      body: JSON.stringify({ sessionId, wizard, params }),
      signal,
    });

    if (!response.ok) {
      const error = await response.json().catch(() => ({ message: 'Request failed' }));
      callbacks.onError?.({ message: error.message || `HTTP ${response.status}` });
      return;
    }

    const reader = response.body?.getReader();
    if (!reader) {
      callbacks.onError?.({ message: 'No response body' });
      return;
    }

    const decoder = new TextDecoder();
    let buffer = '';

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() || '';

        for (const line of lines) {
          if (line.startsWith('data:')) {
            const dataStr = line.slice(5).trim();
            if (!dataStr) continue;

            try {
              const data = JSON.parse(dataStr);
              if (data.type === 'step') {
                callbacks.onStep?.(data);
              } else if (data.type === 'completed') {
                callbacks.onComplete?.(data);
              } else if (data.type === 'error') {
                callbacks.onError?.({ message: data.message });
              }
            } catch (parseError) {
              console.error('Failed to parse wizard event:', parseError);
            }
          }
        }
      }
    } finally {
      reader.releaseLock();
    }
  },

  /**
   * Get available skills
   */
  async getSkills(): Promise<unknown[]> {
    const response = await agentFetch(`${API_BASE_URL}/skills`, {
      method: 'get',
      headers: {
        'Content-Type': 'application/json',
      },
      credentials: 'include',
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const result = await response.json();
    return result.data || [];
  },

  /**
   * Search resources for mentions
   */
  async searchResources(
    type: 'model' | 'field' | 'page' | 'command' | 'dict' | 'role',
    query: string,
  ): Promise<Array<{ code: string; name: string; description?: string }>> {
    const response = await agentFetch(
      `${API_BASE_URL}/resources/search?type=${encodeURIComponent(type)}&query=${encodeURIComponent(query)}`,
      {
        method: 'get',
        headers: {
          'Content-Type': 'application/json',
        },
        credentials: 'include' as RequestCredentials,
      },
    );

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const result = await response.json();
    return result.data || [];
  },

  /**
   * Get session history
   */
  async getHistory(
    sessionId: string,
  ): Promise<
    Array<{ id: string; skill: string; description: string; timestamp: number; undoToken?: string }>
  > {
    const response = await agentFetch(`${API_BASE_URL}/sessions/${sessionId}/history`, {
      method: 'get',
      headers: {
        'Content-Type': 'application/json',
      },
      credentials: 'include',
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }

    const result = await response.json();
    return result.data || [];
  },

  /**
   * Send a chat message and receive SSE streaming response (simple callbacks).
   * Used by AuraBotProvider.sendMessage for the copilot panel.
   *
   * <p>P1 — Vision: when {@code attachments} is supplied, the backend rebuilds
   * Anthropic Messages API image content blocks from {@code mediaType + data}
   * and prepends them to the user message body. Omitted (undefined) on
   * text-only turns so the wire shape stays unchanged for the legacy path.
   */
  async chatStream(
    request: {
      sessionId: string;
      message: string;
      agentCode?: string;
      pageContext?: any;
      formFill?: FormFillSnapshot;
      knowledgeBaseIds?: string[];
      history?: Array<{ role: string; content: string }>;
      conversationId?: number;
      clientMsgId?: string;
      analyticsExecution?: { adoptionPid: string; requestId: string };
      attachments?: Array<{ mediaType: string; data: string; name?: string }>;
    },
    callbacks: ChatStreamOptions,
  ): Promise<void> {
    try {
      const response = await agentFetch(`${API_BASE_URL}/chat/stream`, {
        method: 'post',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: JSON.stringify(request),
        credentials: 'include',
      });

      if (!response.ok) {
        const detail = await readErrorMessage(response);
        callbacks.onError(response.status >= 500 ? formatFetchError(new Error(detail), 'chat') : detail);
        return;
      }

      const reader = response.body?.getReader();
      if (!reader) {
        callbacks.onError('No response body');
        return;
      }

      const decoder = new TextDecoder();
      let fullContent = '';
      let buffer = '';

      await processSSEStream(reader, decoder, buffer, fullContent, callbacks, Boolean(request.formFill));
    } catch (error) {
      callbacks.onError(formatFetchError(error, 'chat'));
    }
  },

  /**
   * Phase B.6: execute a tool call (confirm / deny) and receive SSE streaming
   * response. Used after a {@code confirm_required} event to tell the backend
   * whether the user approved. The frontend reads {@code pendingTurnId} from
   * the SSE event payload and echoes it back here so the server looks up the
   * suspended turn state by turnId (per design v3.3 §3.10 step 3).
   */
  async executeStream(
    request: { pendingTurnId: string; toolId: string; confirmed: boolean },
    callbacks: ChatStreamOptions,
  ): Promise<void> {
    try {
      const response = await agentFetch(`${API_BASE_URL}/execute`, {
        method: 'post',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'text/event-stream',
        },
        body: JSON.stringify(request),
        credentials: 'include',
      });

      if (!response.ok) {
        const detail = await readErrorMessage(response);
        callbacks.onError(response.status >= 500 ? formatFetchError(new Error(detail), 'execute') : detail);
        return;
      }

      const reader = response.body?.getReader();
      if (!reader) {
        callbacks.onError('No response body');
        return;
      }

      const decoder = new TextDecoder();
      let fullContent = '';
      let buffer = '';

      await processSSEStream(reader, decoder, buffer, fullContent, callbacks);
    } catch (error) {
      callbacks.onError(formatFetchError(error, 'execute'));
    }
  },
};

// ============================================================================
// Helpers
// ============================================================================

/**
 * Shared SSE stream processor for chatStream and executeStream.
 * Handles event-typed SSE lines (event: xxx / data: {...}) and plain data-only lines.
 */
async function processSSEStream(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  decoder: TextDecoder,
  buffer: string,
  fullContent: string,
  callbacks: ChatStreamOptions,
  requireTerminal = false,
): Promise<void> {
  let terminalReceived = false;
  let currentEvent = '';
  let traceId: string | undefined;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (line.startsWith('event:')) {
          currentEvent = line.substring(6).trim();
          continue;
        }
        if (line.startsWith('data:')) {
          const dataStr = line.substring(5).trim();
          if (!dataStr) continue;

          try {
            const data = JSON.parse(dataStr);

            // Capture traceId from any event that carries it
            if (data.traceId) traceId = data.traceId;

            // Route based on event name (if present) or fall back to field-based detection
            switch (currentEvent) {
              case 'tool_start':
                callbacks.onToolStart?.(data.toolId, data.toolName, data.input || {});
                break;
              case 'tool_result':
                callbacks.onToolResult?.(data.toolId, data.result || {}, data.success !== false);
                break;
              case 'result_contract':
                callbacks.onResultContract?.(
                  (typeof data === 'string' ? JSON.parse(data) : data) as ResultContract,
                );
                break;
              case 'retrieval_evidence': {
                const evidence = Array.isArray((data as { evidence?: unknown }).evidence)
                  ? (data as { evidence: RetrievalEvidence[] }).evidence
                  : [];
                callbacks.onRetrievalEvidence?.(evidence);
                break;
              }
              case 'thinking':
                // P0-2: Anthropic Extended Thinking. Backend emits one event
                // per thinking content block (not per delta), so the panel
                // gets a single structured payload to render via ThinkingBlock.
                callbacks.onThinking?.(
                  typeof data.content === 'string' ? data.content : '',
                  typeof data.tokens === 'number' ? data.tokens : -1,
                  typeof data.signature === 'string' ? data.signature : undefined,
                );
                break;
              case 'warning': {
                // D.2: provider-side advisories (e.g. max_tokens auto-extension).
                // Backend emits one `warning` SSE event per LLM round that
                // produced a non-empty LlmChatResponse.warnings list; we toast
                // each string individually with neutral severity. Callers may
                // override `onWarning` to suppress or relabel.
                const list = Array.isArray((data as { warnings?: unknown }).warnings)
                  ? ((data as { warnings: string[] }).warnings.filter(
                      (s) => typeof s === 'string' && s.length > 0,
                    ) as string[])
                  : [];
                if (list.length === 0) break;
                if (callbacks.onWarning) {
                  callbacks.onWarning(list);
                } else {
                  // Default: dispatch a yellow toast per warning so users see
                  // them even when the panel did not register a custom handler.
                  for (const msg of list) {
                    window.dispatchEvent(
                      new CustomEvent('aura:toast', {
                        detail: { message: msg, variant: 'warning' },
                      }),
                    );
                  }
                }
                break;
              }
              case 'confirm_required':
                callbacks.onConfirmRequired?.(
                  data.toolId,
                  data.toolName,
                  data.description || '',
                  data.input || {},
                  data.pendingTurnId || '',
                  // C-5 T7: forward backend PendingTool.extension so the chat
                  // panel can detect skill confirmations and render
                  // SkillPreviewCard instead of generic ConfirmCard.
                  (data.extension as Record<string, any> | undefined) || undefined,
                );
                break;
              case 'done':
                terminalReceived = true;
                if (typeof data.content === 'string' && data.content) {
                  fullContent = fullContent || data.content;
                }
                break;
              case 'error':
                callbacks.onError(data.error || data.message || 'Unknown error', traceId);
                return;
              case 'chunk':
              default:
                // Default: treat as content chunk (backward compatible)
                if (data.content) {
                  fullContent += data.content;
                  callbacks.onChunk(data.content);
                }
                if (data.error) {
                  callbacks.onError(data.error, traceId);
                  return;
                }
                break;
            }
          } catch (error) {
            // Non-JSON data line, ignore
 console.warn('[auraBotApi] previously-silent catch', error);          }

          // Reset event after processing its data line
          currentEvent = '';
        }
      }
    }
  } finally {
    reader.releaseLock();
  }

  if (requireTerminal && !terminalReceived) {
    callbacks.onError('$i18n:aurabot.formFill.failed', traceId);
    return;
  }
  callbacks.onDone(fullContent, traceId);
}

export default auraBotApi;
