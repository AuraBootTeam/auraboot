import { usePermission } from '~/contexts/AuthContext';
import { approvalDecisionFeedback } from './approvalDecisionFeedback';
import { agentFetch } from '~/shared/services/application-capabilities';
import { useApplicationCapabilities } from '~/contexts/ApplicationCapabilitiesContext';
/**
 * AuraBotProvider
 *
 * Global context provider for AuraBot AI assistant.
 * Manages panel state (collapsed/expanded), messages, page context, and SSE chat.
 *
 * @since 2.0.0
 */

import React, {
  createContext,
  useContext,
  useReducer,
  useCallback,
  useEffect,
  useMemo,
  useRef,
} from 'react';
import { useLocation, useParams } from 'react-router';
import { useI18n } from '~/contexts/I18nContext';
import type { FormFillTarget, FormFillField, FormFillResult, FormFillReview } from '~/framework/meta/rendering/formFill';
import { isExplicitFormFillRequest } from '~/framework/meta/rendering/formFillIntent';
import { bindFormFillRegister } from '../formFillBackend';
import { currentListScope } from '~/framework/meta/listScope';
import type { PageContext } from '../hooks/usePageContext';
import {
  auraBotApi,
  type AuraBotConversationItem,
  type AuraBotConversationMessage,
  type RetrievalEvidence,
} from '../services/auraBotApi';

// ============================================================================
// State Types
// ============================================================================

type PanelState = 'collapsed' | 'expanded';

interface SimpleMessage {
  id: string;
  type:
    | 'text'
    | 'error'
    | 'tool_loading'
    | 'tool_result'
    | 'result_contract'
    | 'confirm_card'
    /**
     * C-5 T7: skill confirmation card. Backend marks the {@code PendingTool}
     * with {@code extension._aurabot_skill === true} so the chat panel can
     * render the skill-specific preview UI (risk badge, preview JSON,
     * critical-tier text gate) instead of the generic {@code ConfirmCard}.
     */
    | 'skill_preview_card'
    | 'tool_executed'
    | 'tool_cancelled'
    /**
     * Anthropic Extended Thinking trace (P0-2). Carries the chain-of-thought
     * prose returned alongside the assistant turn. Rendered collapsed by
     * default — see {@code ThinkingBlock}.
     */
    | 'thinking';
  sender: 'user' | 'bot' | 'system';
  timestamp: number;
  content: string;
  toolId?: string;
  toolName?: string;
  toolInput?: Record<string, any>;
  toolResult?: Record<string, any>;
  toolSuccess?: boolean;
  resultContract?: import('../types/ResultContract').ResultContract;
  retrievalEvidence?: RetrievalEvidence[];
  traceId?: string;
  /**
   * Phase B.6: persisted on confirm_card so confirmTool / cancelTool can echo
   * it back to /execute. Frontend reads this from the SSE confirm_required
   * payload and stores it on the corresponding tool message.
   */
  pendingTurnId?: string;
  /**
   * C-5 T7: skill confirmation metadata. Populated only when
   * {@code type === 'skill_preview_card'}. The chat panel surfaces the
   * preview JSON, risk-tier badge, and (for CRITICAL skills) the
   * confirm-text gate keyed off {@code skillName}.
   */
  skillName?: string;
  skillPreview?: Record<string, any>;
  previewToken?: string;
  riskLevel?: string;
  /**
   * Anthropic thinking-block fields. Populated only when {@code type === 'thinking'}.
   * {@code thinkingTokens} is the precise count from the SSE event; falls back to a
   * word-count estimate inside the ThinkingBlock component when absent.
   * {@code thinkingSignature} is the opaque resume token Anthropic returns; we
   * persist it for forward compatibility but do not yet round-trip it.
   */
  thinkingTokens?: number;
  thinkingSignature?: string;
}

interface KnowledgeBaseInfo {
  pid: string;
  name: string;
  status: string;
  docCount: number;
}

export interface AuraBotSessionSummary {
  sessionId: string;
  conversationId: number;
  title: string;
  createdAt: number;
  updatedAt: number;
  messageCount: number;
  selectedAgentCode: string;
  lastMessagePreview: string;
}

interface AuraBotState {
  panelState: PanelState;
  sessionId: string;
  currentConversationId: number | null;
  messages: SimpleMessage[];
  isLoading: boolean;
  pageContext: PageContext;
  inputValue: string;
  selectedAgentCode: string;
  selectedKnowledgeBaseIds: string[];
  knowledgeBases: KnowledgeBaseInfo[];
}

// ============================================================================
// Actions
// ============================================================================

type AuraBotAction =
  | { type: 'set_panel_state'; payload: PanelState }
  | { type: 'toggle_panel' }
  | { type: 'add_message'; payload: SimpleMessage }
  | {
      type: 'update_message';
      payload: {
        id: string;
        content?: string;
        type?: SimpleMessage['type'];
        traceId?: string;
        retrievalEvidence?: RetrievalEvidence[];
      };
    }
  | { type: 'append_message_content'; payload: { id: string; chunk: string } }
  | { type: 'add_tool_message'; payload: SimpleMessage }
  | { type: 'update_tool_message'; payload: { toolId: string; updates: Partial<SimpleMessage> } }
  | { type: 'clear_messages' }
  | { type: 'set_input_value'; payload: string }
  | { type: 'set_page_context'; payload: PageContext }
  | { type: 'set_loading'; payload: boolean }
  | { type: 'set_selected_agent'; payload: string }
  | { type: 'new_session' }
  | {
      type: 'hydrate_session';
      payload: {
        sessionId: string;
        conversationId: number;
        messages: SimpleMessage[];
        selectedAgentCode: string;
      };
    }
  | { type: 'set_current_conversation'; payload: number | null }
  | { type: 'toggle_knowledge_base'; payload: string }
  | { type: 'set_knowledge_bases'; payload: KnowledgeBaseInfo[] };

// ============================================================================
// Reducer
// ============================================================================

let aurabotIdCounter = 0;

function generateUniqueSuffix(): string {
  const cryptoApi = globalThis.crypto;
  if (typeof cryptoApi?.randomUUID === 'function') {
    return cryptoApi.randomUUID();
  }

  const bytes = new Uint32Array(2);
  cryptoApi?.getRandomValues?.(bytes);
  return `${Date.now().toString(36)}_${bytes[0].toString(36)}${bytes[1].toString(36)}_${aurabotIdCounter++}`;
}

function generateSessionId(): string {
  return `session_${generateUniqueSuffix()}`;
}

function generateMessageId(): string {
  return `msg_${generateUniqueSuffix()}`;
}

const LAST_CONVERSATION_KEY = 'aurabot.lastConversationId';

function rememberConversationId(conversationId: number | null) {
  if (typeof window === 'undefined') return;
  if (conversationId == null) {
    window.localStorage.removeItem(LAST_CONVERSATION_KEY);
    return;
  }
  window.localStorage.setItem(LAST_CONVERSATION_KEY, String(conversationId));
}

const defaultPageContext: PageContext = {
  pageType: 'custom',
  pageKey: '/',
  modelCode: '',
  breadcrumb: [],
};

const initialState: AuraBotState = {
  panelState: 'collapsed',
  sessionId: generateSessionId(),
  currentConversationId: null,
  messages: [],
  isLoading: false,
  pageContext: defaultPageContext,
  inputValue: '',
  selectedAgentCode: 'aurabot',
  selectedKnowledgeBaseIds: [],
  knowledgeBases: [],
};

/**
 * Map a persisted {@link AuraBotConversationMessage} row to one or more
 * {@link SimpleMessage}s. D.1 (2026-05-07) added the array return shape so a
 * single assistant row that carries Anthropic Extended Thinking prose
 * ({@code thinkingContent}) emits two ordered messages: the thinking pane
 * first (rendered collapsed by default by {@code ThinkingBlock}), then the
 * final assistant text. This mirrors the live SSE order — Anthropic emits
 * thinking blocks before the answer text — so the rendered conversation
 * looks identical whether it came in over SSE or hydrated from history.
 */
export function toSimpleMessages(message: AuraBotConversationMessage): SimpleMessage[] {
  const sender: SimpleMessage['sender'] =
    message.sender === 'user' ? 'user' : message.sender === 'system' ? 'system' : 'bot';

  const normalizedType: SimpleMessage['type'] =
    message.type === 'system'
      ? 'error'
      : message.type === 'ai_response' || message.type === 'text'
        ? 'text'
        : 'text';

  const baseTimestamp = new Date(message.createdAt).getTime();
  const out: SimpleMessage[] = [];

  // D.1: surface persisted thinking on assistant rows. We deliberately keep
  // it null-safe — empty strings are filtered server-side, but a defensive
  // check here prevents an empty-string column drift from ever rendering an
  // empty reasoning pane in the UI.
  if (
    sender === 'bot' &&
    typeof message.thinkingContent === 'string' &&
    message.thinkingContent.length > 0
  ) {
    out.push({
      id: `db-${message.id}-thinking`,
      type: 'thinking',
      sender,
      // 1ms before the answer so render order matches the live SSE order
      timestamp: baseTimestamp - 1,
      content: message.thinkingContent,
      thinkingSignature: message.thinkingSignature || undefined,
    });
  }

  out.push({
    id: `db-${message.id}`,
    type: normalizedType,
    sender,
    timestamp: baseTimestamp,
    content: message.content || '',
    traceId: message.traceId || undefined,
    retrievalEvidence: message.retrievalEvidence,
  });
  for (const [index, contract] of (message.resultContracts ?? []).entries()) {
    // Draft fields belong to the transient form receipt, never a raw protocol card.
    if (contract.skillCode === 'platform.fill_form' && contract.data?.action === 'form_fill') continue;
    out.push({
      id: `db-${message.id}-result-${index}`,
      type: 'result_contract',
      sender,
      timestamp: baseTimestamp,
      content: '',
      resultContract: contract,
    });
  }
  return out;
}

function toSessionSummary(item: AuraBotConversationItem): AuraBotSessionSummary {
  const updatedAt = item.updatedAt ? new Date(item.updatedAt).getTime() : Date.now();
  return {
    sessionId: String(item.conversationId),
    conversationId: item.conversationId,
    title: item.title,
    createdAt: updatedAt,
    updatedAt,
    messageCount: item.messageCount,
    selectedAgentCode: item.agentCode,
    lastMessagePreview: item.lastMessagePreview || '',
  };
}

function auraBotReducer(state: AuraBotState, action: AuraBotAction): AuraBotState {
  switch (action.type) {
    case 'set_panel_state':
      return { ...state, panelState: action.payload };

    case 'toggle_panel':
      return {
        ...state,
        panelState: state.panelState === 'collapsed' ? 'expanded' : 'collapsed',
      };

    case 'add_message':
      return { ...state, messages: [...state.messages, action.payload] };

    case 'update_message':
      return {
        ...state,
        messages: state.messages.map((msg) =>
          msg.id === action.payload.id
            ? {
                ...msg,
                ...(action.payload.content !== undefined
                  ? { content: action.payload.content }
                  : {}),
                ...(action.payload.type !== undefined ? { type: action.payload.type } : {}),
                ...(action.payload.traceId !== undefined
                  ? { traceId: action.payload.traceId }
                  : {}),
                ...(action.payload.retrievalEvidence !== undefined
                  ? { retrievalEvidence: action.payload.retrievalEvidence }
                  : {}),
              }
            : msg,
        ),
      };

    case 'append_message_content':
      return {
        ...state,
        messages: state.messages.map((msg) =>
          msg.id === action.payload.id
            ? { ...msg, content: msg.content + action.payload.chunk }
            : msg,
        ),
      };

    case 'add_tool_message': {
      const toolId = action.payload.toolId;
      const existing = toolId ? state.messages.findIndex(message => message.toolId === toolId) : -1;
      if (existing < 0) return { ...state, messages: [...state.messages, action.payload] };
      return { ...state, messages: state.messages.map((message, index) =>
        index === existing ? action.payload : message).filter((message, index) =>
        !toolId || message.toolId !== toolId || index === existing) };
    }

    case 'update_tool_message':
      return {
        ...state,
        messages: state.messages.map((msg) =>
          msg.toolId === action.payload.toolId ? { ...msg, ...action.payload.updates } : msg,
        ),
      };

    case 'clear_messages':
      return { ...state, messages: [] };

    case 'set_input_value':
      return { ...state, inputValue: action.payload };

    case 'set_page_context':
      return { ...state, pageContext: action.payload };

    case 'set_loading':
      return { ...state, isLoading: action.payload };

    case 'set_selected_agent':
      if (state.selectedAgentCode === action.payload) return state;
      return {
        ...state,
        selectedAgentCode: action.payload,
        // Start a new session when switching agents
        sessionId: generateSessionId(),
        currentConversationId: null,
        messages: [],
        inputValue: '',
      };

    case 'new_session':
      return {
        ...state,
        sessionId: generateSessionId(),
        currentConversationId: null,
        messages: [],
        inputValue: '',
      };

    case 'hydrate_session':
      return {
        ...state,
        sessionId: action.payload.sessionId,
        currentConversationId: action.payload.conversationId,
        messages: action.payload.messages,
        selectedAgentCode: action.payload.selectedAgentCode,
        inputValue: '',
      };

    case 'set_current_conversation':
      return { ...state, currentConversationId: action.payload };

    case 'toggle_knowledge_base': {
      const kbId = action.payload;
      const current = state.selectedKnowledgeBaseIds;
      const next = current.includes(kbId)
        ? current.filter((id) => id !== kbId)
        : [...current, kbId];
      return { ...state, selectedKnowledgeBaseIds: next };
    }

    case 'set_knowledge_bases':
      return { ...state, knowledgeBases: action.payload };

    default:
      return state;
  }
}

// ============================================================================
// Context
// ============================================================================


/**
 * P1: image attachment carried alongside a user message. Each entry is the
 * raw base64-encoded bytes (no data: URI prefix) plus the original mediaType
 * — the backend rebuilds the Anthropic Messages API content blocks from these
 * fields. {@code name} is purely cosmetic for the bubble preview.
 */
export interface ChatImageAttachment {
  /** MIME type — image/jpeg, image/png, image/gif, image/webp. */
  mediaType: string;
  /** Raw base64 string, no {@code data:image/...;base64,} prefix. */
  data: string;
  /** Original file name for the chip preview (optional). */
  name?: string;
}

interface AuraBotContextValue {
  hasActiveForm?: boolean;
  formFillNotice?: string;
  formFillNoticeRole?: 'status' | 'alert';
  formFillReceipt?: { result: FormFillResult; fields: FormFillField[] };
  undoFormFill?: () => void;
  executionState?: 'idle' | 'checking' | 'running' | 'unavailable';
  reloadExecutionState?: () => void;
  state: AuraBotState;
  sessions: AuraBotSessionSummary[];
  openPanel: () => void;
  closePanel: () => void;
  togglePanel: () => void;
  sendMessage: (
    content: string,
    attachments?: ChatImageAttachment[],
    analyticsExecution?: { adoptionPid: string; requestId: string },
  ) => void;
  registerFormFillTarget: (target: FormFillTarget) => () => void;
  confirmTool: (toolId: string) => void;
  cancelTool: (toolId: string) => void;
  clearMessages: () => void;
  newSession: () => void;
  selectSession: (sessionId: string) => void | Promise<void>;
  restoreAgentSession: (agentCode: string) => Promise<void>;
  openConversation: (agentCode: string, conversationId: number) => Promise<void>;
  deleteSession: (sessionId: string) => void | Promise<void>;
  setInputValue: (value: string) => void;
  setPageContext: (ctx: Partial<PageContext>) => void;
  setSelectedAgent: (agentCode: string) => void;
  toggleKnowledgeBase: (kbPid: string) => void;
}

export const AuraBotCtx = createContext<AuraBotContextValue | null>(null);

// ============================================================================
// Route-based PageContext derivation
// ============================================================================

/**
 * /p/:pageKey routes carry the PAGE key ({model_code}_list on lists); scene
 * tables key by bare model code. Keep in lockstep with usePageContext.ts's
 * deriveContextFromRoute — two derivation sites exist (provider + hook); a
 * consolidation is platform debt.
 */
function toModelCode(pageKey: string): string {
  return pageKey.replace(/_(list|form|detail)$/, '');
}

function derivePageContextFromRoute(
  pathname: string,
  params: Record<string, string | undefined>,
): PageContext {
  const normalizedPath = pathname.replace(/\/+$/, '') || '/';

  if (normalizedPath === '/quality/defects') {
    return {
      pageType: 'list',
      pageKey: 'qc_defect_record',
      modelCode: 'qc_defect_record',
      breadcrumb: ['质量管理', '缺陷记录'],
    };
  }

  // /p/:pageKey/view/:recordPid → detail
  if (pathname.match(/^\/p\/(?:c\/)?[^/]+\/view\/[^/]+/)) {
    const pageKey = params.pageKey || '';
    const { recordPid } = params;
    return {
      pageType: 'detail',
      pageKey,
      modelCode: toModelCode(pageKey),
      recordPid,
      breadcrumb: [pageKey],
    };
  }

  // /p/:pageKey/edit/:recordPid → form (edit)
  if (pathname.match(/^\/p\/(?:c\/)?[^/]+\/edit\/[^/]+/)) {
    const pageKey = params.pageKey || '';
    const { recordPid } = params;
    return {
      pageType: 'form',
      pageKey,
      modelCode: toModelCode(pageKey),
      recordPid,
      breadcrumb: [pageKey],
    };
  }

  // /p/:pageKey/new → form (create)
  if (pathname.match(/^\/p\/(?:c\/)?[^/]+\/new/)) {
    const pageKey = params.pageKey || '';
    return {
      pageType: 'form',
      pageKey,
      modelCode: toModelCode(pageKey),
      breadcrumb: [pageKey],
    };
  }

  // /p/:pageKey → list
  if (pathname.match(/^\/p\/(?:c\/)?[^/]+$/)) {
    const pageKey = params.pageKey || '';
    return {
      pageType: 'list',
      pageKey,
      modelCode: toModelCode(pageKey),
      breadcrumb: [pageKey],
    };
  }

  // Dashboard pages
  if (pathname.includes('dashboard') || pathname.startsWith('/reports')) {
    return {
      pageType: 'dashboard',
      pageKey: pathname.split('/').pop() || 'dashboard',
      modelCode: '',
      breadcrumb: ['Dashboard'],
    };
  }

  // Default: custom page
  return {
    pageType: 'custom',
    pageKey: pathname,
    modelCode: '',
    breadcrumb: pathname.split('/').filter(Boolean),
  };
}

// ============================================================================
// Provider Component
// ============================================================================

export interface AuraBotProviderProps {
  children: React.ReactNode;
}

export function AuraBotProvider({ children }: AuraBotProviderProps) {
  const { locale, t } = useI18n();
  const { agent } = useApplicationCapabilities();
  const [state, dispatch] = useReducer(auraBotReducer, initialState);
  const [sessions, setSessions] = React.useState<AuraBotSessionSummary[]>([]);
  const [executionState, setExecutionState] = React.useState<'idle' | 'checking' | 'running' | 'unavailable'>('idle');
  const executionStateRef = useRef(executionState);
  const [executionCheck, setExecutionCheck] = React.useState(0);
  const location = useLocation();
  const params = useParams();
  const { pageKey } = params;
  const recordPid = params.recordPid ?? params.recordId;
  const formFillTargetRef = useRef<FormFillTarget | null>(null);
  const formFillTargetsRef = useRef<FormFillTarget[]>([]);
  const [activeFormTarget, setActiveFormTarget] = React.useState<FormFillTarget | null>(null);
  const [formFillNotice, setFormFillNotice] = React.useState('');
  const [formFillNoticeRole, setFormFillNoticeRole] = React.useState<'status' | 'alert'>('alert');
  const [formFillReceipt, setFormFillReceipt] = React.useState<{
    target: FormFillTarget; sessionId: string; result: FormFillResult; fields: FormFillField[];
  } | null>(null);
  useEffect(() => { setFormFillReceipt(null); setFormFillNotice(''); }, [state.sessionId]);

  // History responses may arrive after a new turn, agent selection or explicit reset.
  // Read the live session as well as the eager conversation ref before hydrating.
  const stateRef = useRef(state);
  stateRef.current = state;
  const currentConversationIdRef = useRef(state.currentConversationId);
  useEffect(() => {
    currentConversationIdRef.current = state.currentConversationId;
  }, [state.currentConversationId]);

  useEffect(() => {
    const conversationId = state.currentConversationId;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let sawRunning = false;
    const update = (next: typeof executionState) => { executionStateRef.current = next; setExecutionState(next); };
    const current = () => !cancelled && currentConversationIdRef.current === conversationId
      && stateRef.current.currentConversationId === conversationId;
    if (agent !== 'installed' || !conversationId || state.isLoading) {
      update('idle'); return;
    }
    update('checking');
    const check = async () => {
      try {
        const result = await auraBotApi.getConversationExecution(conversationId);
        if (!current()) return;
        if (result.state === 'running') {
          sawRunning = true; update('running');
          timer = setTimeout(() => { void check(); }, 1000);
          return;
        }
        // The SSE confirmation may arrive before the server releases its conversation lease.
        // History has no actionable pendingTurnId and cannot replace this local decision.
        const pendingDecision = () => stateRef.current.messages.some(message =>
          message.pendingTurnId && (message.type === 'confirm_card' || message.type === 'skill_preview_card'));
        const recovery = result.decision;
        let restored = stateRef.current.messages;
        if (sawRunning && !pendingDecision()) {
          // Only recover a remotely executing turn. Never overwrite a local streaming response.
          const history = await auraBotApi.getConversationMessages(conversationId);
          if (!current() || stateRef.current.isLoading) return;
          if (pendingDecision()) { update('idle'); return; }
          restored = history.flatMap(toSimpleMessages);
          dispatch({ type: 'hydrate_session', payload: {
            sessionId: stateRef.current.sessionId, conversationId,
            messages: restored, selectedAgentCode: stateRef.current.selectedAgentCode,
          } });
        }
        // Only restore a server-backed history. Never append an old receipt to a new live turn.
        if (recovery && !stateRef.current.isLoading && !pendingDecision()
            && restored.length && restored.every(m => m.id.startsWith('db-'))) {
          const recovered: SimpleMessage = {
            id: 'decision-' + conversationId, type: 'error', sender: 'system', timestamp: Date.now(),
            content: recovery.status === 'denied'
              ? (locale.startsWith('zh') ? '权限已变化，不能继续办理。' : 'Your access has changed.')
              : (locale.startsWith('zh') ? '执行结果尚未核实，请先核对记录，勿重复提交。' : 'Verify the record before resubmitting.'),
          };
          if (recovery.status === 'pending') {
            Object.assign(recovered, { type: 'confirm_card', pendingTurnId: recovery.pendingTurnId,
              toolId: recovery.toolId, toolName: recovery.toolName, toolInput: recovery.input,
              timestamp: Number(recovery.createdAt), content: '' });
          } else if (recovery.status === 'created') {
            if (restored.some(m => m.resultContract?.data?.recordPid === recovery.data.recordPid)) {
              update('idle'); return;
            }
            recovered.type = 'result_contract';
            recovered.sender = 'bot';
            recovered.content = '';
            recovered.timestamp = Number(recovery.createdAt);
            recovered.resultContract = { outputType: 'structured_result', actionability: 'read_only',
              status: 'success', skillCode: recovery.toolName, data: recovery.data };
          }
          dispatch({type: 'add_tool_message', payload: recovered});
        }
        update('idle');
      } catch {
        if (current()) update('unavailable');
      }
    };
    void check();
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [state.currentConversationId, state.isLoading, agent, executionCheck, locale]);

  const refreshConversations = useCallback(async (expectedAgentCode?: string) => {
    const requestedSessionId = stateRef.current.sessionId;
    try {
      const items = await auraBotApi.listConversations();
      const summaries = items.map(toSessionSummary);
      setSessions(summaries);
      if (
        !currentConversationIdRef.current &&
        summaries.length > 0 &&
        shouldAutoHydrateConversation(stateRef.current, requestedSessionId)
      ) {
        // Only auto-restore when we have an explicit remembered conversation id
        // that still exists on the server. Avoid arbitrarily resuming a random
        // historical conversation (breaks welcome-state UX and E2E tests that
        // expect a fresh panel after each reset).
        const preferredConversationId =
          typeof window !== 'undefined'
            ? Number(window.localStorage.getItem(LAST_CONVERSATION_KEY) || '')
            : NaN;
        const target = Number.isFinite(preferredConversationId)
          ? summaries.find((item) => item.conversationId === preferredConversationId
              && (!expectedAgentCode || item.selectedAgentCode === expectedAgentCode))
          : undefined;
        if (target) {
          const messages = await auraBotApi.getConversationMessages(target.conversationId);
          if (currentConversationIdRef.current != null
              || !shouldAutoHydrateConversation(stateRef.current, requestedSessionId)
              || (expectedAgentCode && stateRef.current.selectedAgentCode !== expectedAgentCode)) return;
          dispatch({
            type: 'hydrate_session',
            payload: {
              sessionId: generateSessionId(),
              conversationId: target.conversationId,
              messages: messages.flatMap(toSimpleMessages),
              selectedAgentCode: target.selectedAgentCode,
            },
          });
        }
      }
    } catch (error) {
      // Conversation history unavailable — keep in-memory state only
 console.warn('[AuraBotProvider] previously-silent catch', error);    }
    // Restoration reads live state so callers can keep a stable action identity.
  }, []);

  useEffect(() => {
    if (agent !== 'installed' || state.panelState !== 'expanded') return;
    refreshConversations();
  }, [state.panelState, refreshConversations, agent]);

  useEffect(() => {
    if (state.currentConversationId !== null) rememberConversationId(state.currentConversationId);
  }, [state.currentConversationId]);

  // Sync pageContext from route changes
  useEffect(() => {
    const ctx = derivePageContextFromRoute(location.pathname, { pageKey, recordPid });
    dispatch({ type: 'set_page_context', payload: ctx });
  }, [location.pathname, pageKey, recordPid]);

  // Panel actions
  const openPanel = useCallback(() => {
    if (agent !== 'installed') return;
    dispatch({ type: 'set_panel_state', payload: 'expanded' });
  }, [agent]);

  const closePanel = useCallback(() => {
    dispatch({ type: 'set_panel_state', payload: 'collapsed' });
  }, []);

  const togglePanel = useCallback(() => {
    if (agent !== 'installed') return;
    dispatch({ type: 'toggle_panel' });
  }, [agent]);

  // Message actions
  const clearMessages = useCallback(() => {
    setFormFillReceipt(null);
    setFormFillNotice('');
    dispatch({ type: 'clear_messages' });
  }, []);

  // Input
  const setInputValue = useCallback((value: string) => {
    dispatch({ type: 'set_input_value', payload: value });
  }, []);

  // Session
  const newSession = useCallback(() => {
    rememberConversationId(null);
    dispatch({ type: 'new_session' });
  }, []);

  const openConversation = useCallback(async (agentCode: string, conversationId: number) => {
    const requestedSessionId = stateRef.current.sessionId;
    const owned = await auraBotApi.listConversations();
    const target = owned.find(item => item.conversationId === conversationId && item.agentCode === agentCode);
    if (!target) throw new Error('Conversation is not available to this account');
    const history = await auraBotApi.getConversationMessages(conversationId);
    if (stateRef.current.sessionId !== requestedSessionId || stateRef.current.selectedAgentCode !== agentCode) return;
    setSessions(owned.map(toSessionSummary));
    dispatch({ type: 'hydrate_session', payload: {
      sessionId: generateSessionId(), conversationId, messages: history.flatMap(toSimpleMessages), selectedAgentCode: agentCode,
    } });
    rememberConversationId(conversationId);
  }, []);

  const selectSession = useCallback(
    async (sessionId: string) => {
      const session = sessions.find((item) => item.sessionId === sessionId);
      if (!session) return;
      const messages = await auraBotApi.getConversationMessages(session.conversationId);
      dispatch({
        type: 'hydrate_session',
        payload: {
          sessionId: generateSessionId(),
          conversationId: session.conversationId,
          messages: messages.flatMap(toSimpleMessages),
          selectedAgentCode: session.selectedAgentCode,
        },
      });
      rememberConversationId(session.conversationId);
    },
    [sessions],
  );

  const deleteSession = useCallback(
    async (sessionId: string) => {
      setSessions((prev) => prev.filter((item) => item.sessionId !== sessionId));
      if (String(state.currentConversationId ?? '') === sessionId) {
        rememberConversationId(null);
        dispatch({ type: 'new_session' });
      }
    },
    [state.currentConversationId],
  );

  // Agent selector
  const setSelectedAgent = useCallback((agentCode: string) => {
    dispatch({ type: 'set_selected_agent', payload: agentCode });
  }, []);

  // Knowledge base selector
  const toggleKnowledgeBase = useCallback((kbPid: string) => {
    dispatch({ type: 'toggle_knowledge_base', payload: kbPid });
  }, []);

  const canReadKnowledge = usePermission('ai.knowledge.read');
  // Load knowledge bases when panel expands
  useEffect(() => {
    if (agent !== 'installed' || state.panelState !== 'expanded') return;
    if (!canReadKnowledge) {
      dispatch({ type: 'set_knowledge_bases', payload: [] });
      return;
    }
    const loadKbs = async () => {
      try {
        const res = await agentFetch('/api/ai/knowledge', { credentials: 'include' });
        if (!res.ok) return;
        const json = await res.json();
        const kbs: KnowledgeBaseInfo[] = (json?.data || [])
          .filter((kb: any) => kb.status === 'active')
          .map((kb: any) => ({
            pid: kb.pid,
            name: kb.name,
            status: kb.status,
            docCount: kb.docCount || 0,
          }));
        dispatch({ type: 'set_knowledge_bases', payload: kbs });
      } catch (error) {
        // KB list unavailable — no-op
 console.warn('[AuraBotProvider] previously-silent catch', error);      }
    };
    loadKbs();
  }, [state.panelState, agent, canReadKnowledge]);

  // PageContext (manual override)
  const setPageContext = useCallback(
    (ctx: Partial<PageContext>) => {
      dispatch({
        type: 'set_page_context',
        payload: { ...state.pageContext, ...ctx } as PageContext,
      });
    },
    [state.pageContext],
  );

  const ensureConversation = useCallback(async () => {
    if (state.currentConversationId != null) {
      return {
        conversationId: state.currentConversationId,
        agentCode: state.selectedAgentCode,
      };
    }

    const conversation = await auraBotApi.ensureConversation(state.selectedAgentCode, true);
    const summary = toSessionSummary(conversation);
    setSessions((prev) => {
      const filtered = prev.filter((item) => item.conversationId !== summary.conversationId);
      return [summary, ...filtered];
    });
    rememberConversationId(summary.conversationId);
    currentConversationIdRef.current = summary.conversationId;
    dispatch({ type: 'set_current_conversation', payload: summary.conversationId });
    return {
      conversationId: summary.conversationId,
      agentCode: summary.selectedAgentCode,
    };
  }, [state.currentConversationId, state.selectedAgentCode]);

  // Phase B.1: persistAssistantMessage and the appendUserMessage path were
  // deleted. The server now writes both inbound (sender_type=human) and
  // outbound (sender_type=agent) rows from /chat/stream itself via
  // AuraBotTurnPersistence. We just refresh the conversation list after the
  // stream so the new rows render.

  // Send message — wired to SSE streaming
  const sendMessage = useCallback(
    async (
      content: string,
      attachments?: ChatImageAttachment[],
      analyticsExecution?: { adoptionPid: string; requestId: string },
    ) => {
      const analyticsError =
        locale === 'zh-CN'
          ? '执行未完成。请刷新建议并检查权限后重试；已有任务的状态以服务器记录为准。'
          : 'Execution did not complete. Refresh suggestions and check permissions before retrying; server records determine the state of an existing task.';
      const hasAttachments = !!attachments && attachments.length > 0;
      // Allow empty text when image attachments are present — the model can
      // still answer the implicit "what is this?". Without attachments, we
      // keep the original gating so blank Enter presses are no-ops.
      if (!hasAttachments && !content.trim()) return;
      if (state.isLoading || executionStateRef.current !== 'idle') return;

      const fillTarget = formFillTargetRef.current;
      const fillTargetId = fillTarget?.snapshot().targetId;
      const explicitFormFill = isExplicitFormFillRequest(content);
      const feedback = (key: string, zh: string, en: string) => t(key, undefined, locale.startsWith('zh') ? zh : en);
      setFormFillNotice('');
      setFormFillNoticeRole('alert');
      if (explicitFormFill) setFormFillReceipt(null);
      if (explicitFormFill && (!fillTarget || !fillTarget.undo)) {
        setFormFillNotice(feedback('aurabot.formFill.noForm', '请先打开可编辑表单，再要求填写当前表单。', 'Open an editable form before requesting a draft fill.'));
        return;
      }
      if (explicitFormFill && state.selectedAgentCode !== 'aurabot') {
        setFormFillNotice(feedback('aurabot.formFill.platformOnly', '当前表单填写使用平台助手，请在上方选择 AuraBot 后重新发送。', 'Select AuraBot above to fill the current form draft.'));
        return;
      }
      const formFill = explicitFormFill ? fillTarget!.snapshot() : undefined;
      if (formFill) {
        formFill.fields = formFill.fields.filter(field => !field.locked);
        if (!formFill.fields.length || hasAttachments || analyticsExecution) {
          setFormFillNotice(feedback('aurabot.formFill.unavailable', '当前无法填写草稿，请确认有可编辑字段并提供文字纪要。', 'Draft fill requires editable fields and text notes.'));
          return;
        }
      }
      const proposals: Record<string, unknown> = Object.create(null);
      const reviews: Record<string, FormFillReview> = Object.create(null);
      const seenFillTools = new Set<string>();
      let fillFailed = false;
      let receivedFill = false;
      const fillError = () => feedback('aurabot.formFill.failed', '本次未填写草稿。请核对原文依据后重新发起，已有内容保持不变。', 'The draft was not filled. Check the source text and send a new request; existing values are unchanged.');
      const { conversationId } = await ensureConversation();

      // userMsgId doubles as the server-side dedup key (clientMsgId on
      // ChatRequest) so retrying a failed POST does not insert duplicate rows.
      const userMsgId = generateMessageId();
      dispatch({
        type: 'add_message',
        payload: { id: userMsgId, type: 'text', sender: 'user', timestamp: Date.now(), content },
      });
      dispatch({ type: 'set_input_value', payload: '' });
      dispatch({ type: 'set_loading', payload: true });

      // Add empty bot message (will be filled by SSE chunks)
      const botMsgId = generateMessageId();
      dispatch({
        type: 'add_message',
        payload: { id: botMsgId, type: 'text', sender: 'bot', timestamp: Date.now(), content: '' },
      });

      try {
        await auraBotApi.chatStream(
          {
            sessionId: state.sessionId,
            message: content,
            agentCode: state.selectedAgentCode,
            pageContext: state.pageContext.pageType === 'list'
              ? { ...state.pageContext, kind: 'list', listScope: currentListScope(state.pageContext.modelCode) }
              : state.pageContext,
            // Phase B.1: server-side persistence wiring.
            conversationId,
            clientMsgId: userMsgId,
            analyticsExecution,
            formFill,
            knowledgeBaseIds:
              state.selectedKnowledgeBaseIds.length > 0
                ? state.selectedKnowledgeBaseIds
                : undefined,
            history: state.messages
              .filter((m) => m.type === 'text' && m.content)
              .slice(-10)
              .map((m) => ({
                role: m.sender === 'user' ? 'user' : 'assistant',
                content: m.content,
              })),
            // P1 — Vision: image attachments from the AuraBotChat paperclip.
            // Forwarded as-is; the backend translates these into Anthropic
            // Messages API image content blocks. Omitted when empty so the
            // wire shape stays byte-identical with the pre-P1 baseline.
            attachments: hasAttachments ? attachments : undefined,
          },
          {
            onChunk: (chunk: string) => {
              dispatch({ type: 'append_message_content', payload: { id: botMsgId, chunk } });
            },
            onDone: (fullContent: string, traceId?: string) => {
              if (fullContent) {
                dispatch({
                  type: 'update_message',
                  payload: { id: botMsgId, content: fullContent, traceId },
                });
              } else if (traceId) {
                dispatch({ type: 'update_message', payload: { id: botMsgId, traceId } });
              }
              dispatch({ type: 'set_loading', payload: false });
              // Phase B.1: server already persisted the outbound row; just
              // refresh the conversation list so the UI sees the new rows.
              refreshConversations().catch(() => {});
            },
            onError: (error: string, traceId?: string) => {
              if (explicitFormFill) fillFailed = true;
              dispatch({
                type: 'update_message',
                payload: {
                  id: botMsgId,
                  type: 'error',
                  content: explicitFormFill ? fillError() : analyticsExecution ? analyticsError : error,
                  traceId,
                },
              });
              dispatch({ type: 'set_loading', payload: false });
              refreshConversations().catch(() => {});
            },
            onToolStart: (toolId: string, toolName: string, input: Record<string, any>) => {
              if (explicitFormFill) return;
              dispatch({
                type: 'add_tool_message',
                payload: {
                  id: `tool-${toolId}`,
                  type: 'tool_loading',
                  sender: 'system',
                  timestamp: Date.now(),
                  content: `正在查询 ${toolName.replace(/^(nq__|cmd__|builtin__)/, '')}...`,
                  toolId,
                  toolName,
                  toolInput: input,
                },
              });
            },
            onToolResult: (toolId: string, result: Record<string, any>, _success: boolean) => {
              const data = result?.data || result;
              if (explicitFormFill) {
                if (seenFillTools.has(toolId)) return;
                seenFillTools.add(toolId);
                const allowed = new Set(formFill!.fields.map(field => field.code));
                if (!_success || data?.action !== 'form_fill' || !data.fields || !data.reviews
                    || !Object.keys(data.fields).every(code => allowed.has(code) && data.reviews[code]?.status === 'supported')
                    || !Object.entries(data.reviews).every(([code, review]: [string, any]) => allowed.has(code)
                      && ['supported', 'ambiguous'].includes(review?.status)
                      && typeof review?.quote === 'string' && review.quote.trim() && content.includes(review.quote))) {
                  fillFailed = true;
                  return;
                }
                Object.assign(proposals, data.fields);
                Object.assign(reviews, data.reviews);
                receivedFill = Object.keys(proposals).length > 0 || Object.keys(reviews).length > 0;
                return;
              }
              dispatch({
                type: 'update_tool_message',
                payload: {
                  toolId,
                  updates: { type: 'tool_result', content: '', toolResult: result, toolSuccess: _success },
                },
              });
              // Ordinary conversation never authorizes draft mutation.
            },
            onResultContract: (contract) => {
              if (explicitFormFill) return;
              dispatch({
                type: 'add_tool_message',
                payload: {
                  id: `rc-${generateUniqueSuffix()}`,
                  type: 'result_contract',
                  sender: 'bot',
                  timestamp: Date.now(),
                  content: contract.textSummary ?? '',
                  resultContract: contract,
                },
              });
            },
            onRetrievalEvidence: (evidence) => {
              dispatch({
                type: 'update_message',
                payload: { id: botMsgId, retrievalEvidence: evidence },
              });
            },
            onThinking: (content: string, tokens: number, signature?: string) => {
              // P0-2: Anthropic Extended Thinking. Each thinking content block
              // becomes its own collapsible card in the chat surface (rendered
              // by ThinkingBlock). The bot text bubble that follows still
              // receives the streamed text via onChunk, so the user sees
              // "[reasoning toggle] [final answer]" as separate UI entries.
              dispatch({
                type: 'add_message',
                payload: {
                  id: `thinking-${generateUniqueSuffix()}`,
                  type: 'thinking',
                  sender: 'bot',
                  timestamp: Date.now(),
                  content,
                  thinkingTokens: tokens,
                  thinkingSignature: signature,
                },
              });
            },
            onConfirmRequired: (
              toolId: string,
              toolName: string,
              description: string,
              input: Record<string, any>,
              pendingTurnId: string,
              extension?: Record<string, any>,
            ) => {
              if (explicitFormFill) { fillFailed = true; return; }
              // C-5 T7: detect skill confirmations and route to
              // SkillPreviewCard instead of generic ConfirmCard. Backend
              // sets extension._aurabot_skill=true; we treat a colon in the
              // toolName as a backup heuristic (skills register as
              // {plugin}:{skill}).
              const isSkill =
                extension?._aurabot_skill === true ||
                (typeof toolName === 'string' && toolName.includes(':'));
              if (isSkill) {
                dispatch({
                  type: 'add_tool_message',
                  payload: {
                    id: `skill-${toolId}`,
                    type: 'skill_preview_card',
                    sender: 'system',
                    timestamp: Date.now(),
                    content: description,
                    toolId,
                    toolName,
                    toolInput: input,
                    pendingTurnId,
                    skillName: (extension?.skillName as string | undefined) ?? toolName,
                    skillPreview: (extension?.preview as Record<string, any> | undefined) ?? {},
                    previewToken: (extension?.previewToken as string | undefined) ?? '',
                    riskLevel: (extension?.riskLevel as string | undefined) ?? 'MEDIUM',
                  },
                });
                dispatch({ type: 'set_loading', payload: false });
                return;
              }
              // Phase B.6: capture pendingTurnId on the confirm card so
              // confirmTool / cancelTool can echo it back to /execute.
              dispatch({
                type: 'add_tool_message',
                payload: {
                  id: `confirm-${toolId}`,
                  type: 'confirm_card',
                  sender: 'system',
                  timestamp: Date.now(),
                  content: description,
                  toolId,
                  toolName,
                  toolInput: input,
                  pendingTurnId,
                },
              });
              dispatch({ type: 'set_loading', payload: false });
            },
          },
        );
        if (explicitFormFill) {
          if (fillFailed || !receivedFill) {
            setFormFillNotice(fillError());
          } else if (formFillTargetRef.current !== fillTarget || fillTarget!.snapshot().targetId !== fillTargetId
              || stateRef.current.sessionId !== state.sessionId) {
            setFormFillNotice(feedback('ai.fill.target_changed', '页面或会话已切换，本次结果未填入。', 'The page or conversation changed; no fields were filled.'));
          } else {
            const result = fillTarget!.apply(proposals, reviews, 'chat');
            setFormFillReceipt({ target: fillTarget!, sessionId: state.sessionId, result, fields: formFill!.fields });
          }
        }
      } catch (e: any) {
        dispatch({
          type: 'update_message',
          payload: {
            id: botMsgId,
            type: 'error',
            content: explicitFormFill ? fillError() : analyticsExecution ? analyticsError : e.message || 'Chat failed',
          },
        });
        dispatch({ type: 'set_loading', payload: false });
        // Phase B.1: server already attempted to persist; on transport failure
        // the row may not have been written, but we don't double-write from
        // the frontend. Refresh so any partial state shows up.
        refreshConversations().catch(() => {});
      }
    },
    [
      ensureConversation,
      refreshConversations,
      locale,
      t,
      state.isLoading,
      state.sessionId,
      state.selectedAgentCode,
      state.pageContext,
      state.messages,
      state.selectedKnowledgeBaseIds,
    ],
  );

  // Confirm a tool execution (user approved)
  const confirmTool = useCallback(
    async (toolId: string) => {
      let decisionFailed = false;
      let executionStarted = false;
      const failDecision = (error: string, traceId?: string, terminal = true) => {
        decisionFailed = true;
        const feedback = approvalDecisionFeedback(error);
        dispatch({ type: 'update_tool_message', payload: { toolId, updates: {
          type: 'error', content: t(feedback.key, undefined, locale.startsWith('zh') ? feedback.zh : feedback.en), traceId,
        } } });
        if (terminal) dispatch({ type: 'set_loading', payload: false });
      };
      // Update confirm card to show "executing"
      dispatch({
        type: 'update_tool_message',
        payload: { toolId, updates: { type: 'tool_loading', content: t('ai.approval.submitting', undefined, locale.startsWith('zh') ? '正在提交审批决定…' : 'Submitting approval decision…') } },
      });
      dispatch({ type: 'set_loading', payload: true });

      // Add empty bot message for the streaming response
      const botMsgId = 'bot-' + Date.now();
      dispatch({
        type: 'add_message',
        payload: { id: botMsgId, type: 'text', sender: 'bot', timestamp: Date.now(), content: '' },
      });

      // Phase B.6: pendingTurnId was stored on the confirm_card message when
      // the SSE confirm_required event arrived. Look it up by toolId so the
      // /execute call can target the correct suspended turn.
      // C-5 T7: skill_preview_card carries the same pendingTurnId field.
      const confirmCard = state.messages.find(
        (m) =>
          (m.type === 'confirm_card' || m.type === 'skill_preview_card') && m.toolId === toolId,
      );
      const pendingTurnId = confirmCard?.pendingTurnId ?? '';
      if (!pendingTurnId) {
        failDecision('Missing pending approval');
        return;
      }

      try {
        await auraBotApi.executeStream(
          { pendingTurnId, toolId, confirmed: true },
          {
            onChunk: (chunk: string) => {
              dispatch({ type: 'append_message_content', payload: { id: botMsgId, chunk } });
            },
            onToolStart: (tid: string, tname: string, input: Record<string, any>) => {
              if (tid === toolId) executionStarted = true;
              dispatch({
                type: 'add_tool_message',
                payload: {
                  id: `tool-${tid}`,
                  type: 'tool_loading',
                  sender: 'system',
                  timestamp: Date.now(),
                  content: `正在查询 ${tname.replace(/^(nq__|cmd__|builtin__)/, '')}...`,
                  toolId: tid,
                  toolName: tname,
                  toolInput: input,
                },
              });
            },
            onToolResult: (tid: string, result: Record<string, any>, _success: boolean) => {
              dispatch({
                type: 'update_tool_message',
                payload: {
                  toolId: tid,
                  updates: { type: 'tool_result', content: '', toolResult: result, toolSuccess: _success },
                },
              });
              if (_success === false && result?.approvalRequired !== true
                  && result?._aurabot_skill_pending !== true) {
                failDecision(result?.errorCode === 'TOOL_ACCESS_DENIED'
                  ? 'TOOL_ACCESS_DENIED' : 'TOOL_EXECUTION_FAILED', undefined, false);
              }
              // Form filling is draft-only and never resumes through business approval.
            },
            onResultContract: (contract) => {
              dispatch({
                type: 'add_tool_message',
                payload: {
                  id: `rc-${generateUniqueSuffix()}`,
                  type: 'result_contract', sender: 'bot', timestamp: Date.now(),
                  content: contract.textSummary ?? '', resultContract: contract,
                },
              });
            },
            onConfirmRequired: (
              tid: string,
              tname: string,
              desc: string,
              input: Record<string, any>,
              pendingTurnId: string,
              extension?: Record<string, any>,
            ) => {
              // Only supersede an unexecuted proposal. A later step may also need confirmation.
              if (!executionStarted && !decisionFailed) {
                decisionFailed = true;
                dispatch({ type: 'update_tool_message', payload: { toolId, updates: {
                  type: 'tool_cancelled', content: locale.startsWith('zh') ? '请核对新方案' : 'Review the revised proposal',
                } } });
              }
              // C-5 T7: route skill confirmations to SkillPreviewCard.
              const isSkill =
                extension?._aurabot_skill === true ||
                (typeof tname === 'string' && tname.includes(':'));
              if (isSkill) {
                dispatch({
                  type: 'add_tool_message',
                  payload: {
                    id: `skill-${tid}`,
                    type: 'skill_preview_card',
                    sender: 'system',
                    timestamp: Date.now(),
                    content: desc,
                    toolId: tid,
                    toolName: tname,
                    toolInput: input,
                    pendingTurnId,
                    skillName: (extension?.skillName as string | undefined) ?? tname,
                    skillPreview: (extension?.preview as Record<string, any> | undefined) ?? {},
                    previewToken: (extension?.previewToken as string | undefined) ?? '',
                    riskLevel: (extension?.riskLevel as string | undefined) ?? 'MEDIUM',
                  },
                });
                dispatch({ type: 'set_loading', payload: false });
                return;
              }
              dispatch({
                type: 'add_tool_message',
                payload: {
                  id: `confirm-${tid}`,
                  type: 'confirm_card',
                  sender: 'system',
                  timestamp: Date.now(),
                  content: desc,
                  toolId: tid,
                  toolName: tname,
                  toolInput: input,
                  pendingTurnId,
                },
              });
              dispatch({ type: 'set_loading', payload: false });
            },
            onDone: (full: string, traceId?: string) => {
              if (!decisionFailed) {
              dispatch({ type: 'update_tool_message', payload: { toolId, updates: { type: 'tool_executed', content: t('ai.approval.completed', undefined, locale.startsWith('zh') ? '已完成' : 'Completed') } } });
              }
              // Phase B.1 + Q-B1.3=β: /execute (resume) outbound persistence is
              // deferred to B.6, where /execute will go through
              // turnService.resumeTurn and AuraBotTurnPersistence will handle
              // the outbound row. Until then the resume path matches the Phase A
              // invariant of zero server-side persistence — frontend just
              // updates UI state.
              if (full) {
                dispatch({
                  type: 'update_message',
                  payload: { id: botMsgId, content: full, traceId },
                });
              } else if (traceId) {
                dispatch({ type: 'update_message', payload: { id: botMsgId, traceId } });
              }
              dispatch({ type: 'set_loading', payload: false });
            },
            onError: failDecision,
          },
        );
      } catch (error: unknown) {
        failDecision(error instanceof Error ? error.message : 'Execute failed');
      }
    },
    [state.messages, locale, t],
  );

  // Cancellation is acknowledged only after the existing server decision path completes.
  const cancelTool = useCallback(
    async (toolId: string) => {
      const confirmCard = state.messages.find(
        (m) => (m.type === 'confirm_card' || m.type === 'skill_preview_card') && m.toolId === toolId,
      );
      const pendingTurnId = confirmCard?.pendingTurnId;
      const failDecision = (error: string, traceId?: string) => {
        const feedback = approvalDecisionFeedback(error);
        dispatch({ type: 'update_tool_message', payload: { toolId, updates: {
          type: 'error', content: t(feedback.key, undefined, locale.startsWith('zh') ? feedback.zh : feedback.en), traceId,
        } } });
        dispatch({ type: 'set_loading', payload: false });
      };
      if (!pendingTurnId) { failDecision('Missing pending approval'); return; }
      dispatch({ type: 'update_tool_message', payload: { toolId, updates: {
        type: 'tool_loading', content: t('ai.approval.cancelling', undefined, locale.startsWith('zh') ? '正在提交取消决定…' : 'Submitting cancellation…'),
      } } });
      dispatch({ type: 'set_loading', payload: true });
      try {
        await auraBotApi.executeStream(
          { pendingTurnId, toolId, confirmed: false },
          {
            onChunk: () => {},
            onDone: () => {
              dispatch({ type: 'update_tool_message', payload: { toolId, updates: {
                type: 'tool_cancelled', content: t('ai.approval.cancelled', undefined, locale.startsWith('zh') ? '操作已取消' : 'Operation cancelled'),
              } } });
              dispatch({ type: 'set_loading', payload: false });
            },
            onError: failDecision,
          },
        );
      } catch (error: unknown) {
        failDecision(error instanceof Error ? error.message : 'Cancellation failed');
      }
    },
    [state.messages, locale, t],
  );

  // Keyboard shortcuts
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      // Cmd/Ctrl + J: Toggle panel
      if ((e.metaKey || e.ctrlKey) && (e.key.toLowerCase() === 'j' || e.code === 'KeyJ')) {
        e.preventDefault();
        togglePanel();
      }

      // A modal review owns Escape, including the interval before focus enters its portal.
      if (e.key === 'Escape' && state.panelState === 'expanded') {
        if (e.defaultPrevented || document.querySelector('[role="dialog"][data-state="open"]')) return;
        e.preventDefault();
        closePanel();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [togglePanel, closePanel, state.panelState]);

  const registerFormFillTarget = useCallback((target: FormFillTarget) => {
    formFillTargetsRef.current = [...formFillTargetsRef.current.filter((item) => item !== target), target];
    formFillTargetRef.current = target;
    setActiveFormTarget(target);
    setFormFillReceipt(null);
    setFormFillNotice('');
    return () => {
      formFillTargetsRef.current = formFillTargetsRef.current.filter((item) => item !== target);
      formFillTargetRef.current = formFillTargetsRef.current.at(-1) ?? null;
      setActiveFormTarget(formFillTargetRef.current);
      setFormFillReceipt(null);
      setFormFillNotice('');
    };
  }, []);

  // Bind the live form-fill register into the module-level backend adapter.
  // Bound during render (idempotent) so child DslFormFillProvider effects —
  // which run before this component's effects — already see the register;
  // before the provider mounts the adapter's registerTarget stays undefined,
  // mirroring the previous useAuraBotSafe-null behavior.
  useMemo(() => bindFormFillRegister(registerFormFillTarget), [registerFormFillTarget]);

  const value: AuraBotContextValue = {
    hasActiveForm: Boolean(activeFormTarget),
    formFillNotice,
    formFillNoticeRole,
    formFillReceipt: formFillReceipt?.target === activeFormTarget && formFillReceipt?.sessionId === state.sessionId
      ? { result: formFillReceipt.result, fields: formFillReceipt.fields } : undefined,
    undoFormFill: () => {
      if (formFillReceipt?.target !== formFillTargetRef.current || formFillReceipt?.sessionId !== state.sessionId) return;
      formFillReceipt.target.undo?.();
      setFormFillReceipt(null);
      setFormFillNoticeRole('status');
      setFormFillNotice(t('aurabot.formFill.undone', undefined, locale.startsWith('zh')
        ? '已撤销本次填写中未被人工改动的值，后续人工修改已保留。'
        : 'Undid this fill where values were unchanged; later manual edits were preserved.'));
    },
    state: { ...state, isLoading: state.isLoading || executionState !== 'idle' },
    executionState,
    reloadExecutionState: () => setExecutionCheck(n => n + 1),
    sessions,
    openPanel,
    closePanel,
    togglePanel,
    sendMessage,
    confirmTool,
    cancelTool,
    clearMessages,
    newSession,
    selectSession,
    restoreAgentSession: refreshConversations,
    openConversation,
    deleteSession,
    setInputValue,
    setPageContext,
    setSelectedAgent,
    toggleKnowledgeBase,
    registerFormFillTarget,
  };

  return <AuraBotCtx.Provider value={value}>{children}</AuraBotCtx.Provider>;
}

// ============================================================================
// Hook
// ============================================================================

export function useAuraBot(): AuraBotContextValue {
  const context = useContext(AuraBotCtx);
  if (!context) {
    throw new Error('useAuraBot must be used within AuraBotProvider');
  }
  return context;
}

/**
 * Returns true only when auto-hydration should proceed: the current session
 * matches the session that triggered the hydration request, no conversation
 * has been started yet, and the message list is still empty.
 */
export function shouldAutoHydrateConversation(
  state: {
    sessionId: string;
    currentConversationId: number | null;
    messages: { id: string }[];
    inputValue?: string;
    isLoading?: boolean;
  },
  requestedSessionId: string,
): boolean {
  return (
    state.sessionId === requestedSessionId &&
    state.currentConversationId === null &&
    !state.inputValue &&
    !state.isLoading &&
    state.messages.length === 0
  );
}

export type { PanelState, SimpleMessage, AuraBotState, AuraBotContextValue, KnowledgeBaseInfo };
export default AuraBotProvider;
