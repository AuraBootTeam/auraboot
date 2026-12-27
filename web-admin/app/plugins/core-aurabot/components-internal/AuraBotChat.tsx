/**
 * AuraBotChat
 *
 * Main chat interface component for AuraBot.
 * Includes message list, input area, and quick actions.
 *
 * @since 1.0.0
 */

import { usePermission } from '~/contexts/AuthContext';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import React, { useState, useCallback, useRef, useEffect, type KeyboardEvent } from 'react';
import {
  useAuraBot,
  type SimpleMessage,
  type ChatImageAttachment,
} from '../components-shell/AuraBotProvider';
import { useI18n } from '~/contexts/I18nContext';
import { useSmartText } from '~/utils/i18n';
import { ToolResultCard } from './ToolResultCard';
import { ChatBiResultCard } from './ChatBiResultCard';
import { hasCanonicalListResult, toolQueryPresentation } from './toolQueryPresentation';
import { ConfirmCard } from './ConfirmCard';
import { SkillPreviewCard } from '../components-shell/SkillPreviewCard';
import { ModelSuggestionCard } from './ModelSuggestionCard';
import { ResultContractView } from './ResultContractView';
import { ThinkingBlock } from './ThinkingBlock';
import { currentTurnNarrative } from './analysisReportDraft';
import { FormFillReceipt } from '~/framework/meta/rendering/pages/form/FormFillReceipt';

// ============================================================================
// Icons
// ============================================================================

function SendIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      <line x1="22" y1="2" x2="11" y2="13" />
      <polygon points="22 2 15 22 11 13 2 9 22 2" />
    </svg>
  );
}

function PaperclipIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      <path d="M21.44 11.05l-9.19 9.19a6 6 0 01-8.49-8.49l9.19-9.19a4 4 0 015.66 5.66l-9.2 9.19a2 2 0 01-2.83-2.83l8.49-8.48" />
    </svg>
  );
}

function BookIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
    >
      <path d="M4 19.5v-15A2.5 2.5 0 016.5 2H20v20H6.5a2.5 2.5 0 010-5H20" />
    </svg>
  );
}

function LoadingDots() {
  return (
    <span className="inline-flex items-center gap-1">
      <span
        className="h-1.5 w-1.5 animate-bounce rounded-full bg-blue-500"
        style={{ animationDelay: '0ms' }}
      />
      <span
        className="h-1.5 w-1.5 animate-bounce rounded-full bg-blue-500"
        style={{ animationDelay: '150ms' }}
      />
      <span
        className="h-1.5 w-1.5 animate-bounce rounded-full bg-blue-500"
        style={{ animationDelay: '300ms' }}
      />
    </span>
  );
}

function TraceLink({ traceId }: { traceId: string }) {
  const { t } = useI18n();

  return (
    <a
      href={`/aurabot/traces/${traceId}`}
      target="_blank"
      rel="noopener noreferrer"
      className="mt-1.5 flex items-center gap-1 text-[11px] text-gray-400 transition-colors hover:text-blue-500"
      onClick={(e) => e.stopPropagation()}
    >
      <svg
        className="h-3 w-3"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
      >
        <path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7-10-7-10-7Z" />
        <circle cx="12" cy="12" r="3" />
      </svg>
      {t('aurabot.chat.trace.view', undefined, 'View trace')}
    </a>
  );
}

// ============================================================================
// Message Components
// ============================================================================

interface MessageBubbleProps {
  message: SimpleMessage;
  reportNarrative?: string;
  narrativePending?: boolean;
  onConfirm?: (toolId: string) => void;
  onCancel?: (toolId: string) => void;
  isLoading?: boolean;
  canonicalListResult?: boolean;
}

function MessageBubble({
  message,
  onConfirm,
  onCancel,
  isLoading,
  reportNarrative,
  narrativePending,
  canonicalListResult,
}: MessageBubbleProps) {
  const isUser = message.sender === 'user';
  const { t, locale } = useI18n();
  const displayContent =
    !isUser && message.content === 'Approved tool executed.'
      ? t(
          'ai.approval.approved',
          undefined,
          locale.startsWith('zh') ? '审批通过，操作已完成。' : message.content,
        )
      : !isUser && message.content === 'User denied the operation'
        ? t(
            'ai.approval.cancelled',
            undefined,
            locale.startsWith('zh') ? '操作已取消' : 'Operation cancelled',
          )
        : message.content;
  const st = useSmartText();

  // Text placeholders reserve streaming state, not an empty message bubble.
  // Keep an available trace reachable even when this turn has no prose yet.
  if (
    message.type === 'text' &&
    !isUser &&
    !displayContent.trim() &&
    !message.retrievalEvidence?.length
  ) {
    return message.traceId ? <TraceLink traceId={message.traceId} /> : null;
  }

  // Error message. Backend streams user-facing errors as a `$i18n:<key>` sentinel
  // (e.g. "$i18n:aurabot.error.no_llm_provider") because the service layer has no
  // request locale — resolution happens here where the browser locale is known.
  // Plain (non-sentinel) error strings pass through useSmartText unchanged.
  if (message.type === 'error') {
    return (
      <div className="mb-3 flex justify-start">
        <div className="max-w-[85%] min-w-0 rounded-2xl rounded-bl-md border border-red-200 bg-red-50 px-4 py-3 text-red-800">
          <div className="flex items-start gap-2">
            <span className="mt-0.5 text-red-500">!</span>
            <p className="text-sm text-red-600">{st(message.content, message.content)}</p>
          </div>
          {message.traceId && <TraceLink traceId={message.traceId} />}
        </div>
      </div>
    );
  }

  // Anthropic Extended Thinking trace — collapsed by default. P0-2.
  if (message.type === 'thinking') {
    return <ThinkingBlock content={message.content} tokens={message.thinkingTokens} />;
  }

  // Tool loading — spinner + text
  if (message.type === 'tool_loading') {
    return (
      <div className="mb-3 flex justify-start">
        <div className="flex items-center gap-2 rounded-2xl rounded-bl-md bg-gray-50 px-4 py-2.5 dark:bg-gray-700/50">
          <div className="h-4 w-4 animate-spin rounded-full border-2 border-blue-500 border-t-transparent" />
          <span className="text-sm text-gray-600 dark:text-gray-300">{message.content}</span>
        </div>
      </div>
    );
  }

  // ResultContract — structured Skill/tool output (PR-11). Renders via the
  // renderHint-dispatching ResultContractView; see spec §3.4.
  if (message.type === 'result_contract' && message.resultContract) {
    const outcome = message.resultContract.data?.outcome;
    if (
      /^platform[.:_]filter_set$/.test(message.resultContract.skillCode || '') &&
      (outcome === 'definitions' || outcome === 'metric_notice')
    ) return null;
    return (
      <div className="mb-3 flex justify-start">
        <div className="max-w-[88%] min-w-0 rounded-2xl rounded-bl-md bg-white px-3 py-2 shadow-sm dark:bg-gray-700">
          <ResultContractView
            contract={message.resultContract}
            reportNarrative={reportNarrative}
            narrativePending={narrativePending}
          />
        </div>
      </div>
    );
  }

  // Tool result — any result with records array gets a chart card; others get collapsible table
  if (message.type === 'tool_result') {
    if (canonicalListResult) return null;
    // The canonical receipt owns the related rows and their visibility boundary.
    if (/^platform[.:_](?:related_records|filter_set)$/.test(message.toolName || '') && message.toolSuccess === true)
      return null;
    // The verified workbook receipt owns the only download link.
    if (/^xlsx[:_]/.test(message.toolName || '') && message.toolSuccess === true
        && message.toolResult?.format === 'xlsx') return null;
    // Analytics is rendered by its canonical result_contract event.
    if (message.toolName === 'aurabot:chat-bi' || message.toolName === 'aurabot_chat-bi')
      return null;
    // toolResult shape varies: { records, ... } or { success, data: { records, ... }, durationMs }
    const resultData = message.toolResult?.data || message.toolResult;
    if (
      message.toolSuccess !== false &&
      message.toolResult?.success !== false &&
      resultData?.records &&
      Array.isArray(resultData.records) &&
      resultData.records.length > 0
    ) {
      return (
        <ChatBiResultCard
          result={toolQueryPresentation(resultData, message.toolName)}
          reportNarrative={reportNarrative}
          narrativePending={narrativePending}
        />
      );
    }
    const isModelSuggest =
      message.toolName === 'builtin__model_suggest' && message.toolResult?.modelCode;
    if (isModelSuggest) {
      return <ModelSuggestionCard suggestion={message.toolResult as any} />;
    }
    return (
      <ToolResultCard
        toolName={message.toolName || 'unknown'}
        result={message.toolResult || {}}
        success={message.toolSuccess ?? message.toolResult?.success !== false}
      />
    );
  }

  // C-5 T7: skill confirmation — risk-tier card with preview JSON.
  if (message.type === 'skill_preview_card' && message.toolId) {
    return (
      <SkillPreviewCard
        turnId={message.pendingTurnId || ''}
        toolId={message.toolId}
        skillName={message.skillName || message.toolName || 'unknown'}
        preview={message.skillPreview || {}}
        input={message.toolInput}
        previewToken={message.previewToken || ''}
        riskLevel={message.riskLevel || 'MEDIUM'}
        onConfirm={onConfirm || (() => {})}
        onCancel={onCancel || (() => {})}
        disabled={isLoading}
      />
    );
  }

  // Confirm card — amber confirmation UI
  if (message.type === 'confirm_card' && message.toolId) {
    return (
      <ConfirmCard
        toolId={message.toolId}
        toolName={message.toolName || 'unknown'}
        description={message.content}
        input={message.toolInput || {}}
        onConfirm={onConfirm || (() => {})}
        onCancel={onCancel || (() => {})}
        disabled={isLoading}
      />
    );
  }

  // Tool executed — green check + text
  if (message.type === 'tool_executed') {
    return (
      <div className="mb-3 flex justify-start">
        <div className="flex items-center gap-2 rounded-2xl rounded-bl-md border border-green-200 bg-green-50 px-4 py-2.5 dark:border-green-800 dark:bg-green-900/20">
          <svg
            className="h-4 w-4 flex-shrink-0 text-green-500"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <path d="M20 6L9 17l-5-5" />
          </svg>
          <span className="text-sm text-green-700 dark:text-green-300">{message.content}</span>
        </div>
      </div>
    );
  }

  // Cancellation is a completed decision and needs readable status feedback.
  if (message.type === 'tool_cancelled') {
    return (
      <div className="mb-3 flex justify-start" role="status" data-testid="chat-tool-cancelled">
        <div className="rounded-2xl rounded-bl-md border border-gray-200 bg-gray-100 px-4 py-2.5 dark:border-gray-600 dark:bg-gray-700">
          <span className="text-sm font-medium text-gray-700 dark:text-gray-100">
            {message.content}
          </span>
        </div>
      </div>
    );
  }

  // Default: text message
  return (
    // The role is carried in a testid because nothing else in this DOM distinguishes who spoke —
    // only the flex alignment did. Assertions written against "the last long text on the page"
    // matched the question just sent, and then the agent description in the header, and passed
    // both times while proving nothing about the reply.
    <div
      className={`flex ${isUser ? 'justify-end' : 'justify-start'} mb-3`}
      data-testid={isUser ? 'chat-msg-user' : 'chat-msg-agent'}
    >
      <div
        className={`max-w-[85%] min-w-0 rounded-2xl px-4 py-2.5 ${
          isUser
            ? 'rounded-br-md bg-blue-600 text-white'
            : 'rounded-bl-md bg-gray-100 text-gray-900'
        } `}
      >
        {!isUser ? (
          <BotMessageContent content={displayContent} evidence={message.retrievalEvidence} />
        ) : (
          <p className="text-sm break-words whitespace-pre-wrap">{message.content}</p>
        )}
        {!isUser && message.traceId && <TraceLink traceId={message.traceId} />}
      </div>
    </div>
  );
}

// ============================================================================
// Bot Message Content — renders trusted retrieval evidence from the SSE event.
// ============================================================================

type MarkdownTextNode = { type: string; value?: string; children?: MarkdownTextNode[] };

function BotMessageContent({
  content,
  evidence,
}: {
  content: string;
  evidence?: import('../services/auraBotApi').RetrievalEvidence[];
}) {
  const { t, locale } = useI18n();
  // Replace exact trusted references after parsing so document names stay literal,
  // including Markdown punctuation in filenames and references inside inline code.
  const resolveReferences = () => (tree: MarkdownTextNode) => {
    const visit = (node: MarkdownTextNode) => {
      if ((node.type === 'text' || node.type === 'inlineCode') && node.value) {
        for (const item of evidence || []) {
          if (!item.evidenceId) continue;
          const label =
            item.documentName ||
            item.kbName ||
            t('ai.knowledge.detail.tab.documents', undefined, 'Documents');
          node.value = node.value.split(item.evidenceId).join(label);
        }
      }
      node.children?.forEach(visit);
    };
    visit(tree);
  };
  return (
    <div className="space-y-2 text-sm">
      <div className="space-y-2 break-words [&_code]:font-mono [&_code]:text-xs [&_h1]:text-lg [&_h2]:text-base [&_h3]:font-semibold [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-2 [&_pre]:overflow-x-auto [&_pre]:rounded [&_pre]:bg-black/5 [&_pre]:p-2 [&_ul]:list-disc [&_ul]:pl-5">
        <ReactMarkdown
          remarkPlugins={[remarkGfm, resolveReferences]}
          skipHtml
          components={{
            table: ({ children }) => (
              <div
                className="max-w-full [scrollbar-width:thin] overflow-x-auto [&::-webkit-scrollbar]:h-1.5 [&::-webkit-scrollbar-thumb]:rounded [&::-webkit-scrollbar-thumb]:bg-gray-300"
                role="region"
                tabIndex={0}
                aria-label={t(
                  'aurabot.chat.resultTable',
                  undefined,
                  locale.startsWith('zh') ? '结果表格' : 'Result table',
                )}
              >
                <table className="w-full min-w-[22rem] table-fixed border-collapse text-left text-xs">
                  {children}
                </table>
              </div>
            ),
            th: ({ children, style }) => (
              <th
                className="min-w-[6rem] border border-gray-300 bg-black/5 p-2 font-semibold dark:border-gray-600"
                style={style}
              >
                {children}
              </th>
            ),
            td: ({ children, style }) => (
              <td
                className="min-w-[6rem] border border-gray-300 p-2 align-top [overflow-wrap:anywhere] break-words whitespace-normal dark:border-gray-600 [&_code]:whitespace-normal"
                style={style}
              >
                {children}
              </td>
            ),
            a: ({ children, href }) => (
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="text-blue-600 underline dark:text-blue-400"
              >
                {children}
              </a>
            ),
            img: ({ alt }) => <span>{alt}</span>,
          }}
        >
          {content}
        </ReactMarkdown>
      </div>
      {evidence && evidence.length > 0 ? <EvidencePanel evidence={evidence} /> : null}
    </div>
  );
}

function EvidencePanel({
  evidence,
}: {
  evidence: import('../services/auraBotApi').RetrievalEvidence[];
}) {
  const [expanded, setExpanded] = React.useState(false);
  const warningCount = new Set(evidence.flatMap((item) => item.warnings || [])).size;

  return (
    <div
      className="rounded-lg border border-blue-200 bg-blue-50/70 p-2 text-xs text-blue-950"
      data-testid="retrieval-evidence"
    >
      <button
        type="button"
        onClick={() => setExpanded((value) => !value)}
        className="flex w-full items-center justify-between gap-2 text-left font-medium"
        aria-expanded={expanded}
      >
        <span>{evidence.length} 条知识来源</span>
        <span>{warningCount > 0 ? `⚠ ${warningCount}` : expanded ? '收起' : '查看'}</span>
      </button>
      {expanded ? (
        <div className="mt-2 space-y-2">
          {evidence.map((item) => {
            const score = item.rerankScore || item.fusedScore || item.vectorScore || 0;
            const body = (
              <>
                <span className="font-medium">
                  {item.documentName || item.documentPid || '知识文档'}
                </span>
                <span className="text-blue-700">
                  {' '}
                  · 片段 {item.chunkIndex} · {item.path} · {score.toFixed(3)}
                </span>
              </>
            );
            return (
              <div key={item.evidenceId} className="rounded border border-blue-100 bg-white p-2">
                {item.citationLocator ? (
                  <a
                    href={`/${item.citationLocator.replace(/^\//, '')}`}
                    className="hover:underline"
                    title={`索引版本 ${item.indexReleasePid || '未版本化'}`}
                  >
                    {body}
                  </a>
                ) : (
                  <div>{body}</div>
                )}
                {item.warnings?.map((warning) => (
                  <div key={warning} className="mt-1 text-amber-700">
                    {warning}
                  </div>
                ))}
              </div>
            );
          })}
        </div>
      ) : null}
    </div>
  );
}

// ============================================================================
// Welcome Message
// ============================================================================

function WelcomeMessage({ onQuickAction }: { onQuickAction: (msg: string) => void }) {
  const { state } = useAuraBot();
  const pc = state.pageContext;
  const text = useSmartText();

  return (
    <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
      <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-blue-500 to-indigo-500">
        <span className="text-2xl text-white">&#10022;</span>
      </div>
      <h3 className="mb-2 text-lg font-semibold text-gray-800 dark:text-gray-200">AuraBot</h3>
      {pc?.modelCode ? (
        <p className="mb-4 text-sm text-gray-500 dark:text-gray-400">
          {'可以问我关于这条数据的任何问题'}
        </p>
      ) : (
        <p className="mb-4 text-sm text-gray-500 dark:text-gray-400">
          {'我是你的 AI 助手，可以帮你分析数据、生成内容、执行操作。'}
        </p>
      )}
      <div className="flex flex-wrap justify-center gap-2">
        <button
          onClick={() => onQuickAction('你能帮我做什么？')}
          className="rounded-full bg-gray-100 px-3 py-1.5 text-xs text-gray-600 transition-colors hover:bg-gray-200 dark:bg-gray-700 dark:text-gray-300 dark:hover:bg-gray-600"
        >
          {'💡 你能帮我做什么？'}
        </button>
        {pc?.modelCode && (
          <button
            onClick={() => onQuickAction(text({ 'zh-CN': '总结当前页面的关键信息', 'en-US': 'Summarize this page' }))}
            className="rounded-full bg-blue-50 px-3 py-1.5 text-xs text-blue-600 transition-colors hover:bg-blue-100 dark:bg-blue-900/20 dark:text-blue-300 dark:hover:bg-blue-900/40"
          >
            {'📊 总结当前数据'}
          </button>
        )}
      </div>
    </div>
  );
}

// ============================================================================
// Knowledge Base Selector
// ============================================================================

function KnowledgeBaseSelector() {
  const { state, toggleKnowledgeBase } = useAuraBot();
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const popoverRef = useRef<HTMLDivElement>(null);

  const { knowledgeBases, selectedKnowledgeBaseIds } = state;

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [open]);

  if (knowledgeBases.length === 0) return null;

  const selectedCount = selectedKnowledgeBaseIds.length;

  return (
    <div ref={popoverRef} className="relative">
      <button
        onClick={() => setOpen(!open)}
        className={`flex items-center gap-1 rounded-lg p-2 text-sm transition-colors ${
          selectedCount > 0
            ? 'bg-blue-50 text-blue-600 hover:bg-blue-100 dark:bg-blue-900/20 dark:text-blue-400'
            : 'text-gray-400 hover:bg-gray-100 hover:text-gray-600 dark:hover:bg-gray-700'
        }`}
        title={t('aurabot.chat.knowledge_bases', undefined, 'Knowledge bases')}
        data-testid="kb-selector-trigger"
      >
        <BookIcon className="h-4.5 w-4.5" />
        {selectedCount > 0 && (
          <span className="min-w-[16px] rounded-full bg-blue-500 px-1 text-center text-[10px] leading-4 font-bold text-white">
            {selectedCount}
          </span>
        )}
      </button>

      {open && (
        <div
          className="absolute bottom-full left-0 z-50 mb-2 w-56 rounded-lg border border-gray-200 bg-white py-1 shadow-lg dark:border-gray-600 dark:bg-gray-800"
          data-testid="kb-selector-dropdown"
        >
          <div className="border-b border-gray-100 px-3 py-2 dark:border-gray-700">
            <p className="text-xs font-semibold text-gray-500 uppercase dark:text-gray-400">
              {t('aurabot.chat.knowledge_bases', undefined, 'Knowledge bases')}
            </p>
          </div>
          <div className="max-h-48 overflow-y-auto py-1">
            {knowledgeBases.map((kb) => {
              const isSelected = selectedKnowledgeBaseIds.includes(kb.pid);
              return (
                <button
                  key={kb.pid}
                  onClick={() => toggleKnowledgeBase(kb.pid)}
                  className={`flex w-full items-center gap-2 px-3 py-2 text-left text-sm transition-colors hover:bg-gray-50 dark:hover:bg-gray-700 ${
                    isSelected
                      ? 'bg-blue-50 text-blue-700 dark:bg-blue-900/20 dark:text-blue-300'
                      : 'text-gray-700 dark:text-gray-300'
                  }`}
                  data-testid={`kb-option-${kb.pid}`}
                >
                  <span
                    className={`flex h-4 w-4 flex-shrink-0 items-center justify-center rounded border ${
                      isSelected
                        ? 'border-blue-500 bg-blue-500'
                        : 'border-gray-300 dark:border-gray-500'
                    }`}
                  >
                    {isSelected && (
                      <svg className="h-3 w-3 text-white" viewBox="0 0 20 20" fill="currentColor">
                        <path
                          fillRule="evenodd"
                          d="M16.704 4.153a.75.75 0 01.143 1.052l-8 10.5a.75.75 0 01-1.127.075l-4.5-4.5a.75.75 0 011.06-1.06l3.894 3.893 7.48-9.817a.75.75 0 011.05-.143z"
                          clipRule="evenodd"
                        />
                      </svg>
                    )}
                  </span>
                  <span className="flex-1 truncate">{kb.name}</span>
                  <span className="text-[10px] text-gray-400">
                    {t(
                      'aurabot.chat.knowledge_base_document_count',
                      { count: kb.docCount },
                      `${kb.docCount} docs`,
                    )}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function SelectedKbChips() {
  const { state, toggleKnowledgeBase } = useAuraBot();
  const { t } = useI18n();
  const { knowledgeBases, selectedKnowledgeBaseIds } = state;

  if (selectedKnowledgeBaseIds.length === 0) return null;

  const selected = knowledgeBases.filter((kb) => selectedKnowledgeBaseIds.includes(kb.pid));
  if (selected.length === 0) return null;

  return (
    <div className="flex flex-wrap gap-1 px-4 pt-2 pb-1" data-testid="kb-selected-chips">
      {selected.map((kb) => (
        <span
          key={kb.pid}
          className="inline-flex items-center gap-1 rounded-full bg-blue-50 px-2 py-0.5 text-[11px] text-blue-700 dark:bg-blue-900/20 dark:text-blue-300"
        >
          <BookIcon className="h-3 w-3" />
          <span className="max-w-[100px] truncate">{kb.name}</span>
          <button
            onClick={() => toggleKnowledgeBase(kb.pid)}
            className="ml-0.5 rounded-full p-0.5 transition-colors hover:bg-blue-200 dark:hover:bg-blue-800"
            title={t('aurabot.chat.remove', undefined, 'Remove')}
          >
            <svg className="h-2.5 w-2.5" viewBox="0 0 20 20" fill="currentColor">
              <path d="M6.28 5.22a.75.75 0 00-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 101.06 1.06L10 11.06l3.72 3.72a.75.75 0 101.06-1.06L11.06 10l3.72-3.72a.75.75 0 00-1.06-1.06L10 8.94 6.28 5.22z" />
            </svg>
          </button>
        </span>
      ))}
    </div>
  );
}

// ============================================================================
// Main Component
// ============================================================================

// ============================================================================
// Image Attachment helpers (P1 — Vision)
// ============================================================================

/**
 * MIME types accepted by the AuraBotChat paperclip — Anthropic supports
 * these four formats on Messages API image blocks.
 */
const ACCEPTED_IMAGE_MIME_TYPES = 'image/jpeg,image/png,image/gif,image/webp';

/** Hard cap (bytes) on a single image attachment. Anthropic rejects > 5MB
 *  per image; we apply a slightly tighter limit so base64-bloated payloads
 *  still fit within the request body cap. */
const MAX_IMAGE_BYTES = 4 * 1024 * 1024; // 4 MiB

/**
 * Strip the {@code data:image/png;base64,} prefix that {@link FileReader}
 * adds, leaving raw base64 bytes ready to ship to Anthropic.
 */
function stripDataUriPrefix(dataUri: string): string {
  const idx = dataUri.indexOf(',');
  return idx >= 0 ? dataUri.slice(idx + 1) : dataUri;
}

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      resolve(stripDataUriPrefix(result));
    };
    reader.onerror = () => reject(reader.error || new Error('FileReader failed'));
    reader.readAsDataURL(file);
  });
}

export function AuraBotChat() {
  const {
    state,
    sendMessage,
    setInputValue,
    confirmTool,
    cancelTool,
    executionState,
    reloadExecutionState,
    hasActiveForm,
    formFillNotice,
    formFillNoticeRole,
    formFillReceipt,
    undoFormFill,
  } = useAuraBot();
  const { t } = useI18n();
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // P1 — vision: pending image attachments staged for the next send. Cleared
  // on send (success path) or via the per-chip remove button.
  const [questionMode, setQuestionMode] = useState(false);
  const design = usePermission('report.definition.manage');
  const explore = usePermission('report.analysis.explore');
  const canExplore = design || explore;
  const [attachments, setAttachments] = useState<ChatImageAttachment[]>([]);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);

  const { messages, inputValue, isLoading } = state;

  // Auto-scroll to bottom
  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, formFillReceipt]);

  // Focus input on mount
  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  // Handle input change
  const handleInputChange = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      setInputValue(e.target.value);
    },
    [setInputValue],
  );

  // P1 — vision: pop the OS file picker and stage selected images locally.
  const handleAttachClick = useCallback(() => {
    fileInputRef.current?.click();
  }, []);

  const handleFilesSelected = useCallback(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files ?? []);
    // Reset the input so picking the same file twice in a row still fires.
    if (e.target) e.target.value = '';
    if (files.length === 0) return;

    setAttachmentError(null);
    const next: ChatImageAttachment[] = [];
    for (const f of files) {
      if (f.size > MAX_IMAGE_BYTES) {
        setAttachmentError(`图片 ${f.name} 超过 4MB 限制`);
        continue;
      }
      if (!ACCEPTED_IMAGE_MIME_TYPES.split(',').includes(f.type)) {
        setAttachmentError(`图片 ${f.name} 格式不支持，仅支持 JPEG/PNG/GIF/WEBP`);
        continue;
      }
      try {
        const data = await readFileAsBase64(f);
        next.push({ mediaType: f.type, data, name: f.name });
      } catch (err) {
        setAttachmentError(`读取图片 ${f.name} 失败`);
      }
    }
    if (next.length > 0) {
      setAttachments((prev) => [...prev, ...next]);
    }
  }, []);

  const handleRemoveAttachment = useCallback((idx: number) => {
    setAttachments((prev) => prev.filter((_, i) => i !== idx));
  }, []);

  /**
   * Dispatch the message + (optional) attachments. Centralises the send
   * codepath so Cmd+Enter / Enter / send-button all clear the staged image
   * preview after a successful send.
   */
  const dispatchSend = useCallback(
    (text: string) => {
      const hasAttachments = attachments.length > 0;
      if (!hasAttachments && !text.trim()) return;
      sendMessage(text, hasAttachments ? attachments : undefined);
      // Clear staged attachments — successful send takes ownership.
      if (hasAttachments) setAttachments([]);
    },
    [sendMessage, attachments],
  );

  // Handle key press
  const handleKeyDown = useCallback(
    (e: KeyboardEvent<HTMLTextAreaElement>) => {
      // Ignore Enter while IME composition is active (Chinese/Japanese/Korean input)
      if (e.nativeEvent.isComposing || e.keyCode === 229) {
        return;
      }

      // Cmd/Ctrl + Enter to send
      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        dispatchSend(e.currentTarget.value);
      }

      // Enter without shift to send (if not empty OR attachments staged)
      if (
        e.key === 'Enter' &&
        !e.shiftKey &&
        (e.currentTarget.value.trim() || attachments.length > 0)
      ) {
        e.preventDefault();
        dispatchSend(e.currentTarget.value);
      }
    },
    [dispatchSend, attachments.length],
  );

  // Handle send button click
  const handleSend = useCallback(() => {
    dispatchSend(inputValue);
  }, [dispatchSend, inputValue]);

  const hasMessages = messages.length > 0;
  if (questionMode && canExplore) {
    return (
      <section data-testid="aurabot-report-chat" className="h-full space-y-3 overflow-auto p-3">
        <button type="button" className="rounded border px-3 py-1 text-sm" onClick={() => setQuestionMode(false)}>
          {t('aurabot.chat.back_to_chat', undefined, '返回对话')}
        </button>
        <React.Suspense fallback={<progress />}>
          <SharedExplore assistant />
        </React.Suspense>
      </section>
    );
  }
  const lastRequest = messages.map((message) => message.sender).lastIndexOf('user');
  const hasPendingDecision =
    lastRequest >= 0 &&
    messages
      .slice(lastRequest + 1)
      .some((message) => message.type === 'confirm_card' || message.type === 'skill_preview_card');

  return (
    <div className="flex h-full flex-col">
      {canExplore && (
        <button type="button" data-testid="aurabot-shared" disabled={isLoading}
          className="mx-4 mt-2 self-start rounded border px-3 py-1 text-sm"
          onClick={() => setQuestionMode(true)}>
          {t('aurabot.chat.shared_dataset', undefined, '共享数据集问数')}
        </button>
      )}
      {executionState && executionState !== 'idle' && (
        <div
          role={executionState === 'unavailable' ? 'alert' : 'status'}
          className="rounded-control border-border bg-subtle text-text-2 mx-4 my-2 border p-3 text-sm"
          data-testid="conversation-execution-state"
        >
          {executionState === 'running'
            ? t(
                'aurabot.execution.restoring',
                undefined,
                'The previous turn is still running. History will restore when it finishes; no business operation is retried.',
              )
            : executionState === 'unavailable'
              ? t(
                  'aurabot.execution.unavailable',
                  undefined,
                  'Execution state could not be checked. Reload before sending another request.',
                )
              : t(
                  'aurabot.execution.checking',
                  undefined,
                  'Checking whether this conversation is still running…',
                )}
          {executionState === 'unavailable' && (
            <button type="button" className="ml-3 underline" onClick={reloadExecutionState}>
              {t('aurabot.execution.reload', undefined, 'Check again')}
            </button>
          )}
        </div>
      )}
      {lastRequest >= 0 && !isLoading && (
        <p className="text-text-2 mx-4 mt-2 text-xs" data-testid="system-decision-state">
          {hasPendingDecision
            ? t(
                'aurabot.execution.pending_decision',
                undefined,
                'System status: a confirmation is pending. Use the system card to decide.',
              )
            : t(
                'aurabot.execution.no_pending_decision',
                undefined,
                'System status: no confirmation is pending. Operation outcomes are shown in the execution receipts.',
              )}
        </p>
      )}
      {/* Messages Area */}
      <div className="flex-1 overflow-y-auto">
        {hasMessages ? (
          <div className="px-4 py-4">
            {messages.map((message, index) => (
              <MessageBubble
                canonicalListResult={hasCanonicalListResult(message.toolName, messages[index + 1])}
                key={message.id}
                message={message}
                reportNarrative={currentTurnNarrative(messages, index)}
                narrativePending={Boolean(
                  isLoading && !messages.slice(index + 1).some((entry) => entry.sender === 'user'),
                )}
                onConfirm={confirmTool}
                onCancel={cancelTool}
                isLoading={isLoading}
              />
            ))}

            {formFillReceipt && (
              <div data-testid="chat-form-fill-receipt">
                <FormFillReceipt receipt={formFillReceipt.result} fields={formFillReceipt.fields}
                  t={t} onUndo={() => undoFormFill?.()} inChat />
              </div>
            )}
            {/* Loading indicator */}
            {isLoading && (
              <div className="mb-3 flex justify-start">
                <div className="rounded-2xl rounded-bl-md bg-gray-100 px-4 py-2.5">
                  <LoadingDots />
                </div>
              </div>
            )}

            <div ref={messagesEndRef} />
          </div>
        ) : (
          <WelcomeMessage onQuickAction={sendMessage} />
        )}
      </div>

      {/* Input Area */}
      <div className="border-t border-gray-200 bg-gray-50">
        {hasActiveForm && (
          <p className="px-4 pt-2 text-xs text-gray-600" data-testid="chat-form-fill-hint">
            {t('aurabot.formFill.hint', undefined, 'To update only this draft, say “Fill the current form:” followed by your notes.')}
          </p>
        )}
        {formFillNotice && (
          <p role={formFillNoticeRole ?? 'alert'} className={`px-4 pt-2 text-sm ${formFillNoticeRole === 'status' ? 'text-gray-600' : 'text-amber-800'}`} data-testid="chat-form-fill-notice">{formFillNotice}</p>
        )}
        {/* Selected KB chips */}
        <SelectedKbChips />

        {/* P1: staged image attachments preview */}
        {attachments.length > 0 && (
          <div
            className="flex flex-wrap gap-2 px-4 pt-2 pb-1"
            data-testid="aurabot-attachments-preview"
          >
            {attachments.map((att, idx) => (
              <div
                key={idx}
                className="group relative inline-flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2 py-1 text-[11px] text-blue-700 dark:border-blue-800 dark:bg-blue-900/20 dark:text-blue-300"
                data-testid={`aurabot-attachment-${idx}`}
              >
                <img
                  src={`data:${att.mediaType};base64,${att.data}`}
                  alt={att.name || `attachment-${idx}`}
                  className="h-8 w-8 rounded object-cover"
                />
                <span className="max-w-[120px] truncate">{att.name || `image-${idx + 1}`}</span>
                <button
                  type="button"
                  onClick={() => handleRemoveAttachment(idx)}
                  className="ml-1 rounded-full p-0.5 transition-colors hover:bg-blue-200 dark:hover:bg-blue-800"
                  title={t('aurabot.chat.remove', undefined, 'Remove')}
                  data-testid={`aurabot-attachment-remove-${idx}`}
                >
                  <svg className="h-3 w-3" viewBox="0 0 20 20" fill="currentColor">
                    <path d="M6.28 5.22a.75.75 0 00-1.06 1.06L8.94 10l-3.72 3.72a.75.75 0 101.06 1.06L10 11.06l3.72 3.72a.75.75 0 101.06-1.06L11.06 10l3.72-3.72a.75.75 0 00-1.06-1.06L10 8.94 6.28 5.22z" />
                  </svg>
                </button>
              </div>
            ))}
          </div>
        )}

        {/* Attachment validation error */}
        {attachmentError && (
          <div
            className="px-4 pt-1 text-[11px] text-red-600 dark:text-red-400"
            data-testid="aurabot-attachment-error"
          >
            {attachmentError}
          </div>
        )}

        <div className="px-4 py-3">
          <div className="flex items-end gap-2">
            {/* KB selector */}
            <KnowledgeBaseSelector />

            {/* P1: image attachment trigger */}
            <button
              type="button"
              onClick={handleAttachClick}
              disabled={isLoading}
              className="flex-shrink-0 rounded-lg p-2 text-gray-400 transition-colors hover:bg-gray-100 hover:text-gray-600 disabled:cursor-not-allowed disabled:opacity-50 dark:hover:bg-gray-700"
              aria-label={t('aurabot.chat.attach_image', undefined, 'Attach image')}
              title={t('aurabot.chat.attach_image', undefined, 'Attach image')}
              data-testid="aurabot-attach-image"
            >
              <PaperclipIcon className="h-4.5 w-4.5" />
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept={ACCEPTED_IMAGE_MIME_TYPES}
              multiple
              onChange={handleFilesSelected}
              className="hidden"
              data-testid="aurabot-file-input"
            />

            {/* Input */}
            <div className="relative flex-1">
              <textarea
                ref={inputRef}
                value={inputValue}
                onChange={handleInputChange}
                onKeyDown={handleKeyDown}
                placeholder={t(
                  'aurabot.chat.input.placeholder',
                  undefined,
                  'Type a message... (Enter to send)',
                )}
                data-testid="aurabot-input"
                rows={1}
                className="w-full resize-none rounded-xl border border-gray-300 bg-white px-4 py-2.5 text-sm focus:border-transparent focus:ring-2 focus:ring-blue-500 focus:outline-none"
                style={{
                  minHeight: '44px',
                  maxHeight: '120px',
                }}
                disabled={isLoading}
              />
            </div>

            {/* Send button — enabled when text OR attachments are present */}
            <button
              onClick={handleSend}
              data-testid="aurabot-send"
              disabled={(!inputValue.trim() && attachments.length === 0) || isLoading}
              className={`flex-shrink-0 rounded-xl p-2.5 transition-colors ${
                (inputValue.trim() || attachments.length > 0) && !isLoading
                  ? 'bg-blue-600 text-white hover:bg-blue-700'
                  : 'cursor-not-allowed bg-gray-200 text-gray-400'
              } `}
              aria-label={t('aurabot.chat.send', undefined, '发送 (Cmd+Enter)')}
              title={t('aurabot.chat.send', undefined, '发送 (Cmd+Enter)')}
            >
              <SendIcon className="h-5 w-5" />
            </button>
          </div>

          {/* Keyboard hint */}
          <p className="mt-2 text-center text-xs text-gray-400">
            {t(
              'aurabot.chat.input.keyboard_hint',
              undefined,
              'Cmd+J open | Enter send | Shift+Enter newline',
            )}
          </p>
        </div>
      </div>
    </div>
  );
}

export default AuraBotChat;

const SharedExplore = React.lazy(() => import('~/plugins/core-dashboard/pages/home/Explore'));
