import { ListMetadataContext } from '../rendering/pages/list/ListMetadataContext';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { createPortal } from 'react-dom';
import { useI18n } from '~/contexts/I18nContext';
import {
  AlertTriangle,
  ChevronRight,
  Eye,
  FilePenLine,
  GitCompare,
  Layers3,
  LockKeyhole,
  Loader2,
  MousePointer2,
  PanelLeft,
  PanelRight,
  Plus,
  Save,
  Settings2,
  ShieldCheck,
  X,
} from 'lucide-react';
import { usePermission, useUser } from '~/contexts/AuthContext';
import { getLocalizedText } from '~/routes/_shared/dynamic-route-utils';
import {
  activateAuthoringPreviewGuard,
  AUTHORING_WRITE_BLOCKED_EVENT,
} from '~/shared/services/http-client';
import {
  applyAuthoringPatch,
  createAuthoringHandoff,
  isAuthoringPermissionDeniedError,
  loadAuthoringSession,
  loadAuthoringCapabilities,
  loadAuthoringPermissionSnapshot,
  openAuthoringSession,
  prepareAuthoringSession,
  renewAuthoringWriterLease,
  submitAuthoringSession,
  takeoverAuthoringWriterLease,
  transitionAuthoringGovernance,
} from './authoringService';
import {
  AUTHORING_WRITER_LEASE_HEARTBEAT_MS,
  shouldRenewAuthoringWriterLeaseInForeground,
} from './writerLeaseHeartbeat';
import {
  describeWriterLeaseTakeoverFailure,
  reconcileWriterLeaseTakeover,
  type WriterLeaseTakeoverReconciliation,
} from './writerLeaseTakeover';
import { reconcileAuthoringSaveProperty } from './saveReconciliation';
import { AuthoringGovernanceNotice } from './AuthoringGovernanceNotice';
import { AuthoringImpactNotice } from './AuthoringImpactNotice';
import { AuthoringRiskSummary } from './AuthoringRiskSummary';
import { AuthoringValidationNotice } from './AuthoringValidationNotice';
import { AuthoringWriterLeaseNotice } from './AuthoringWriterLeaseNotice';
import { storeAuthoringConflictTransfer } from './authoringConflictTransfer';
import {
  clearAuthoringRecoveriesForActor,
  clearInlineAuthoringRecovery,
  listInlineAuthoringRecoveries,
  readInlineAuthoringRecovery,
  storeInlineAuthoringRecovery,
  type AuthoringRecoveryPolicy,
  type InlineAuthoringRecovery,
} from './authoringLocalRecovery';
import {
  describeAuthoringRecoveryFailure,
  loadAuthoringRecoveryPolicy,
  parseRecoveryPolicy,
} from './authoringRecoveryPolicy';
import type {
  AuthoringMode,
  AuthoringNode,
  AuthoringGovernanceAction,
  AuthoringSession,
  CapabilityManifest,
  CapabilityRegistry,
  ContextualAuthoringSurfaceProps,
  PendingAuthoringEdit,
  PropertyCapability,
} from './types';
import type { UnifiedSchema } from '~/framework/meta/schemas/types';
import {
  canonicalizePageSchemaDto,
  type PageSchemaDTO,
} from '~/framework/meta/utils/canonicalizePageDsl';
import { useModalFocusTrap } from './useModalFocusTrap';
import { authoringSurfaceText, type AuthoringSurfaceTextKey } from './authoringSurfaceText';

type HandoffIntent = 'PAGE_STRUCTURE' | 'NEW_PAGE' | 'MENU_STRUCTURE';

interface ExplainState {
  intent: HandoffIntent;
  title: string;
  reason: string;
  propertyPath?: string;
}

interface ContextualConflictState {
  baseRevision: number;
  latestSession: AuthoringSession;
  baseSnapshot: Record<string, unknown>;
  mineSnapshot: Record<string, unknown>;
  pendingCount: number;
}

const AUTHORING_RETURN_REQUEST_STORAGE_KEY = 'auraboot.authoring.return-request';

export function ContextualAuthoringSurface({
  schema,
  recordPid,
  children,
  renderRuntime,
}: ContextualAuthoringSurfaceProps) {
  const navigate = useNavigate();
  const canReadDesigner = usePermission('meta.designer.read');
  const canManageDesigner = usePermission('meta.designer.update');
  const canAdministerDesigner = usePermission('meta.designer.admin');
  const { user } = useUser();
  const metadata = React.useContext(ListMetadataContext);
  const canConfigure = canReadDesigner && canManageDesigner && canAdministerDesigner;
  const { t, locale } = useI18n();
  const [headerActions, setHeaderActions] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setHeaderActions(document.getElementById('page-configuration-actions'));
  }, []);
  const [session, setSession] = useState<AuthoringSession | null>(null);
  const [workingSchema, setWorkingSchema] = useState<UnifiedSchema>(schema);
  const [pendingEdits, setPendingEdits] = useState<Map<string, PendingAuthoringEdit>>(
    () => new Map(),
  );
  const [saving, setSaving] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [diffOpen, setDiffOpen] = useState(false);
  const [stale, setStale] = useState(false);
  const [capabilities, setCapabilities] = useState<CapabilityRegistry | null>(null);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mode, setMode] = useState<AuthoringMode>('select');
  const [altPressed, setAltPressed] = useState(false);
  const [selectedId, setSelectedId] = useState(schema.id);
  const [outlineOpen, setOutlineOpen] = useState(false);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const [explain, setExplain] = useState<ExplainState | null>(null);
  const [handoffPending, setHandoffPending] = useState(false);
  const [writeBlocked, setWriteBlocked] = useState(false);
  const [leaseTakeoverPending, setLeaseTakeoverPending] = useState(false);
  const [leaseTakeoverFeedback, setLeaseTakeoverFeedback] = useState<{
    tone: 'warning' | 'success';
    message: string;
  } | null>(null);
  const [saveReconciliationFeedback, setSaveReconciliationFeedback] = useState<{
    tone: 'warning' | 'success';
    message: string;
  } | null>(null);
  const [savePermissionRevoked, setSavePermissionRevoked] = useState(false);
  const [localRecoveryAvailable, setLocalRecoveryAvailable] = useState(false);
  const [localRecoveryCandidate, setLocalRecoveryCandidate] =
    useState<InlineAuthoringRecovery | null>(null);
  const [localRecoveryCandidateCount, setLocalRecoveryCandidateCount] = useState(0);
  const [localRecoveryPending, setLocalRecoveryPending] = useState(false);
  const [localRecoveryStorageFailed, setLocalRecoveryStorageFailed] = useState(false);
  const [recoveryPolicy, setRecoveryPolicy] = useState<AuthoringRecoveryPolicy | null>(null);
  const [recoveryPolicyError, setRecoveryPolicyError] = useState<string | null>(null);
  const [governancePending, setGovernancePending] = useState<AuthoringGovernanceAction | null>(
    null,
  );
  const [governanceError, setGovernanceError] = useState<string | null>(null);
  const [contextualConflict, setContextualConflict] = useState<ContextualConflictState | null>(
    null,
  );
  const runtimeRootRef = useRef<HTMLDivElement | null>(null);
  const latestSchemaRef = useRef(schema);
  latestSchemaRef.current = schema;
  const entryScrollRef = useRef<AuthoringScrollContext>({ x: 0, y: 0 });
  const pendingEntryInteractionRef = useRef<ReturnType<typeof captureInteractionContext> | null>(
    null,
  );
  const returnResumeAttemptedRef = useRef<string | null>(null);
  const permissionLossObservedRef = useRef(false);
  const recoveryActorId = user?.id == null ? null : String(user.id);

  const rootNode = useMemo(
    () => buildAuthoringTree(workingSchema, t, locale),
    [workingSchema, t, locale],
  );
  const runtimeSchema = useMemo(() => schemaForRuntimePreview(workingSchema), [workingSchema]);
  const nodeIndex = useMemo(() => indexTree(rootNode), [rootNode]);
  const selectedNode = nodeIndex.byId.get(selectedId) ?? rootNode;
  const effectiveMode: AuthoringMode = altPressed
    ? mode === 'select'
      ? 'interact'
      : 'select'
    : mode;
  const manifestByType = useMemo(
    () => new Map(capabilities?.manifests.map((manifest) => [manifest.blockType, manifest]) ?? []),
    [capabilities],
  );
  const authoringWriteAllowed = canConfigure && !savePermissionRevoked;
  const authoringReadOnly =
    Boolean(contextualConflict) || !isAuthoringSessionWritable(session, authoringWriteAllowed);
  const permissionSaveReconciliationActive =
    savePermissionRevoked && saveReconciliationFeedback?.tone === 'warning';
  const activeSessionPid = session?.sessionPid;
  const activeSessionRevision = session?.revision;
  const activeWriterLeaseStatus = session?.writerLease?.status;
  const activeWriterLeaseUntil = session?.writerLease?.leasedUntil;

  const applyRecoveryPolicy = useCallback(
    (policy: AuthoringRecoveryPolicy) => {
      setRecoveryPolicy(policy);
      setRecoveryPolicyError(null);
      if (policy === 'DISABLED' && recoveryActorId) {
        clearAuthoringRecoveriesForActor(recoveryActorId);
        setLocalRecoveryAvailable(false);
        setLocalRecoveryCandidate(null);
        setLocalRecoveryCandidateCount(0);
      }
      return policy;
    },
    [recoveryActorId],
  );

  const ensureRecoveryPolicy = useCallback(async () => {
    if (recoveryPolicy) return recoveryPolicy;
    try {
      return applyRecoveryPolicy(await loadAuthoringRecoveryPolicy());
    } catch (policyError) {
      const message =
        policyError instanceof Error
          ? policyError.message
          : authoringSurfaceText('recoveryPolicyReadFailed', locale);
      setRecoveryPolicyError(message);
      throw new Error(message);
    }
  }, [applyRecoveryPolicy, recoveryPolicy]);

  useEffect(() => {
    let cancelled = false;
    const policyRequest = metadata
      ? metadata.load().then(data => {
          if (!Object.hasOwn(data, 'recoveryPolicy')) return loadAuthoringRecoveryPolicy();
          return parseRecoveryPolicy(data.recoveryPolicy);
        }, () => loadAuthoringRecoveryPolicy())
      : loadAuthoringRecoveryPolicy();
    void policyRequest
      .then((policy) => {
        if (!cancelled) applyRecoveryPolicy(policy);
      })
      .catch((policyError) => {
        if (!cancelled) {
          setRecoveryPolicy(null);
          setRecoveryPolicyError(
            policyError instanceof Error
              ? policyError.message
              : authoringSurfaceText('recoveryPolicyReadFailed', locale),
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [applyRecoveryPolicy, metadata]);

  const persistInlineRecovery = useCallback(
    (
      recoverySession: AuthoringSession,
      edits: Map<string, PendingAuthoringEdit>,
      state: 'DIRTY' | 'UNKNOWN_OUTCOME',
    ) => {
      if (!recoveryActorId || !recoveryPolicy) return;
      if (edits.size === 0) {
        clearInlineAuthoringRecovery(recoveryActorId, schema.id, recoverySession.sessionPid);
        setLocalRecoveryAvailable(false);
        setLocalRecoveryCandidate(null);
        setLocalRecoveryCandidateCount(0);
        setLocalRecoveryStorageFailed(false);
        return;
      }
      const stored = storeInlineAuthoringRecovery(
        {
          actorId: recoveryActorId,
          sessionPid: recoverySession.sessionPid,
          pagePid: schema.id,
          baseRevision: Math.min(...[...edits.values()].map((edit) => edit.baseRevision)),
          state,
          edits: [...edits.values()],
        },
        recoveryPolicy,
      );
      setLocalRecoveryAvailable(stored);
      setLocalRecoveryStorageFailed(!stored);
    },
    [recoveryActorId, recoveryPolicy, schema.id],
  );

  useEffect(() => {
    if (!recoveryActorId || !recoveryPolicy || session) return;
    const candidates = listInlineAuthoringRecoveries(recoveryActorId, schema.id, recoveryPolicy);
    setLocalRecoveryCandidate(candidates[0] ?? null);
    setLocalRecoveryCandidateCount(candidates.length);
    setLocalRecoveryAvailable(candidates.length > 0);
  }, [recoveryActorId, recoveryPolicy, schema.id, session]);

  useEffect(() => {
    if (!canConfigure) {
      permissionLossObservedRef.current = true;
      return;
    }
    if (permissionLossObservedRef.current) {
      permissionLossObservedRef.current = false;
      setSavePermissionRevoked(false);
      setSaveReconciliationFeedback(null);
    }
  }, [canConfigure]);

  useEffect(() => {
    if (!savePermissionRevoked) return;
    let cancelled = false;
    const recheck = () => {
      void loadAuthoringPermissionSnapshot()
        .then((permission) => {
          if (!cancelled && permission.canReadDesigner && permission.canManageDesigner) {
            setSavePermissionRevoked(false);
            setSaveReconciliationFeedback(null);
          }
        })
        .catch(() => {
          // Keep the authoritative local write lock until permission can be proven restored.
        });
    };
    const interval = window.setInterval(recheck, 15_000);
    window.addEventListener('focus', recheck);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener('focus', recheck);
    };
  }, [savePermissionRevoked]);

  useEffect(() => {
    const resume = readAuthoringReturnRequest();
    if (!resume) return;
    const resumeKey = `${schema.id}:${resume.sessionPid}`;
    if (returnResumeAttemptedRef.current === resumeKey) return;
    returnResumeAttemptedRef.current = resumeKey;
    // The handoff parameters are one-shot transport metadata. Consume them
    // synchronously so slow session recovery never leaves the opaque token in
    // the address bar, browser history or a copied business URL.
    clearAuthoringReturnParams();
    if (!canConfigure) {
      setError(authoringSurfaceText('resumeNoPermission', locale));
      return;
    }

    let cancelled = false;
    let settled = false;
    setOpening(true);
    setError(null);
    setLeaseTakeoverFeedback(null);
    setSaveReconciliationFeedback(null);
    void Promise.all([loadAuthoringSession(resume.sessionPid), loadAuthoringCapabilities()])
      .then(([restored, registry]) => {
        if (restored.pagePid !== schema.id) {
          throw new Error('返回的配置会话与当前页面不一致');
        }
        if (cancelled) return;
        const sourceSchema = latestSchemaRef.current;
        const restoredSchema = schemaFromSnapshot(sourceSchema, restored.snapshot);
        const restoredTree = buildAuthoringTree(restoredSchema, t, locale);
        const restoredIndex = indexTree(restoredTree);
        const contextSelection = contextSelectionId(restored.interactionContext);
        const selected = [resume.focusBlockId, contextSelection, schema.id].find(
          (candidate) => candidate && restoredIndex.byId.has(candidate),
        );
        const scroll = contextScroll(restored.interactionContext);
        entryScrollRef.current = scroll;
        setSession(restored);
        setWorkingSchema(restoredSchema);
        setPendingEdits(new Map());
        setStale(false);
        setContextualConflict(null);
        setGovernanceError(null);
        setSavePermissionRevoked(false);
        setCapabilities(registry);
        setSelectedId(selected ?? schema.id);
        // Returning from Studio already has an authoritative focus target.
        // Resume directly in its inspector instead of stacking both modal
        // drawers on viewports below 2xl.
        setOutlineOpen(false);
        setInspectorOpen(true);
        clearCachedAuthoringReturnRequest();
        requestAnimationFrame(() => {
          if (selected && selected !== schema.id) {
            runtimeRootRef.current
              ?.querySelector<HTMLElement>(`[data-aura-block-id="${cssEscape(selected)}"]`)
              ?.scrollIntoView({ block: 'center' });
          }
          restoreInteractionScroll(scroll);
        });
      })
      .catch((resumeError) => {
        if (!cancelled) {
          setError(
            resumeError instanceof Error
              ? resumeError.message
              : authoringSurfaceText('resumeRestoreFailed', locale),
          );
        }
      })
      .finally(() => {
        settled = true;
        if (!cancelled) setOpening(false);
      });

    return () => {
      cancelled = true;
      // Permission/schema readiness can legitimately change while the two
      // recovery requests are in flight. Let the next effect lifecycle resume
      // the same per-tab request instead of leaving the UI permanently opening.
      if (!settled && returnResumeAttemptedRef.current === resumeKey) {
        returnResumeAttemptedRef.current = null;
      }
    };
  }, [canConfigure, schema.id]);

  const restoreLocalRecovery = useCallback(async () => {
    if (!canConfigure || !recoveryActorId || !recoveryPolicy || localRecoveryPending) return;
    const recovery =
      localRecoveryCandidate ??
      readInlineAuthoringRecovery(recoveryActorId, schema.id, undefined, recoveryPolicy);
    if (!recovery) {
      setLocalRecoveryAvailable(false);
      setLocalRecoveryCandidate(null);
      setLocalRecoveryCandidateCount(0);
      return;
    }
    setLocalRecoveryPending(true);
    setOpening(true);
    setError(null);
    setSaveReconciliationFeedback(null);
    try {
      const [restored, registry] = await Promise.all([
        loadAuthoringSession(recovery.sessionPid),
        loadAuthoringCapabilities(),
      ]);
      if (restored.pagePid !== schema.id) {
        throw new Error('本地恢复记录与当前页面不一致');
      }
      const remaining = new Map<string, PendingAuthoringEdit>();
      let committedCount = 0;
      let conflictCount = 0;
      recovery.edits.forEach((edit) => {
        const latestValue = readSnapshotProperty(
          restored.snapshot,
          edit.blockId,
          edit.property.propertyPath,
        );
        const mineValue = edit.operation === 'REMOVE' ? undefined : edit.value;
        const reconciliation = reconcileAuthoringSaveProperty(
          edit.previousValue,
          mineValue,
          latestValue,
        );
        if (reconciliation === 'COMMITTED') {
          committedCount += 1;
          return;
        }
        if (reconciliation === 'CONFLICT') conflictCount += 1;
        remaining.set(
          edit.key,
          reconciliation === 'UNCHANGED'
            ? { ...edit, baseRevision: restored.revision, previousValue: latestValue }
            : edit,
        );
      });

      const restoredSchema = schemaFromSnapshot(schema, restored.snapshot);
      setSession(restored);
      setCapabilities(registry);
      setPendingEdits(remaining);
      setWorkingSchema(materializePendingSchema(schema, restored.snapshot, remaining));
      setSelectedId(recovery.edits.at(-1)?.blockId ?? schema.id);
      // Local recovery restores a concrete edited node, so the inspector is
      // the only contextual surface needed. Opening the outline as well would
      // create two competing modal focus traps on ordinary PC viewports.
      setOutlineOpen(false);
      setInspectorOpen(true);
      setSavePermissionRevoked(false);
      setStale(conflictCount > 0);
      if (conflictCount > 0) {
        setContextualConflict(
          createContextualConflictState(restored, remaining, recovery.baseRevision),
        );
        setSaveReconciliationFeedback({
          tone: 'warning',
          message: authoringSurfaceText('recoveryRestoredWithConflicts', locale, {
            remaining: remaining.size,
            conflicts: conflictCount,
          }),
        });
      } else if (remaining.size > 0) {
        setContextualConflict(null);
        setSaveReconciliationFeedback({
          tone: 'warning',
          message:
            committedCount > 0
              ? authoringSurfaceText('recoveryPartiallyCommitted', locale, {
                  committed: committedCount,
                  remaining: remaining.size,
                })
              : authoringSurfaceText('recoveryRestoredPendingReview', locale, {
                  remaining: remaining.size,
                }),
        });
      } else {
        setContextualConflict(null);
        setWorkingSchema(restoredSchema);
        setSaveReconciliationFeedback({
          tone: 'success',
          message: authoringSurfaceText('recoveryAllCommitted', locale, {
            committed: committedCount,
          }),
        });
      }
      persistInlineRecovery(restored, remaining, 'DIRTY');
    } catch {
      setError(authoringSurfaceText('recoveryDraftUnreadable', locale));
    } finally {
      setLocalRecoveryPending(false);
      setOpening(false);
    }
  }, [
    canConfigure,
    localRecoveryCandidate,
    localRecoveryPending,
    persistInlineRecovery,
    recoveryActorId,
    recoveryPolicy,
    schema,
  ]);

  const discardLocalRecovery = useCallback(() => {
    if (!recoveryActorId || !recoveryPolicy) return;
    if (!window.confirm(authoringSurfaceText('discardRecoveryConfirm', locale))) {
      return;
    }
    clearInlineAuthoringRecovery(recoveryActorId, schema.id, localRecoveryCandidate?.sessionPid);
    const remaining = listInlineAuthoringRecoveries(recoveryActorId, schema.id, recoveryPolicy);
    setLocalRecoveryAvailable(remaining.length > 0);
    setLocalRecoveryCandidate(remaining[0] ?? null);
    setLocalRecoveryCandidateCount(remaining.length);
    setLocalRecoveryStorageFailed(false);
    setError(null);
  }, [localRecoveryCandidate?.sessionPid, recoveryActorId, recoveryPolicy, schema.id]);

  const enter = useCallback(async () => {
    if (!canConfigure || opening) return;
    // Pointer activation can move focus and reflow the runtime before `click`
    // runs. Reuse the pre-activation snapshot when present so the source
    // position is the place the user acted from, not the partially changed UI.
    const interactionContext =
      pendingEntryInteractionRef.current ?? captureInteractionContext(recordPid, schema.id);
    pendingEntryInteractionRef.current = null;
    entryScrollRef.current = contextScroll(interactionContext);
    setOpening(true);
    setError(null);
    setLeaseTakeoverFeedback(null);
    setSaveReconciliationFeedback(null);
    try {
      await ensureRecoveryPolicy();
      const [opened, registry] = await Promise.all([
        openAuthoringSession(schema.id, interactionContext),
        loadAuthoringCapabilities(),
      ]);
      setSession(opened);
      setWorkingSchema(schemaFromSnapshot(schema, opened.snapshot));
      setPendingEdits(new Map());
      setStale(false);
      setContextualConflict(null);
      setGovernanceError(null);
      setSavePermissionRevoked(false);
      setCapabilities(registry);
      setSelectedId(schema.id);
    } catch (enterError) {
      setError(
        enterError instanceof Error
          ? enterError.message
          : authoringSurfaceText('enterAuthoringFailed', locale),
      );
    } finally {
      setOpening(false);
    }
  }, [canConfigure, ensureRecoveryPolicy, opening, recordPid, schema]);

  const captureEntryInteraction = useCallback(() => {
    pendingEntryInteractionRef.current = captureInteractionContext(recordPid, schema.id);
  }, [recordPid, schema.id]);

  const exit = useCallback(() => {
    if (
      pendingEdits.size > 0 &&
      localRecoveryStorageFailed &&
      !window.confirm(authoringSurfaceText('exitWithoutRecoveryConfirm', locale))
    ) {
      return;
    }
    setSession(null);
    setWorkingSchema(schema);
    setPendingEdits(new Map());
    setStale(false);
    setContextualConflict(null);
    setGovernanceError(null);
    setCapabilities(null);
    setExplain(null);
    setError(null);
    setLeaseTakeoverFeedback(null);
    setSaveReconciliationFeedback(null);
    setSavePermissionRevoked(false);
    setLocalRecoveryStorageFailed(false);
    setWriteBlocked(false);
    setOutlineOpen(false);
    setInspectorOpen(false);
    requestAnimationFrame(() => restoreInteractionScroll(entryScrollRef.current));
  }, [localRecoveryStorageFailed, pendingEdits.size, schema]);

  useEffect(() => {
    if (!session) return;
    return activateAuthoringPreviewGuard(session.sessionPid);
  }, [session]);

  useEffect(() => {
    if (!activeSessionPid) return;
    let cancelled = false;
    const interval = window.setInterval(() => {
      void loadAuthoringSession(activeSessionPid)
        .then((latest) => {
          if (cancelled || latest.revision < (activeSessionRevision ?? -1)) return;
          setSession(latest);
          setWorkingSchema(materializePendingSchema(schema, latest.snapshot, pendingEdits));
          const conflicts = conflictingPendingEdits(latest.snapshot, pendingEdits);
          if (conflicts.length > 0) {
            setContextualConflict(
              createContextualConflictState(
                latest,
                pendingEdits,
                Math.min(...conflicts.map((edit) => edit.baseRevision)),
              ),
            );
            setStale(true);
            setError(null);
          }
        })
        .catch(() => {
          // Background lease/revision refresh must not replace the foreground error state.
        });
    }, 15_000);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
    };
  }, [activeSessionPid, activeSessionRevision, pendingEdits, schema]);

  useEffect(() => {
    if (!activeSessionPid || activeWriterLeaseStatus !== 'OWNED' || !activeWriterLeaseUntil) {
      return;
    }
    let cancelled = false;
    const refreshLease = () => {
      if (
        !shouldRenewAuthoringWriterLeaseInForeground(
          activeWriterLeaseUntil,
          window.document.visibilityState,
          window.document.hasFocus(),
        )
      ) {
        return;
      }
      void renewAuthoringWriterLease(activeSessionPid)
        .then((renewed) => {
          if (!cancelled && renewed.revision >= (activeSessionRevision ?? -1)) {
            setSession(renewed);
          }
        })
        .catch(() => {
          void loadAuthoringSession(activeSessionPid)
            .then((latest) => {
              if (!cancelled && latest.revision >= (activeSessionRevision ?? -1)) {
                setSession(latest);
              }
            })
            .catch(() => {
              // Foreground actions own visible errors; heartbeat recovery stays fail-closed.
            });
        });
    };
    const onResume = () => {
      if (window.document.visibilityState === 'visible' && window.document.hasFocus()) {
        refreshLease();
      }
    };
    const interval = window.setInterval(refreshLease, AUTHORING_WRITER_LEASE_HEARTBEAT_MS);
    window.addEventListener('focus', refreshLease);
    window.document.addEventListener('visibilitychange', onResume);
    return () => {
      cancelled = true;
      window.clearInterval(interval);
      window.removeEventListener('focus', refreshLease);
      window.document.removeEventListener('visibilitychange', onResume);
    };
  }, [activeSessionPid, activeSessionRevision, activeWriterLeaseStatus, activeWriterLeaseUntil]);

  useEffect(() => {
    if (!session) return;
    const handleBlocked = () => {
      setWriteBlocked(true);
      window.setTimeout(() => setWriteBlocked(false), 4000);
    };
    window.addEventListener(AUTHORING_WRITE_BLOCKED_EVENT, handleBlocked);
    return () => window.removeEventListener(AUTHORING_WRITE_BLOCKED_EVENT, handleBlocked);
  }, [session]);

  useEffect(() => {
    if (!session) return;
    const keyDown = (event: KeyboardEvent) => {
      if (event.key === 'Alt') setAltPressed(true);
      if (event.altKey && event.key === 'ArrowUp') {
        event.preventDefault();
        const parentId = nodeIndex.byId.get(selectedId)?.parentId;
        if (parentId) setSelectedId(parentId);
      }
      if (event.key === 'Escape') {
        if (explain || inspectorOpen || outlineOpen) return;
        if (selectedId !== schema.id) setSelectedId(schema.id);
        else exit();
      }
    };
    const keyUp = (event: KeyboardEvent) => {
      if (event.key === 'Alt') setAltPressed(false);
    };
    window.addEventListener('keydown', keyDown);
    window.addEventListener('keyup', keyUp);
    return () => {
      window.removeEventListener('keydown', keyDown);
      window.removeEventListener('keyup', keyUp);
    };
  }, [exit, explain, inspectorOpen, nodeIndex.byId, outlineOpen, schema.id, selectedId, session]);

  useEffect(() => {
    const root = runtimeRootRef.current;
    if (!root || !session) return;
    const selectable = root.querySelectorAll<HTMLElement>(
      '[data-aura-block-id], [data-block-id], [data-authoring-node-id]',
    );
    selectable.forEach((element) => {
      element.classList.add('outline', 'outline-1', 'outline-blue-300', 'outline-offset-2');
      if (effectiveMode === 'select') element.classList.add('cursor-crosshair');
      const sourceId =
        element.dataset.authoringNodeId ||
        element.dataset.auraBlockId ||
        element.dataset.blockId ||
        element.dataset.auraElementId;
      if (sourceId === selectedNode.sourceId) {
        element.classList.remove('outline-1', 'outline-blue-300');
        element.classList.add('outline-2', 'outline-blue-600');
      }
    });
    return () => {
      selectable.forEach((element) =>
        element.classList.remove(
          'outline',
          'outline-1',
          'outline-2',
          'outline-blue-300',
          'outline-blue-600',
          'outline-offset-2',
          'cursor-crosshair',
        ),
      );
    };
  }, [effectiveMode, selectedNode.sourceId, session]);

  const selectNode = useCallback(
    (nodeId: string) => {
      setSelectedId(nodeId);
      // Below the persistent 2xl layout the outline and inspector are modal
      // drawers. Hand selection directly from the outline to the inspector so
      // two focus traps never overlap and leave the outline controls inert.
      setOutlineOpen(false);
      setInspectorOpen(true);
      const sourceId = nodeIndex.byId.get(nodeId)?.sourceId;
      if (sourceId) {
        runtimeRootRef.current
          ?.querySelector<HTMLElement>(
            `[data-authoring-node-id="${cssEscape(sourceId)}"], [data-aura-block-id="${cssEscape(sourceId)}"], [data-block-id="${cssEscape(sourceId)}"]`,
          )
          ?.scrollIntoView({ block: 'center', behavior: 'smooth' });
      }
    },
    [nodeIndex.byId],
  );

  const handleRuntimeClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (effectiveMode === 'select') {
      event.preventDefault();
      event.stopPropagation();
      const element = (event.target as HTMLElement).closest<HTMLElement>(
        '[data-authoring-node-id], [data-aura-block-id], [data-block-id]',
      );
      const sourceId =
        element?.dataset.authoringNodeId ||
        element?.dataset.auraBlockId ||
        element?.dataset.blockId;
      setSelectedId(sourceId ? (nodeIndex.bySourceId.get(sourceId)?.id ?? schema.id) : schema.id);
      setInspectorOpen(true);
      return;
    }

    if (!isSafePreviewInteraction(event.target as HTMLElement)) {
      event.preventDefault();
      event.stopPropagation();
      setWriteBlocked(true);
      window.setTimeout(() => setWriteBlocked(false), 4000);
    }
  };

  const createHandoff = async () => {
    if (
      contextualConflict ||
      !isAuthoringSessionWritable(session, authoringWriteAllowed) ||
      !explain ||
      handoffPending
    )
      return;
    setHandoffPending(true);
    setError(null);
    try {
      const handoff = await createAuthoringHandoff(
        session.sessionPid,
        session.revision,
        explain.intent,
        selectedNode.kind === 'page' ? undefined : selectedNode.sourceId,
        explain.propertyPath,
      );
      navigate(`${handoff.targetRoute}?contextId=${encodeURIComponent(handoff.contextId)}`);
    } catch (handoffError) {
      setError(
        handoffError instanceof Error
          ? handoffError.message
          : authoringSurfaceText('handoffFailed', locale),
      );
      setExplain(null);
    } finally {
      setHandoffPending(false);
    }
  };

  const stageEdit = useCallback(
    (node: AuthoringNode, property: PropertyCapability, value: unknown, remove = false) => {
      if (contextualConflict || !isAuthoringSessionWritable(session, authoringWriteAllowed)) return;
      const manifestChecksum = manifestByType.get(node.blockType)?.checksum;
      if (!manifestChecksum) {
        setError(authoringSurfaceText('manifestMissing', locale, { blockType: node.blockType }));
        return;
      }
      const previousValue = readSnapshotProperty(
        session.snapshot,
        node.sourceId,
        property.propertyPath,
      );
      const key = `${node.sourceId}:${property.propertyPath}`;
      setPendingEdits((current) => {
        const next = new Map(current);
        const existing = current.get(key);
        const baseValue = existing?.previousValue ?? previousValue;
        const baseRevision = existing?.baseRevision ?? session.revision;
        const operation = remove ? 'REMOVE' : baseValue === undefined ? 'ADD' : 'REPLACE';
        if ((remove && baseValue === undefined) || (!remove && valuesEqual(value, baseValue))) {
          next.delete(key);
        } else {
          next.set(key, {
            key,
            baseRevision,
            blockId: node.sourceId,
            blockLabel: node.label,
            manifestChecksum,
            property,
            operation,
            previousValue: baseValue,
            value,
          });
        }
        setWorkingSchema(materializePendingSchema(schema, session.snapshot, next));
        persistInlineRecovery(session, next, 'DIRTY');
        return next;
      });
      setError(null);
      setSaveReconciliationFeedback(null);
      setStale(false);
    },
    [
      authoringWriteAllowed,
      contextualConflict,
      manifestByType,
      persistInlineRecovery,
      schema,
      session,
    ],
  );

  const saveChanges = useCallback(async () => {
    if (
      !isAuthoringSessionWritable(session, authoringWriteAllowed) ||
      contextualConflict ||
      saving ||
      pendingEdits.size === 0 ||
      session.state !== 'ACTIVE'
    )
      return;
    setSaving(true);
    setError(null);
    setSaveReconciliationFeedback(null);
    let currentSession = session;
    let remaining = new Map(pendingEdits);
    const pendingCountAtSaveStart = pendingEdits.size;
    let reconciledCommittedCount = 0;
    try {
      while (remaining.size > 0) {
        const conflictingEdits = conflictingPendingEdits(currentSession.snapshot, remaining);
        if (conflictingEdits.length > 0) {
          setContextualConflict(
            createContextualConflictState(
              currentSession,
              remaining,
              Math.min(...conflictingEdits.map((edit) => edit.baseRevision)),
            ),
          );
          setStale(true);
          setError(null);
          return;
        }
        const edit = remaining.values().next().value as PendingAuthoringEdit;
        const latestValue = readSnapshotProperty(
          currentSession.snapshot,
          edit.blockId,
          edit.property.propertyPath,
        );
        const mineValue = edit.operation === 'REMOVE' ? undefined : edit.value;
        if (valuesEqual(latestValue, mineValue)) {
          remaining.delete(edit.key);
          setPendingEdits(new Map(remaining));
          persistInlineRecovery(currentSession, remaining, 'DIRTY');
          continue;
        }
        try {
          persistInlineRecovery(currentSession, remaining, 'UNKNOWN_OUTCOME');
          const result = await applyAuthoringPatch(
            currentSession.sessionPid,
            currentSession.revision,
            edit.blockId,
            edit.property.propertyPath,
            edit.operation,
            edit.value,
            edit.manifestChecksum,
          );
          currentSession = result.session;
          remaining.delete(edit.key);
          setSession(currentSession);
          setPendingEdits(new Map(remaining));
          persistInlineRecovery(currentSession, remaining, 'DIRTY');
        } catch (saveFailure) {
          const [sessionProbe, permissionProbe] = await Promise.allSettled([
            loadAuthoringSession(currentSession.sessionPid),
            loadAuthoringPermissionSnapshot(),
          ]);
          const permissionSnapshot =
            permissionProbe.status === 'fulfilled' ? permissionProbe.value : null;
          const permissionRevoked =
            isAuthoringPermissionDeniedError(saveFailure) ||
            Boolean(
              permissionSnapshot &&
              (!permissionSnapshot.canReadDesigner || !permissionSnapshot.canManageDesigner),
            );
          if (permissionRevoked) setSavePermissionRevoked(true);
          if (sessionProbe.status === 'rejected') {
            if (permissionRevoked) {
              setPendingEdits(new Map(remaining));
              setWorkingSchema(
                materializePendingSchema(schema, currentSession.snapshot, remaining),
              );
              persistInlineRecovery(currentSession, remaining, 'UNKNOWN_OUTCOME');
              setSaveReconciliationFeedback({
                tone: 'warning',
                message: savePermissionChangedMessage(
                  pendingCountAtSaveStart - remaining.size,
                  remaining.size,
                  locale,
                ),
              });
              setStale(true);
              setError(null);
              return;
            }
            persistInlineRecovery(currentSession, remaining, 'UNKNOWN_OUTCOME');
            throw new Error('保存结果暂时无法确认；无法读取权威草稿，请联网后重试');
          }
          const latestSession = sessionProbe.value;
          const latestSessionWritable =
            latestSession.state === 'ACTIVE' &&
            (!latestSession.writerLease || latestSession.writerLease.status === 'OWNED') &&
            !permissionRevoked;
          if (latestSession.revision <= currentSession.revision) {
            if (!latestSessionWritable) {
              currentSession = latestSession;
              setSession(currentSession);
              setPendingEdits(new Map(remaining));
              setWorkingSchema(
                materializePendingSchema(schema, currentSession.snapshot, remaining),
              );
              persistInlineRecovery(currentSession, remaining, 'DIRTY');
              setSaveReconciliationFeedback({
                tone: 'warning',
                message: permissionRevoked
                  ? savePermissionChangedMessage(
                      pendingCountAtSaveStart - remaining.size,
                      remaining.size,
                      locale,
                    )
                  : saveAuthorityChangedMessage(latestSession, 0, remaining.size, locale),
              });
              setStale(true);
              setError(null);
              return;
            }
            throw saveFailure;
          }

          const reconciledRemaining = new Map(remaining);
          let committedCount = 0;
          for (const candidate of remaining.values()) {
            const candidateLatestValue = readSnapshotProperty(
              latestSession.snapshot,
              candidate.blockId,
              candidate.property.propertyPath,
            );
            const candidateMineValue =
              candidate.operation === 'REMOVE' ? undefined : candidate.value;
            if (
              reconcileAuthoringSaveProperty(
                candidate.previousValue,
                candidateMineValue,
                candidateLatestValue,
              ) === 'COMMITTED'
            ) {
              reconciledRemaining.delete(candidate.key);
              committedCount += 1;
            }
          }

          currentSession = latestSession;
          remaining = reconciledRemaining;
          reconciledCommittedCount += committedCount;
          setSession(currentSession);
          setPendingEdits(new Map(remaining));
          setWorkingSchema(materializePendingSchema(schema, currentSession.snapshot, remaining));
          persistInlineRecovery(currentSession, remaining, 'DIRTY');
          if (!latestSessionWritable) {
            setSaveReconciliationFeedback({
              tone: 'warning',
              message: permissionRevoked
                ? savePermissionChangedMessage(
                    pendingCountAtSaveStart - remaining.size,
                    remaining.size,
                    locale,
                  )
                : saveAuthorityChangedMessage(
                    latestSession,
                    committedCount,
                    remaining.size,
                    locale,
                  ),
            });
            setStale(true);
            setError(null);
            return;
          }
          const reconciliationConflicts = conflictingPendingEdits(
            currentSession.snapshot,
            remaining,
          );
          if (reconciliationConflicts.length > 0) {
            setSaveReconciliationFeedback({
              tone: 'warning',
              message:
                committedCount > 0
                  ? authoringSurfaceText('saveInterruptedWithConflictsCommitted', locale, {
                      committed: committedCount,
                    })
                  : authoringSurfaceText('saveInterruptedWithConflicts', locale),
            });
            setContextualConflict(
              createContextualConflictState(
                currentSession,
                remaining,
                Math.min(...reconciliationConflicts.map((candidate) => candidate.baseRevision)),
              ),
            );
            setStale(true);
            setError(null);
            return;
          }
          if (committedCount > 0) {
            setSaveReconciliationFeedback({
              tone: 'success',
              message:
                remaining.size === 0
                  ? authoringSurfaceText('saveCompletedAfterInterrupt', locale)
                  : authoringSurfaceText('saveResumingAfterInterrupt', locale, {
                      committed: committedCount,
                      remaining: remaining.size,
                    }),
            });
          }
        }
      }
      setWorkingSchema(schemaFromSnapshot(schema, currentSession.snapshot));
      persistInlineRecovery(currentSession, remaining, 'DIRTY');
      setStale(false);
      if (reconciledCommittedCount > 0) {
        setSaveReconciliationFeedback({
          tone: 'success',
          message:
            remaining.size === 0
              ? pendingCountAtSaveStart > reconciledCommittedCount
                ? authoringSurfaceText('saveReconciledPartial', locale, {
                    reconciled: reconciledCommittedCount,
                    others: pendingCountAtSaveStart - reconciledCommittedCount,
                  })
                : authoringSurfaceText('saveReconciledAll', locale, {
                    count: reconciledCommittedCount,
                  })
              : authoringSurfaceText('saveReconciledRemaining', locale, {
                  count: reconciledCommittedCount,
                  remaining: remaining.size,
                }),
        });
      }
    } catch (saveFailure) {
      setPendingEdits(new Map(remaining));
      setWorkingSchema(materializePendingSchema(schema, currentSession.snapshot, remaining));
      setStale(true);
      setSession(currentSession);
      persistInlineRecovery(currentSession, remaining, 'UNKNOWN_OUTCOME');
      setError(
        saveFailure instanceof Error
          ? authoringSurfaceText('saveFailedKeepLocal', locale, { message: saveFailure.message })
          : authoringSurfaceText('saveFailedKeepLocalGeneric', locale),
      );
    } finally {
      setSaving(false);
    }
  }, [
    authoringWriteAllowed,
    contextualConflict,
    pendingEdits,
    persistInlineRecovery,
    saving,
    schema,
    session,
  ]);

  const continueConflictInStudio = useCallback(() => {
    if (!contextualConflict) return;
    const contextId = storeAuthoringConflictTransfer({
      sessionPid: contextualConflict.latestSession.sessionPid,
      changeSetPid: contextualConflict.latestSession.changeSetPid,
      pagePid: contextualConflict.latestSession.pagePid,
      baseRevision: contextualConflict.baseRevision,
      baseSnapshot: contextualConflict.baseSnapshot,
      mineSnapshot: contextualConflict.mineSnapshot,
    });
    navigate(
      `/unified-designer?authoringSession=${encodeURIComponent(contextualConflict.latestSession.sessionPid)}&conflictContext=${encodeURIComponent(contextId)}`,
    );
  }, [contextualConflict, navigate]);

  const refreshDraft = useCallback(async () => {
    if (!authoringWriteAllowed || !session || contextualConflict) return;
    setError(null);
    try {
      const latest = await loadAuthoringSession(session.sessionPid);
      setSession(latest);
      setWorkingSchema(materializePendingSchema(schema, latest.snapshot, pendingEdits));
      setStale(false);
    } catch (refreshFailure) {
      setError(
        refreshFailure instanceof Error
          ? refreshFailure.message
          : authoringSurfaceText('refreshDraftFailed', locale),
      );
    }
  }, [authoringWriteAllowed, contextualConflict, pendingEdits, schema, session]);

  const submitForReview = useCallback(async () => {
    if (
      !isAuthoringSessionWritable(session, authoringWriteAllowed) ||
      contextualConflict ||
      pendingEdits.size > 0 ||
      submitting ||
      session.state !== 'ACTIVE'
    )
      return;
    setSubmitting(true);
    setError(null);
    try {
      const prepared = session.validationState === 'VALID' && session.impactState === 'KNOWN';
      let latest: AuthoringSession;
      if (prepared) {
        await submitAuthoringSession(session.sessionPid, session.revision);
        latest = await loadAuthoringSession(session.sessionPid);
      } else {
        latest = await prepareAuthoringSession(session.sessionPid, session.revision);
      }
      setSession(latest);
      setWorkingSchema(schemaFromSnapshot(schema, latest.snapshot));
    } catch (submitFailure) {
      setError(
        submitFailure instanceof Error
          ? submitFailure.message
          : authoringSurfaceText('submitReviewFailed', locale),
      );
      try {
        const latest = await loadAuthoringSession(session.sessionPid);
        setSession(latest);
      } catch {
        // Preserve the actionable transition error when a follow-up refresh also fails.
              console.debug('[ContextualAuthoringSurface] intentional fallback — see comment');
      }
    } finally {
      setSubmitting(false);
    }
  }, [authoringWriteAllowed, contextualConflict, pendingEdits.size, schema, session, submitting]);

  const handleGovernanceAction = useCallback(
    async (action: AuthoringGovernanceAction, reason: string) => {
      if (!session || governancePending || !['withdraw', 'reopen'].includes(action)) return;
      setGovernancePending(action);
      setGovernanceError(null);
      try {
        await transitionAuthoringGovernance(action, session, reason);
        const latest = await loadAuthoringSession(session.sessionPid);
        setSession(latest);
        setWorkingSchema(materializePendingSchema(schema, latest.snapshot, pendingEdits));
        setContextualConflict(null);
        setStale(false);
      } catch (governanceFailure) {
        setGovernanceError(
          governanceFailure instanceof Error
            ? governanceFailure.message
            : authoringSurfaceText('governanceResumeFailed', locale),
        );
      } finally {
        setGovernancePending(null);
      }
    },
    [governancePending, pendingEdits, schema, session],
  );

  const takeoverWriterLease = useCallback(
    async (reason: string) => {
      if (!canAdministerDesigner || !session || leaseTakeoverPending) return;
      setLeaseTakeoverPending(true);
      setError(null);
      setLeaseTakeoverFeedback(null);
      const observedLeaseRevision = session.writerLease?.revision ?? 0;
      const applyTakenSession = (taken: AuthoringSession) => {
        setSession(taken);
        setWorkingSchema(materializePendingSchema(schema, taken.snapshot, pendingEdits));
        if (pendingEdits.size > 0 && taken.revision > session.revision) {
          setContextualConflict(
            createContextualConflictState(
              taken,
              pendingEdits,
              Math.min(...[...pendingEdits.values()].map((edit) => edit.baseRevision)),
            ),
          );
          setStale(true);
        } else {
          setContextualConflict(null);
          setStale(false);
        }
      };
      try {
        const taken = await takeoverAuthoringWriterLease(
          session.sessionPid,
          session.revision,
          session.writerLease?.revision ?? 0,
          reason,
        );
        applyTakenSession(taken);
      } catch (takeoverFailure) {
        let authoritativeReloaded = false;
        let reconciliation: WriterLeaseTakeoverReconciliation = 'UNCHANGED';
        try {
          const latest = await loadAuthoringSession(session.sessionPid);
          authoritativeReloaded = true;
          reconciliation = reconcileWriterLeaseTakeover(observedLeaseRevision, latest.writerLease);
          if (reconciliation === 'COMMITTED_HERE') applyTakenSession(latest);
          else {
            setSession(latest);
            setWorkingSchema(materializePendingSchema(schema, latest.snapshot, pendingEdits));
          }
        } catch {
          // Keep the current read-only snapshot when the authoritative reload also fails.
                  console.debug('[ContextualAuthoringSurface] intentional fallback — see comment');
      }
        if (reconciliation === 'COMMITTED_HERE') {
          setLeaseTakeoverFeedback({
            tone: 'success',
            message: authoringSurfaceText('leaseTakeoverCompleted', locale),
          });
        } else if (reconciliation === 'COMMITTED_ELSEWHERE') {
          setLeaseTakeoverFeedback({
            tone: 'warning',
            message: authoringSurfaceText('leaseTakeoverLost', locale),
          });
        } else {
          setError(describeWriterLeaseTakeoverFailure(takeoverFailure, authoritativeReloaded));
        }
      } finally {
        setLeaseTakeoverPending(false);
      }
    },
    [canAdministerDesigner, leaseTakeoverPending, pendingEdits, schema, session],
  );

  if (!session) {
    return (
      <div className="relative" data-testid="contextual-authoring-runtime">
        {children}
        {canConfigure && !localRecoveryAvailable && headerActions
          ? createPortal(
              <button
                type="button"
                onClick={enter}
                onPointerDown={captureEntryInteraction}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' || event.key === ' ') captureEntryInteraction();
                }}
                disabled={opening}
                className="border-border-strong bg-panel text-text hover:bg-hover focus-visible:ring-primary inline-flex h-8 items-center gap-2 rounded-md border px-3 text-sm font-medium focus-visible:ring-2 disabled:cursor-wait disabled:opacity-50"
                data-testid="contextual-authoring-enter"
              >
                <FilePenLine className="h-4 w-4" aria-hidden="true" />
                {opening
                  ? authoringSurfaceText('enteringConfiguration', locale)
                  : recoveryPolicyError
                    ? authoringSurfaceText('retryPolicyAndConfigure', locale)
                    : recoveryPolicy
                      ? authoringSurfaceText('configurePage', locale)
                      : authoringSurfaceText('loadingRecoveryPolicy', locale)}
              </button>,
              headerActions,
            )
          : null}
        {localRecoveryAvailable ? (
          <div
            role="alert"
            className="border-status-amber bg-status-amber-bg text-status-amber fixed right-6 bottom-20 z-30 max-w-md rounded-lg border px-4 py-3 text-sm shadow-lg"
            data-testid="authoring-local-recovery"
          >
            <div className="flex items-start gap-2">
              <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <div className="font-semibold">
                  {authoringSurfaceText('localRecoveryFoundTitle', locale)}
                </div>
                <p className="mt-1 leading-5">
                  {authoringSurfaceText('localRecoveryFoundBody', locale)}
                </p>
                {localRecoveryCandidateCount > 1 ? (
                  <p className="mt-1 leading-5">
                    {authoringSurfaceText('localRecoveryMultipleCandidates', locale, {
                      count: localRecoveryCandidateCount,
                    })}
                  </p>
                ) : null}
                {error ? (
                  <p
                    className="mt-2 font-medium text-red-700"
                    data-testid="authoring-local-recovery-error"
                  >
                    {error}
                  </p>
                ) : null}
                <div className="mt-3 flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => void restoreLocalRecovery()}
                    disabled={!canConfigure || localRecoveryPending}
                    className="bg-primary text-primary-foreground rounded-md px-3 py-1.5 font-medium disabled:cursor-not-allowed disabled:opacity-60"
                    data-testid="authoring-local-recovery-resume"
                  >
                    {localRecoveryPending
                      ? authoringSurfaceText('restoringDraft', locale)
                      : authoringSurfaceText('restoreAndReconcile', locale)}
                  </button>
                  <button
                    type="button"
                    onClick={discardLocalRecovery}
                    disabled={localRecoveryPending}
                    className="border-border-strong bg-panel text-text rounded-md border px-3 py-1.5 font-medium disabled:cursor-not-allowed disabled:opacity-60"
                    data-testid="authoring-local-recovery-discard"
                  >
                    {authoringSurfaceText('discardLocalRecovery', locale)}
                  </button>
                </div>
              </div>
            </div>
          </div>
        ) : null}
        {error && !localRecoveryAvailable ? (
          <div
            role="alert"
            className="border-status-red bg-status-red-bg fixed right-6 bottom-20 z-30 max-w-sm rounded-lg border px-4 py-3 text-sm text-red-800 shadow-lg"
          >
            {error}
          </div>
        ) : null}
        {recoveryPolicyError && !error && !localRecoveryAvailable ? (
          <div
            role="alert"
            className="border-status-red bg-status-red-bg fixed right-6 bottom-20 z-30 max-w-sm rounded-lg border px-4 py-3 text-sm text-red-800 shadow-lg"
          >
            {authoringSurfaceText('recoveryPolicyPendingNotice', locale, {
              message: recoveryPolicyError ?? '',
            })}
          </div>
        ) : null}
      </div>
    );
  }

  const breadcrumbs = ancestorChain(selectedNode, nodeIndex.byId);
  const selectedManifest = manifestByType.get(selectedNode.blockType);

  return (
    <section
      className="border-border bg-subtle relative flex h-[calc(100dvh-4rem)] min-h-[36rem] flex-col overflow-hidden border"
      data-testid="contextual-authoring-surface"
      data-mode={effectiveMode}
      data-read-only={authoringReadOnly ? 'true' : 'false'}
    >
      <AuthoringToolbar
        mode={mode}
        temporaryMode={altPressed}
        onModeChange={setMode}
        onOutline={() => setOutlineOpen(true)}
        onInspector={() => setInspectorOpen(true)}
        onNewPage={() =>
          setExplain({
            intent: 'NEW_PAGE',
            title: authoringSurfaceText('newPageExplainTitle', locale),
            reason: authoringSurfaceText('newPageExplainReason', locale),
          })
        }
        onExit={exit}
      />

      {writeBlocked ? (
        <div
          role="status"
          className="border-status-amber bg-status-amber-bg text-status-amber mx-3 mt-3 flex items-center gap-2 rounded-md border px-3 py-2 text-sm"
          data-testid="authoring-write-blocked"
        >
          <LockKeyhole className="h-4 w-4" />
          {authoringSurfaceText('writeBlockedNotice', locale)}
        </div>
      ) : null}
      {localRecoveryStorageFailed ? (
        <div
          role="alert"
          className="border-status-red bg-status-red-bg mx-3 mt-3 rounded-md border px-3 py-2 text-sm text-red-800"
          data-testid="authoring-local-recovery-storage-failed"
        >
          {describeAuthoringRecoveryFailure(recoveryPolicy ?? 'DISABLED')}
        </div>
      ) : null}
      {!authoringWriteAllowed && !permissionSaveReconciliationActive ? (
        <div
          role="alert"
          className="border-status-amber bg-status-amber-bg text-status-amber mx-3 mt-3 flex items-start gap-2 rounded-md border px-3 py-2 text-sm"
          data-testid="authoring-permission-revoked"
        >
          <LockKeyhole className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{authoringSurfaceText('permissionRevokedNotice', locale)}</span>
        </div>
      ) : null}
      <div className="mx-3 mt-2">
        <AuthoringRiskSummary session={session} compact />
      </div>
      {session.validationState === 'INVALID' ? (
        <div className="mx-3 mt-3">
          <AuthoringValidationNotice session={session} maxVisibleIssues={8} />
        </div>
      ) : null}
      {session.impactState !== 'KNOWN' && session.revision > 1 ? (
        <div className="mx-3 mt-3">
          <AuthoringImpactNotice session={session} />
        </div>
      ) : null}
      {['IN_REVIEW', 'APPROVED', 'REJECTED'].includes(session.changeSetStatus) ? (
        <div className="mx-3 mt-3">
          <AuthoringGovernanceNotice
            session={session}
            currentUserId={user?.id}
            canManage={authoringWriteAllowed}
            canReview={false}
            canPublish={false}
            pendingAction={governancePending}
            error={governanceError}
            onAction={handleGovernanceAction}
          />
        </div>
      ) : null}
      {authoringWriteAllowed ? (
        <div className="mx-3 mt-3">
          <AuthoringWriterLeaseNotice
            lease={session.writerLease}
            canTakeover={canAdministerDesigner}
            pending={leaseTakeoverPending}
            onTakeover={takeoverWriterLease}
          />
        </div>
      ) : null}
      {leaseTakeoverFeedback ? (
        <div
          className={`mx-3 mt-3 rounded-md border px-3 py-2 text-sm ${
            leaseTakeoverFeedback.tone === 'success'
              ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
              : 'border-status-amber bg-status-amber-bg text-status-amber'
          }`}
          data-tone={leaseTakeoverFeedback.tone}
          data-testid="writer-lease-takeover-feedback"
          role="status"
        >
          {leaseTakeoverFeedback.message}
        </div>
      ) : null}
      {contextualConflict ? (
        <div
          className="border-status-amber bg-status-amber-bg text-status-amber mx-3 mt-3 flex flex-wrap items-center justify-between gap-3 rounded-md border px-3 py-3 text-sm"
          data-testid="contextual-authoring-conflict"
          role="alert"
        >
          <div className="flex min-w-0 items-start gap-2">
            <GitCompare className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <div className="font-semibold">
                {authoringSurfaceText('conflictMustAdjudicateTitle', locale)}
              </div>
              <div className="mt-1 text-xs">
                {authoringSurfaceText('conflictDetail', locale, {
                  baseRevision: contextualConflict.baseRevision,
                  latestRevision: contextualConflict.latestSession.revision,
                  pendingCount: contextualConflict.pendingCount,
                })}
              </div>
            </div>
          </div>
          <button
            type="button"
            onClick={continueConflictInStudio}
            className="min-h-9 rounded-md bg-amber-700 px-3 text-sm font-semibold text-white hover:bg-amber-800"
            data-testid="contextual-authoring-conflict-studio"
          >
            {authoringSurfaceText('viewConflictResolution', locale)}
          </button>
        </div>
      ) : null}
      {error ? (
        <div
          role="alert"
          className="border-status-red bg-status-red-bg mx-3 mt-3 rounded-md border px-3 py-2 text-sm text-red-800"
        >
          {error}
        </div>
      ) : null}
      {saveReconciliationFeedback ? (
        <div
          role="status"
          className={`mx-3 mt-3 rounded-md border px-3 py-2 text-sm ${
            saveReconciliationFeedback.tone === 'success'
              ? 'border-emerald-300 bg-emerald-50 text-emerald-900'
              : 'border-amber-300 bg-amber-50 text-amber-900'
          }`}
          data-testid="authoring-save-reconciliation-feedback"
          data-tone={saveReconciliationFeedback.tone}
        >
          {saveReconciliationFeedback.message}
        </div>
      ) : null}

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {(outlineOpen || inspectorOpen) && (
          <button
            type="button"
            aria-label={authoringSurfaceText('closeSidePanels', locale)}
            onClick={() => {
              setOutlineOpen(false);
              setInspectorOpen(false);
            }}
            className="absolute inset-0 z-30 bg-slate-950/20 2xl:hidden"
          />
        )}
        <OutlinePanel
          root={rootNode}
          selectedId={selectedNode.id}
          open={outlineOpen}
          onClose={() => setOutlineOpen(false)}
          onSelect={selectNode}
        />

        <main className="min-w-0 flex-1 overflow-auto bg-slate-100 p-2 sm:p-4">
          <div className="border-border bg-panel mb-3 flex min-h-9 flex-wrap items-center gap-1 rounded-md border px-3 py-1.5 text-xs text-slate-500">
            {breadcrumbs.map((node, index) => (
              <React.Fragment key={node.id}>
                {index > 0 ? <ChevronRight className="h-3.5 w-3.5" /> : null}
                <button
                  type="button"
                  className={
                    node.id === selectedNode.id
                      ? 'font-semibold text-blue-700'
                      : 'hover:text-slate-900'
                  }
                  onClick={() => selectNode(node.id)}
                >
                  {node.label}
                </button>
              </React.Fragment>
            ))}
          </div>
          <div
            ref={runtimeRootRef}
            className="border-border bg-panel rounded-lg border shadow-sm"
            onClickCapture={handleRuntimeClick}
            onSubmitCapture={(event) => {
              event.preventDefault();
              event.stopPropagation();
              setWriteBlocked(true);
            }}
            data-testid="contextual-authoring-canvas"
          >
            {renderRuntime ? renderRuntime(runtimeSchema) : children}
          </div>
        </main>

        <InspectorPanel
          node={selectedNode}
          manifest={selectedManifest}
          session={session}
          readOnly={authoringReadOnly}
          open={inspectorOpen}
          onClose={() => setInspectorOpen(false)}
          onHandoff={(property) =>
            setExplain({
              intent: 'PAGE_STRUCTURE',
              title: authoringSurfaceText('enterStudioTitle', locale),
              reason: explainHandoffReason(selectedNode, property, locale),
              propertyPath: property?.propertyPath,
            })
          }
          onEdit={stageEdit}
        />
      </div>

      <ChangeDock
        session={session}
        edits={[...pendingEdits.values()]}
        saving={saving}
        submitting={submitting}
        stale={stale}
        readOnly={authoringReadOnly}
        readOnlyLabel={authoringReadOnlyLabel(
          session,
          authoringWriteAllowed,
          Boolean(contextualConflict),
          locale,
        )}
        onDiff={() => setDiffOpen(true)}
        onSave={saveChanges}
        onRefresh={refreshDraft}
        onSubmit={submitForReview}
      />
      {diffOpen ? (
        <DiffDialog edits={[...pendingEdits.values()]} onClose={() => setDiffOpen(false)} />
      ) : null}
      {explain ? (
        <ExplainDialog
          state={explain}
          node={selectedNode}
          pending={handoffPending}
          onCancel={() => setExplain(null)}
          onContinue={createHandoff}
        />
      ) : null}
    </section>
  );
}

function AuthoringToolbar({
  mode,
  temporaryMode,
  onModeChange,
  onOutline,
  onInspector,
  onNewPage,
  onExit,
}: {
  mode: AuthoringMode;
  temporaryMode: boolean;
  onModeChange: (mode: AuthoringMode) => void;
  onOutline: () => void;
  onInspector: () => void;
  onNewPage: () => void;
  onExit: () => void;
}) {
  const { locale } = useI18n();
  return (
    <header className="border-border bg-panel sticky top-0 z-20 flex min-h-14 flex-wrap items-center gap-2 border-b px-3 py-2">
      <div className="mr-auto flex min-w-0 items-center gap-2">
        <ShieldCheck className="h-5 w-5 shrink-0 text-blue-600" />
        <div className="min-w-0">
          <div className="truncate text-sm font-semibold text-slate-900">
            {authoringSurfaceText('configurationMode', locale)}
          </div>
          <div className="truncate text-xs text-emerald-700">
            {authoringSurfaceText('isolatedChangeSetSubtitle', locale)}
          </div>
        </div>
      </div>
      <button
        type="button"
        className="border-border inline-flex min-h-9 items-center gap-1.5 rounded-md border px-2.5 text-sm text-slate-700 hover:bg-slate-50 2xl:hidden"
        onClick={onOutline}
        data-testid="authoring-outline-open"
      >
        <PanelLeft className="h-4 w-4" />
        {authoringSurfaceText('outline', locale)}
      </button>
      <div
        className="border-border flex rounded-md border bg-slate-50 p-0.5"
        role="group"
        aria-label={authoringSurfaceText('configurationMode', locale)}
      >
        <ModeButton active={mode === 'select'} onClick={() => onModeChange('select')}>
          <MousePointer2 className="h-4 w-4" />
          {authoringSurfaceText('modeSelect', locale)}
        </ModeButton>
        <ModeButton active={mode === 'interact'} onClick={() => onModeChange('interact')}>
          <Eye className="h-4 w-4" />
          {authoringSurfaceText('modeInteractPreview', locale)}
        </ModeButton>
      </div>
      {temporaryMode ? (
        <span className="text-xs text-blue-700">
          {authoringSurfaceText('altTemporarySwitch', locale)}
        </span>
      ) : null}
      <select
        aria-label={authoringSurfaceText('roleStructurePreview', locale)}
        className="border-border bg-panel rounded-md border px-2 py-1.5 text-sm text-slate-700"
        defaultValue="current"
      >
        <option value="current">{authoringSurfaceText('currentRoleStructure', locale)}</option>
      </select>
      <button
        type="button"
        className="border-border inline-flex min-h-9 items-center gap-1.5 rounded-md border px-2.5 text-sm text-slate-700 hover:bg-slate-50"
        onClick={onNewPage}
      >
        <Plus className="h-4 w-4" />
        {authoringSurfaceText('newPageMenu', locale)}
      </button>
      <button
        type="button"
        className="border-border inline-flex min-h-9 items-center gap-1.5 rounded-md border px-2.5 text-sm text-slate-700 hover:bg-slate-50 2xl:hidden"
        onClick={onInspector}
        data-testid="authoring-inspector-open"
      >
        <PanelRight className="h-4 w-4" />
        {authoringSurfaceText('properties', locale)}
      </button>
      <button
        type="button"
        className="border-border inline-flex min-h-9 items-center gap-1.5 rounded-md border px-2.5 text-sm text-slate-700 hover:bg-slate-50"
        onClick={onExit}
      >
        <X className="h-4 w-4" />
        {authoringSurfaceText('exit', locale)}
      </button>
    </header>
  );
}

function ModeButton({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`inline-flex min-h-8 items-center gap-1.5 rounded px-2.5 text-sm ${
        active
          ? 'bg-white font-medium text-blue-700 shadow-sm'
          : 'text-slate-500 hover:text-slate-900'
      }`}
    >
      {children}
    </button>
  );
}

function OutlinePanel({
  root,
  selectedId,
  open,
  onClose,
  onSelect,
}: {
  root: AuthoringNode;
  selectedId: string;
  open: boolean;
  onClose: () => void;
  onSelect: (id: string) => void;
}) {
  const panelRef = useRef<HTMLElement>(null);
  const { locale } = useI18n();
  useModalFocusTrap(open, panelRef, onClose);
  return (
    <aside
      ref={panelRef}
      className={`border-border bg-panel z-40 w-64 shrink-0 overflow-auto border-r max-md:fixed max-md:inset-0 max-md:w-screen 2xl:relative 2xl:block ${
        open ? 'absolute inset-y-0 left-0 block shadow-2xl' : 'hidden'
      }`}
      aria-label={authoringSurfaceText('pageOutline', locale)}
      aria-modal={open || undefined}
      role={open ? 'dialog' : undefined}
      data-testid="authoring-outline"
    >
      <PanelHeader title={authoringSurfaceText('pageOutline', locale)} onClose={onClose} />
      <div className="p-2">
        <OutlineNode node={root} selectedId={selectedId} onSelect={onSelect} />
      </div>
    </aside>
  );
}

function OutlineNode({
  node,
  selectedId,
  onSelect,
}: {
  node: AuthoringNode;
  selectedId: string;
  onSelect: (id: string) => void;
}) {
  return (
    <div>
      <button
        type="button"
        onClick={() => onSelect(node.id)}
        className={`flex min-h-9 w-full items-center gap-2 rounded-md px-2 text-left text-sm ${
          node.id === selectedId
            ? 'bg-blue-50 font-medium text-blue-700'
            : 'text-slate-700 hover:bg-slate-50'
        }`}
        style={{ paddingLeft: `${Math.min(node.depth * 14 + 8, 64)}px` }}
        data-testid={`authoring-outline-${node.id}`}
      >
        {node.kind === 'page' ? (
          <Layers3 className="h-4 w-4" />
        ) : (
          <span className="h-1.5 w-1.5 rounded-full bg-slate-300" />
        )}
        <span className="truncate">{node.label}</span>
        <span className="ml-auto text-[10px] text-slate-400 uppercase">{node.kind}</span>
      </button>
      {node.children.map((child) => (
        <OutlineNode key={child.id} node={child} selectedId={selectedId} onSelect={onSelect} />
      ))}
    </div>
  );
}

function InspectorPanel({
  node,
  manifest,
  session,
  readOnly,
  open,
  onClose,
  onHandoff,
  onEdit,
}: {
  node: AuthoringNode;
  manifest?: CapabilityManifest;
  session: AuthoringSession;
  readOnly: boolean;
  open: boolean;
  onClose: () => void;
  onHandoff: (property?: PropertyCapability) => void;
  onEdit: (
    node: AuthoringNode,
    property: PropertyCapability,
    value: unknown,
    remove?: boolean,
  ) => void;
}) {
  const panelRef = useRef<HTMLElement>(null);
  const { locale } = useI18n();
  useModalFocusTrap(open, panelRef, onClose);
  const properties = Object.values(manifest?.properties ?? {}).sort((left, right) =>
    left.propertyPath.localeCompare(right.propertyPath),
  );
  return (
    <aside
      ref={panelRef}
      className={`border-border bg-panel z-40 w-80 max-w-[calc(100vw-2rem)] shrink-0 overflow-auto border-l max-md:fixed max-md:inset-0 max-md:w-screen max-md:max-w-none 2xl:relative 2xl:block ${
        open ? 'absolute inset-y-0 right-0 block shadow-2xl' : 'hidden'
      }`}
      aria-label={authoringSurfaceText('propertyInspector', locale)}
      aria-modal={open || undefined}
      role={open ? 'dialog' : undefined}
      data-testid="authoring-inspector"
    >
      <PanelHeader title={authoringSurfaceText('propertyInspector', locale)} onClose={onClose} />
      <div className="space-y-4 p-4">
        <div>
          <div className="text-xs font-semibold tracking-wide text-slate-400 uppercase">
            {authoringSurfaceText('currentObject', locale)}
          </div>
          <div className="mt-1 text-base font-semibold text-slate-900">{node.label}</div>
          <div className="mt-1 text-xs text-slate-500">
            {objectTypeLabel(node.blockType, locale)}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2 text-xs">
          <StatusCell
            label={authoringSurfaceText('statusRisk', locale)}
            value={session.riskLevel}
          />
          <StatusCell
            label={authoringSurfaceText('statusPublish', locale)}
            value={publishLabel(session.publishPolicy, locale)}
          />
          <StatusCell
            label={authoringSurfaceText('statusValidation', locale)}
            value={session.validationState}
          />
          <StatusCell
            label={authoringSurfaceText('statusRevision', locale)}
            value={`r${session.revision}`}
          />
        </div>
        <div className="border-status-amber bg-status-amber-bg rounded-md border p-3 text-xs text-amber-900">
          {authoringSurfaceText('capabilityListNotice', locale)}
        </div>
        <div>
          <div className="mb-2 text-xs font-semibold tracking-wide text-slate-400 uppercase">
            {authoringSurfaceText('configurableProperties', locale)}
          </div>
          {properties.length ? (
            <div className="space-y-2">
              {properties.map((property) => (
                <PropertyEditor
                  key={property.propertyPath}
                  node={node}
                  property={property}
                  disabled={readOnly}
                  onEdit={onEdit}
                  onHandoff={() => onHandoff(property)}
                />
              ))}
            </div>
          ) : (
            <div className="rounded-md border border-dashed border-slate-300 p-3 text-xs text-slate-500">
              {authoringSurfaceText('noInlineCapabilityNotice', locale)}
            </div>
          )}
        </div>
        <button
          type="button"
          disabled={readOnly}
          onClick={() => onHandoff()}
          className="inline-flex min-h-10 w-full items-center justify-center gap-2 rounded-md bg-blue-600 px-3 text-sm font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-300"
        >
          <Settings2 className="h-4 w-4" />
          {authoringSurfaceText('advancedSettings', locale)}
        </button>
      </div>
    </aside>
  );
}

function PropertyEditor({
  node,
  property,
  disabled,
  onEdit,
  onHandoff,
}: {
  node: AuthoringNode;
  property: PropertyCapability;
  disabled: boolean;
  onEdit: (
    node: AuthoringNode,
    property: PropertyCapability,
    value: unknown,
    remove?: boolean,
  ) => void;
  onHandoff: () => void;
}) {
  const value = readPointer(node.source, property.propertyPath);
  const { locale } = useI18n();
  const editable = property.route === 'INLINE' || property.route === 'GUIDED_INLINE';
  const kind = propertyEditorKind(property.propertyPath, value);
  const fieldId = `authoring-property-${node.id}-${property.propertyPath}`.replace(
    /[^A-Za-z0-9_-]/g,
    '-',
  );

  if (!editable) {
    return (
      <button
        type="button"
        onClick={property.route === 'HANDOFF_STUDIO' ? onHandoff : undefined}
        disabled={property.route !== 'HANDOFF_STUDIO'}
        className={`border-border w-full rounded-md border p-2 text-left ${
          property.route === 'HANDOFF_STUDIO'
            ? 'hover:border-blue-300 hover:bg-blue-50'
            : 'cursor-not-allowed opacity-70'
        }`}
      >
        <PropertyHeader property={property} />
        <div className="mt-1 flex items-center justify-between text-[11px] text-slate-500">
          <span>{routeLabel(property.route, locale)}</span>
          {property.route === 'HANDOFF_STUDIO' ? (
            <span className="text-blue-700">
              {authoringSurfaceText('advancedSettingsArrow', locale)}
            </span>
          ) : null}
        </div>
      </button>
    );
  }

  return (
    <div
      className="border-border rounded-md border p-2"
      data-testid={`authoring-property-${property.propertyPath}`}
    >
      <label htmlFor={fieldId} className="block">
        <PropertyHeader property={property} />
        <span className="mt-1 block text-[11px] text-slate-500">
          {routeLabel(property.route, locale)}
          {property.rolePreviewRequired ? authoringSurfaceText('roleReviewSuffix', locale) : ''}
        </span>
      </label>
      <div className="mt-2 flex items-start gap-2">
        {kind === 'boolean' ? (
          <select
            id={fieldId}
            value={value === true ? 'true' : value === false ? 'false' : ''}
            disabled={disabled}
            onChange={(event) => {
              if (event.target.value === '') onEdit(node, property, undefined, true);
              else onEdit(node, property, event.target.value === 'true');
            }}
            className="border-border min-h-9 min-w-0 flex-1 rounded-md border bg-white px-2 text-sm"
          >
            <option value="">{authoringSurfaceText('notSet', locale)}</option>
            <option value="true">{authoringSurfaceText('booleanTrue', locale)}</option>
            <option value="false">{authoringSurfaceText('booleanFalse', locale)}</option>
          </select>
        ) : kind === 'number' ? (
          <input
            id={fieldId}
            type="number"
            value={typeof value === 'number' ? value : ''}
            disabled={disabled}
            onChange={(event) => {
              if (event.target.value === '') onEdit(node, property, undefined, true);
              else onEdit(node, property, Number(event.target.value));
            }}
            className="border-border min-h-9 min-w-0 flex-1 rounded-md border px-2 text-sm"
          />
        ) : kind === 'json' ? (
          <textarea
            id={fieldId}
            rows={3}
            value={formatEditorValue(value)}
            disabled={disabled}
            onChange={(event) => {
              const parsed = parseEditorJson(event.target.value);
              if (parsed.ok) onEdit(node, property, parsed.value);
            }}
            className="border-border min-w-0 flex-1 rounded-md border px-2 py-1.5 font-mono text-xs"
            aria-describedby={`${fieldId}-hint`}
          />
        ) : (
          <input
            id={fieldId}
            type="text"
            value={typeof value === 'string' ? value : ''}
            disabled={disabled}
            onChange={(event) => onEdit(node, property, event.target.value)}
            className="border-border min-h-9 min-w-0 flex-1 rounded-md border px-2 text-sm"
          />
        )}
        <button
          type="button"
          disabled={disabled || value === undefined}
          onClick={() => onEdit(node, property, undefined, true)}
          className="border-border min-h-9 rounded-md border px-2 text-xs text-slate-500 hover:bg-slate-50 disabled:opacity-40"
        >
          {authoringSurfaceText('reset', locale)}
        </button>
      </div>
      {kind === 'json' ? (
        <p id={`${fieldId}-hint`} className="mt-1 text-[11px] text-slate-500">
          {authoringSurfaceText('jsonFormatHint', locale)}
        </p>
      ) : null}
    </div>
  );
}

function PropertyHeader({ property }: { property: PropertyCapability }) {
  const { locale } = useI18n();
  return (
    <span className="flex items-center gap-2">
      <code className="min-w-0 flex-1 truncate text-xs text-slate-700">
        {propertyLabel(property.propertyPath, locale)}
      </code>
      <RiskBadge risk={property.risk} />
    </span>
  );
}

function ChangeDock({
  session,
  edits,
  saving,
  submitting,
  stale,
  readOnly,
  readOnlyLabel,
  onDiff,
  onSave,
  onRefresh,
  onSubmit,
}: {
  session: AuthoringSession;
  edits: PendingAuthoringEdit[];
  saving: boolean;
  submitting: boolean;
  stale: boolean;
  readOnly: boolean;
  readOnlyLabel: string;
  onDiff: () => void;
  onSave: () => void;
  onRefresh: () => void;
  onSubmit: () => void;
}) {
  const { locale } = useI18n();
  const validationErrors =
    session.validationState === 'INVALID' ? (session.validation?.errorCount ?? 1) : 0;
  const prepared = session.validationState === 'VALID' && session.impactState === 'KNOWN';
  const submitLabel = prepared
    ? authoringSurfaceText('submitForReview', locale)
    : session.impactState === 'FAILED'
      ? authoringSurfaceText('retryImpactAnalysis', locale)
      : authoringSurfaceText('validationAndImpact', locale);
  return (
    <footer className="border-border bg-panel sticky bottom-0 z-20 flex min-h-14 flex-wrap items-center gap-3 border-t px-3 py-2 text-sm">
      <div className="mr-auto flex flex-wrap items-center gap-3">
        <strong className="text-slate-900">
          {authoringSurfaceText('unsavedCount', locale, { count: edits.length })}
        </strong>
        <span className="text-slate-600">
          {authoringSurfaceText('draftChangesCount', locale, {
            count: Math.max(0, session.revision - 1),
          })}
        </span>
        <span className={validationErrors ? 'text-red-700' : 'text-slate-600'}>
          {authoringSurfaceText('validationErrorCount', locale, { count: validationErrors })}
        </span>
        {readOnly ? (
          <span className="rounded bg-blue-50 px-2 py-1 text-xs font-medium text-blue-700">
            {readOnlyLabel}
          </span>
        ) : null}
      </div>
      {stale && !readOnly ? (
        <button
          type="button"
          onClick={onRefresh}
          disabled={readOnly}
          className="border-status-amber text-status-amber inline-flex min-h-9 items-center gap-1.5 rounded-md border px-3 text-sm"
        >
          {authoringSurfaceText('refreshBaselineKeepLocal', locale)}
        </button>
      ) : null}
      <DockButton
        icon={<GitCompare className="h-4 w-4" />}
        label={authoringSurfaceText('diff', locale)}
        disabled={edits.length === 0}
        onClick={onDiff}
      />
      <DockButton
        icon={saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
        label={
          saving ? authoringSurfaceText('saving', locale) : authoringSurfaceText('save', locale)
        }
        disabled={readOnly || saving || edits.length === 0}
        onClick={onSave}
      />
      <DockButton
        icon={<Eye className="h-4 w-4" />}
        label={authoringSurfaceText('livePreview', locale)}
        disabled
      />
      <DockButton
        label={
          submitting
            ? prepared
              ? authoringSurfaceText('submitting', locale)
              : authoringSurfaceText('analyzing', locale)
            : submitLabel
        }
        disabled={
          readOnly ||
          submitting ||
          edits.length > 0 ||
          validationErrors > 0 ||
          session.impactState === 'STALE' ||
          session.revision <= 1
        }
        onClick={onSubmit}
      />
    </footer>
  );
}

function isAuthoringSessionWritable(
  session: AuthoringSession | null,
  canConfigure: boolean,
): session is AuthoringSession {
  return Boolean(
    canConfigure &&
    session?.state === 'ACTIVE' &&
    (!session.writerLease || session.writerLease.status === 'OWNED'),
  );
}

function authoringReadOnlyLabel(
  session: AuthoringSession,
  canConfigure: boolean,
  hasConflict: boolean,
  locale: string,
): string {
  if (!canConfigure) return authoringSurfaceText('readOnlyPermissionRevoked', locale);
  if (hasConflict) return authoringSurfaceText('readOnlyConflictPending', locale);
  if (session.writerLease?.status === 'EXPIRED')
    return authoringSurfaceText('leaseExpired', locale);
  if (session.writerLease && session.writerLease.status !== 'OWNED')
    return authoringSurfaceText('readOnlyLeaseHeldElsewhere', locale);
  if (session.state === 'READ_ONLY') return authoringSurfaceText('readOnlyFrozen', locale);
  return session.state;
}

function DockButton({
  icon,
  label,
  disabled = false,
  onClick,
}: {
  icon?: React.ReactNode;
  label: string;
  disabled?: boolean;
  onClick?: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className="border-border inline-flex min-h-9 items-center gap-1.5 rounded-md border px-3 text-sm text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:text-slate-400"
    >
      {icon}
      {label}
    </button>
  );
}

function DiffDialog({ edits, onClose }: { edits: PendingAuthoringEdit[]; onClose: () => void }) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const { locale } = useI18n();
  useModalFocusTrap(true, dialogRef, onClose);
  return (
    <div
      ref={dialogRef}
      className="fixed inset-0 z-[70] grid place-items-center bg-slate-950/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="authoring-diff-title"
    >
      <div className="bg-panel flex max-h-[80vh] w-full max-w-3xl flex-col rounded-xl border border-slate-200 shadow-2xl">
        <div className="flex items-center justify-between border-b border-slate-200 p-4">
          <div>
            <h2 id="authoring-diff-title" className="font-semibold text-slate-900">
              {authoringSurfaceText('pendingDiffTitle', locale)}
            </h2>
            <p className="mt-1 text-xs text-slate-500">
              {authoringSurfaceText('pendingDiffSubtitle', locale)}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={authoringSurfaceText('closeDiff', locale)}
            className="rounded p-2 hover:bg-slate-100"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="min-h-0 flex-1 overflow-auto p-4">
          {edits.length ? (
            <div className="space-y-3">
              {edits.map((edit) => (
                <div key={edit.key} className="border-border rounded-lg border p-3 text-sm">
                  <div className="flex flex-wrap items-center gap-2">
                    <strong>{edit.blockLabel}</strong>
                    <code className="text-xs text-slate-500">{edit.property.propertyPath}</code>
                    <RiskBadge risk={edit.property.risk} />
                    <span className="ml-auto text-xs text-slate-500">{edit.operation}</span>
                  </div>
                  <div className="mt-3 grid gap-2 sm:grid-cols-2">
                    <DiffValue
                      label={authoringSurfaceText('beforeLabel', locale)}
                      value={edit.previousValue}
                      tone="old"
                    />
                    <DiffValue
                      label={authoringSurfaceText('afterLabel', locale)}
                      value={edit.operation === 'REMOVE' ? undefined : edit.value}
                      tone="new"
                    />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="rounded-md border border-dashed p-6 text-center text-sm text-slate-500">
              {authoringSurfaceText('noPendingChanges', locale)}
            </div>
          )}
        </div>
        <div className="flex justify-end border-t border-slate-200 p-4">
          <button
            type="button"
            onClick={onClose}
            className="border-border min-h-10 rounded-md border px-4 text-sm"
          >
            {authoringSurfaceText('backToConfiguration', locale)}
          </button>
        </div>
      </div>
    </div>
  );
}

function DiffValue({ label, value, tone }: { label: string; value: unknown; tone: 'old' | 'new' }) {
  const { locale } = useI18n();
  return (
    <div className={tone === 'old' ? 'rounded bg-red-50 p-2' : 'rounded bg-emerald-50 p-2'}>
      <div className="text-[11px] font-semibold text-slate-500 uppercase">{label}</div>
      <pre className="mt-1 text-xs break-all whitespace-pre-wrap text-slate-700">
        {formatDiffValue(value, locale)}
      </pre>
    </div>
  );
}

function ExplainDialog({
  state,
  node,
  pending,
  onCancel,
  onContinue,
}: {
  state: ExplainState;
  node: AuthoringNode;
  pending: boolean;
  onCancel: () => void;
  onContinue: () => void;
}) {
  const dialogRef = useRef<HTMLDivElement>(null);
  const { locale } = useI18n();
  useModalFocusTrap(true, dialogRef, onCancel);
  return (
    <div
      ref={dialogRef}
      className="fixed inset-0 z-[70] grid place-items-center bg-slate-950/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="handoff-title"
    >
      <div className="bg-panel w-full max-w-lg rounded-xl border border-slate-200 shadow-2xl">
        <div className="flex items-start gap-3 border-b border-slate-200 p-5">
          <div className="rounded-full bg-amber-100 p-2 text-amber-700">
            <AlertTriangle className="h-5 w-5" />
          </div>
          <div>
            <h2 id="handoff-title" className="font-semibold text-slate-900">
              {state.title}
            </h2>
            <p className="mt-1 text-sm text-slate-600">{state.reason}</p>
          </div>
        </div>
        <div className="space-y-3 p-5 text-sm">
          <div className="rounded-md bg-slate-50 p-3">
            <div>
              <span className="text-slate-500">{authoringSurfaceText('targetObject', locale)}</span>
              {node.label}
            </div>
            <div className="mt-1">
              <span className="text-slate-500">
                {authoringSurfaceText('carriedContent', locale)}
              </span>
              {authoringSurfaceText('carriedContentValue', locale)}
            </div>
            <div className="mt-1">
              <span className="text-slate-500">{authoringSurfaceText('safetyMethod', locale)}</span>
              {authoringSurfaceText('safetyMethodValue', locale)}
            </div>
          </div>
          <p className="text-xs text-slate-500">{authoringSurfaceText('urlPrivacyNote', locale)}</p>
        </div>
        <div className="flex justify-end gap-2 border-t border-slate-200 p-4">
          <button
            type="button"
            onClick={onCancel}
            className="border-border min-h-10 rounded-md border px-4 text-sm text-slate-700 hover:bg-slate-50"
          >
            {authoringSurfaceText('cancel', locale)}
          </button>
          <button
            type="button"
            onClick={onContinue}
            disabled={pending}
            className="min-h-10 rounded-md bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 disabled:opacity-60"
          >
            {pending
              ? authoringSurfaceText('establishingContext', locale)
              : authoringSurfaceText('continueToStudio', locale)}
          </button>
        </div>
      </div>
    </div>
  );
}

function PanelHeader({ title, onClose }: { title: string; onClose: () => void }) {
  const { locale } = useI18n();
  return (
    <div className="border-border flex min-h-12 items-center justify-between border-b px-4">
      <h2 className="text-sm font-semibold text-slate-900">{title}</h2>
      <button
        type="button"
        onClick={onClose}
        className="rounded p-1 text-slate-500 hover:bg-slate-100 2xl:hidden"
        aria-label={authoringSurfaceText('closePanelTitle', locale, { title })}
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}

function StatusCell({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md bg-slate-50 p-2">
      <div className="text-slate-400">{label}</div>
      <div className="mt-0.5 font-semibold text-slate-700">{value}</div>
    </div>
  );
}

function objectTypeLabel(blockType: string, locale: string): string {
  const key = (
    {
      page: 'objectTypePage',
      list: 'objectTypeList',
      table: 'objectTypeTable',
      form: 'objectTypeForm',
      detail: 'objectTypeDetail',
      column: 'objectTypeColumn',
      field: 'objectTypeField',
      action: 'objectTypeAction',
    } as Record<string, AuthoringSurfaceTextKey>
  )[blockType];
  return key
    ? authoringSurfaceText(key, locale)
    : authoringSurfaceText('objectTypeDefault', locale);
}

function RiskBadge({ risk }: { risk: string }) {
  const tone =
    risk === 'L0'
      ? 'bg-emerald-100 text-emerald-700'
      : risk === 'L1'
        ? 'bg-blue-100 text-blue-700'
        : risk === 'L2'
          ? 'bg-amber-100 text-amber-700'
          : 'bg-red-100 text-red-700';
  return <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${tone}`}>{risk}</span>;
}

function captureInteractionContext(recordPid?: string, selection?: string) {
  const url = `${window.location.pathname}${window.location.search}${window.location.hash}`;
  const search = new URLSearchParams(window.location.search);
  const filters = collectQueryState(
    search,
    (key) =>
      key === 'q' ||
      key === 'search' ||
      key === 'filter' ||
      key === 'filters' ||
      key.startsWith('filter.') ||
      key.startsWith('filter['),
  );
  const sort = collectQueryState(
    search,
    (key) => key === 'sort' || key === 'order' || key === 'orderBy',
  );
  return {
    route: url,
    ...(recordPid ? { recordPid } : {}),
    ...(search.get('tab') ? { tabId: search.get('tab')! } : {}),
    ...(Object.keys(filters).length > 0 ? { filters } : {}),
    ...(Object.keys(sort).length > 0 ? { sort } : {}),
    scroll: captureInteractionScroll(),
    viewport: {
      width: window.innerWidth,
      height: window.innerHeight,
      scale: window.devicePixelRatio,
    },
    ...(selection ? { selection, outlinePath: [selection] } : {}),
  };
}

function collectQueryState(
  search: URLSearchParams,
  include: (key: string) => boolean,
): Record<string, string[]> {
  const result: Record<string, string[]> = {};
  search.forEach((value, key) => {
    if (!include(key)) return;
    (result[key] ??= []).push(value);
  });
  return result;
}

function readAuthoringReturnRequest(): { sessionPid: string; focusBlockId: string | null } | null {
  if (typeof window === 'undefined') return null;
  const search = new URLSearchParams(window.location.search);
  const sessionPid = search.get('authoringReturn');
  if (sessionPid) {
    const request = {
      sessionPid,
      focusBlockId: search.get('authoringFocus'),
      returnRoute: authoringReturnBusinessRoute(),
    };
    try {
      window.sessionStorage.setItem(AUTHORING_RETURN_REQUEST_STORAGE_KEY, JSON.stringify(request));
    } catch {
      // URL transport remains sufficient when per-tab storage is unavailable.
          console.debug('[ContextualAuthoringSurface] intentional fallback — see comment');
      }
    return request;
  }
  try {
    const raw = window.sessionStorage.getItem(AUTHORING_RETURN_REQUEST_STORAGE_KEY);
    if (!raw) return null;
    const cached = JSON.parse(raw) as Record<string, unknown>;
    if (
      typeof cached.sessionPid !== 'string' ||
      typeof cached.returnRoute !== 'string' ||
      cached.returnRoute !== authoringReturnBusinessRoute()
    ) {
      return null;
    }
    return {
      sessionPid: cached.sessionPid,
      focusBlockId: typeof cached.focusBlockId === 'string' ? cached.focusBlockId : null,
    };
  } catch {
    return null;
  }
}

function clearAuthoringReturnParams(): void {
  const url = new URL(window.location.href);
  url.searchParams.delete('authoringReturn');
  url.searchParams.delete('authoringFocus');
  const cleanRoute = `${url.pathname}${url.search}${url.hash}`;
  window.history.replaceState(window.history.state, '', cleanRoute);
}

function authoringReturnBusinessRoute(): string {
  const url = new URL(window.location.href);
  url.searchParams.delete('authoringReturn');
  url.searchParams.delete('authoringFocus');
  return `${url.pathname}${url.search}${url.hash}`;
}

function clearCachedAuthoringReturnRequest(): void {
  try {
    window.sessionStorage.removeItem(AUTHORING_RETURN_REQUEST_STORAGE_KEY);
  } catch {
    // Best effort only; route matching prevents a stale request leaking to a different page.
      console.debug('[ContextualAuthoringSurface] intentional fallback — see comment');
      }
}

function contextSelectionId(context: Record<string, unknown>): string | null {
  if (typeof context.selection === 'string' && context.selection) return context.selection;
  if (!Array.isArray(context.outlinePath)) return null;
  const last = context.outlinePath
    .filter((value): value is string => typeof value === 'string')
    .at(-1);
  return last || null;
}

type AuthoringScrollContext = { x: number; y: number; container?: string };

function captureInteractionScroll(): AuthoringScrollContext {
  const container = document.querySelector<HTMLElement>('[data-aura-scroll-container]');
  if (!container) return { x: window.scrollX, y: window.scrollY };
  const containerId = container.dataset.auraScrollContainer;
  return {
    x: container.scrollLeft,
    y: container.scrollTop,
    ...(containerId ? { container: containerId } : {}),
  };
}

function restoreInteractionScroll(scroll: AuthoringScrollContext): void {
  if (scroll.container) {
    const container = document.querySelector<HTMLElement>(
      `[data-aura-scroll-container="${cssEscape(scroll.container)}"]`,
    );
    if (container) {
      container.scrollTo(scroll.x, scroll.y);
      return;
    }
  }
  window.scrollTo(scroll.x, scroll.y);
}

function contextScroll(context: Record<string, unknown>): AuthoringScrollContext {
  const scroll = context.scroll;
  if (!scroll || typeof scroll !== 'object' || Array.isArray(scroll)) return { x: 0, y: 0 };
  const value = scroll as Record<string, unknown>;
  return {
    x: finiteNumber(value.x),
    y: finiteNumber(value.y),
    ...(typeof value.container === 'string' && value.container
      ? { container: value.container }
      : {}),
  };
}

function finiteNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0;
}

function buildAuthoringTree(
  schema: ContextualAuthoringSurfaceProps['schema'],
  translate?: (key: string) => string,
  locale: string = 'zh-CN',
): AuthoringNode {
  const page: AuthoringNode = {
    id: schema.id,
    sourceId: schema.id,
    kind: 'page',
    blockType: 'page',
    label: localizedLabel(
      schema.title,
      schema.pageKey || authoringSurfaceText('defaultPageLabel', locale),
      translate,
    ),
    parentId: null,
    depth: 0,
    source: schema as unknown as Record<string, unknown>,
    children: [],
  };
  page.children = (schema.blocks || []).map((block, index) =>
    buildBlockNode(
      block as Record<string, unknown>,
      page.id,
      1,
      `block-${index}`,
      translate,
      locale,
    ),
  );
  return page;
}

function buildBlockNode(
  block: Record<string, unknown>,
  parentId: string,
  depth: number,
  fallback: string,
  translate?: (key: string) => string,
  locale: string = 'zh-CN',
): AuthoringNode {
  const sourceId = String(block.id || `${parentId}/${fallback}`);
  const blockType = String(block.blockType || 'block');
  const node: AuthoringNode = {
    id: sourceId,
    sourceId,
    kind: 'block',
    blockType,
    label: localizedLabel(block.title, blockTypeLabel(blockType, locale), translate),
    parentId,
    depth,
    source: block,
    children: [],
  };
  const nestedBlocks = Array.isArray(block.blocks) ? block.blocks : [];
  nestedBlocks.forEach((child, index) => {
    if (child && typeof child === 'object') {
      node.children.push(
        buildBlockNode(
          child as Record<string, unknown>,
          node.id,
          depth + 1,
          `block-${index}`,
          translate,
          locale,
        ),
      );
    }
  });
  addLeafNodes(node, 'field', listValues(block.fields));
  const table =
    block.table && typeof block.table === 'object'
      ? (block.table as Record<string, unknown>)
      : null;
  addLeafNodes(
    node,
    'field',
    listValues(block.columns).length ? listValues(block.columns) : listValues(table?.columns),
  );
  addLeafNodes(node, 'action', listValues(block.buttons));
  addLeafNodes(node, 'action', listValues(block.rowActions));
  addLeafNodes(node, 'action', listValues(table?.rowActions));
  listValues(block.tabs).forEach((tab, tabIndex) => {
    listValues(tab.blocks).forEach((child, childIndex) => {
      node.children.push(
        buildBlockNode(
          child,
          node.id,
          depth + 1,
          `tab-${tabIndex}-${childIndex}`,
          translate,
          locale,
        ),
      );
    });
  });
  return node;
}

function addLeafNodes(
  parent: AuthoringNode,
  kind: 'field' | 'action',
  values: Record<string, unknown>[],
  translate?: (key: string) => string,
) {
  values.forEach((value, index) => {
    const identity = String(value.id || value.field || value.code || `${kind}-${index}`);
    parent.children.push({
      id: `${parent.id}/${kind}:${identity}`,
      sourceId: String(value.id || identity),
      kind,
      blockType: kind === 'field' ? 'field' : 'action',
      label: localizedLabel(value.label, String(value.field || value.code || identity), translate),
      parentId: parent.id,
      depth: parent.depth + 1,
      source: value,
      children: [],
    });
  });
}

function listValues(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value)
    ? value.filter((item): item is Record<string, unknown> =>
        Boolean(item && typeof item === 'object'),
      )
    : [];
}

function indexTree(root: AuthoringNode) {
  const byId = new Map<string, AuthoringNode>();
  const bySourceId = new Map<string, AuthoringNode>();
  const visit = (node: AuthoringNode) => {
    byId.set(node.id, node);
    if (!bySourceId.has(node.sourceId)) bySourceId.set(node.sourceId, node);
    node.children.forEach(visit);
  };
  visit(root);
  return { byId, bySourceId };
}

function ancestorChain(node: AuthoringNode, index: Map<string, AuthoringNode>): AuthoringNode[] {
  const chain = [node];
  let parentId = node.parentId;
  while (parentId) {
    const parent = index.get(parentId);
    if (!parent) break;
    chain.unshift(parent);
    parentId = parent.parentId;
  }
  return chain;
}

function localizedLabel(
  value: unknown,
  fallback: string,
  translate?: (key: string) => string,
): string {
  if (typeof value === 'string' && value.trim()) {
    // `$i18n:<key>` labels must resolve (or degrade to a readable key segment),
    // never leak the raw token into the structure tree.
    if (value.startsWith('$i18n:')) {
      const key = value.slice(6);
      if (translate) {
        const resolved = translate(key);
        if (resolved && resolved !== value) return resolved;
      }
      return key.split('.').pop() || key;
    }
    return value;
  }
  if (value && typeof value === 'object') {
    try {
      return getLocalizedText(value as Record<string, string>, 'zh-CN', (key) => key) || fallback;
    } catch {
      return fallback;
    }
  }
  return fallback;
}

function blockTypeLabel(blockType: string, locale: string): string {
  const key = (
    {
      table: 'blockTypeTable',
      list: 'blockTypeList',
      filters: 'blockTypeFilters',
      toolbar: 'blockTypeToolbar',
      form: 'blockTypeForm',
      'form-section': 'blockTypeFormSection',
      'detail-section': 'blockTypeDetailSection',
      chart: 'blockTypeChart',
      tabs: 'blockTypeTabs',
      description: 'blockTypeDescription',
      'rich-text': 'blockTypeRichText',
    } as Record<string, AuthoringSurfaceTextKey>
  )[blockType];
  return key ? authoringSurfaceText(key, locale) : blockType;
}

function isSafePreviewInteraction(target: HTMLElement): boolean {
  const interactive = target.closest<HTMLElement>(
    'button, a, input, select, textarea, [role="tab"], [role="button"]',
  );
  if (!interactive) return true;
  if (interactive.matches('a, input, select, textarea, [role="tab"]')) return true;
  const testId = interactive.dataset.testid || '';
  return (
    interactive.getAttribute('aria-expanded') !== null ||
    interactive.getAttribute('aria-controls') !== null ||
    /(tab|toggle|expand|collapse|pagination|page-size|filter-search|filter-reset)/i.test(testId)
  );
}

function explainHandoffReason(
  node: AuthoringNode,
  property?: PropertyCapability,
  locale: string = 'zh-CN',
): string {
  if (property?.route === 'HANDOFF_STUDIO') {
    return authoringSurfaceText('handoffPropertyReason', locale, {
      propertyPath: property.propertyPath,
      effectTags:
        property.effectTags.join('、') ||
        authoringSurfaceText('effectTagsBusinessSemantics', locale),
    });
  }
  if (node.kind === 'page') return authoringSurfaceText('handoffPageReason', locale);
  return authoringSurfaceText('handoffNoInlineReason', locale);
}

function routeLabel(route: string, locale: string): string {
  const key = (
    {
      INLINE: 'routeInline',
      GUIDED_INLINE: 'routeGuidedInline',
      HANDOFF_STUDIO: 'routeHandoffStudio',
      DENY: 'routeDeny',
    } as Record<string, AuthoringSurfaceTextKey>
  )[route];
  return key ? authoringSurfaceText(key, locale) : route;
}

function publishLabel(policy: string, locale: string): string {
  const key = (
    {
      DIRECT_ALLOWED: 'publishDirectAllowed',
      DEFAULT_REVIEW: 'publishDefaultReview',
      REQUIRED_REVIEW: 'publishRequiredReview',
      STUDIO_APPROVAL: 'publishStudioApproval',
      DENIED: 'publishDenied',
    } as Record<string, AuthoringSurfaceTextKey>
  )[policy];
  return key ? authoringSurfaceText(key, locale) : policy;
}

function schemaFromSnapshot(
  schema: UnifiedSchema,
  snapshot: Record<string, unknown>,
): UnifiedSchema {
  if (!snapshot || typeof snapshot !== 'object') return schema;
  return {
    ...schema,
    ...snapshot,
    id: schema.id,
    blocks: Array.isArray(snapshot.blocks) ? snapshot.blocks : schema.blocks,
  } as UnifiedSchema;
}

/**
 * Keep the recursive server-owned tree in the authoring state so outline selection and structure
 * edits use stable IDs. Existing page renderers consume the canonical flat runtime shape, so the
 * preview passes through the same DTO canonicalizer used on first page load instead of dispatching
 * kind roots such as `list`, `form`, or `detail` as if they were business blocks.
 */
function schemaForRuntimePreview(schema: UnifiedSchema): UnifiedSchema {
  return canonicalizePageSchemaDto({
    ...(schema as unknown as PageSchemaDTO),
    pid: schema.id,
    pageKey: schema.pageKey || schema.id,
    kind: schema.kind,
  });
}

function materializePendingSchema(
  schema: UnifiedSchema,
  snapshot: Record<string, unknown>,
  edits: Map<string, PendingAuthoringEdit>,
): UnifiedSchema {
  const result = cloneJson(schemaFromSnapshot(schema, snapshot));
  edits.forEach((edit) => {
    const block = findObjectById(result as unknown, edit.blockId);
    if (!block) return;
    applyPointer(
      block,
      edit.property.propertyPath,
      edit.operation === 'REMOVE' ? undefined : edit.value,
      edit.operation === 'REMOVE',
    );
  });
  return result;
}

function materializePendingSnapshot(
  snapshot: Record<string, unknown>,
  edits: Map<string, PendingAuthoringEdit>,
): Record<string, unknown> {
  const result = cloneJson(snapshot);
  edits.forEach((edit) => {
    const block = findObjectById(result, edit.blockId);
    if (!block) return;
    applyPointer(
      block,
      edit.property.propertyPath,
      edit.operation === 'REMOVE' ? undefined : edit.value,
      edit.operation === 'REMOVE',
    );
  });
  return result;
}

function conflictingPendingEdits(
  latestSnapshot: Record<string, unknown>,
  edits: Map<string, PendingAuthoringEdit>,
): PendingAuthoringEdit[] {
  return [...edits.values()].filter((edit) => {
    const latestValue = readSnapshotProperty(
      latestSnapshot,
      edit.blockId,
      edit.property.propertyPath,
    );
    const mineValue = edit.operation === 'REMOVE' ? undefined : edit.value;
    return !valuesEqual(latestValue, edit.previousValue) && !valuesEqual(latestValue, mineValue);
  });
}

function createContextualConflictState(
  latestSession: AuthoringSession,
  edits: Map<string, PendingAuthoringEdit>,
  baseRevision: number,
): ContextualConflictState {
  const baseSnapshot = reconstructPendingBaseSnapshot(latestSession.snapshot, edits);
  return {
    baseRevision,
    latestSession,
    baseSnapshot,
    mineSnapshot: materializePendingSnapshot(baseSnapshot, edits),
    pendingCount: edits.size,
  };
}

function reconstructPendingBaseSnapshot(
  latestSnapshot: Record<string, unknown>,
  edits: Map<string, PendingAuthoringEdit>,
): Record<string, unknown> {
  const result = cloneJson(latestSnapshot);
  edits.forEach((edit) => {
    const block = findObjectById(result, edit.blockId);
    if (!block) return;
    applyPointer(
      block,
      edit.property.propertyPath,
      edit.previousValue,
      edit.previousValue === undefined,
    );
  });
  return result;
}

function readSnapshotProperty(
  snapshot: Record<string, unknown>,
  blockId: string,
  propertyPath: string,
): unknown {
  const block = findObjectById(snapshot, blockId);
  return block ? readPointer(block, propertyPath) : undefined;
}

function findObjectById(value: unknown, id: string): Record<string, unknown> | null {
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = findObjectById(item, id);
      if (found) return found;
    }
    return null;
  }
  if (!value || typeof value !== 'object') return null;
  const object = value as Record<string, unknown>;
  if (object.id === id) return object;
  for (const child of Object.values(object)) {
    const found = findObjectById(child, id);
    if (found) return found;
  }
  return null;
}

function readPointer(object: Record<string, unknown>, propertyPath: string): unknown {
  const segments = pointerSegments(propertyPath);
  let value: unknown = object;
  for (const segment of segments) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    value = (value as Record<string, unknown>)[segment];
  }
  return value;
}

function applyPointer(
  object: Record<string, unknown>,
  propertyPath: string,
  value: unknown,
  remove: boolean,
) {
  const segments = pointerSegments(propertyPath);
  if (segments.length === 0) return;
  let parent = object;
  for (const segment of segments.slice(0, -1)) {
    const child = parent[segment];
    if (!child || typeof child !== 'object' || Array.isArray(child)) {
      parent[segment] = {};
    }
    parent = parent[segment] as Record<string, unknown>;
  }
  const leaf = segments[segments.length - 1];
  if (remove) delete parent[leaf];
  else parent[leaf] = value;
}

function pointerSegments(propertyPath: string): string[] {
  if (!propertyPath.startsWith('/')) return [];
  return propertyPath
    .slice(1)
    .split('/')
    .map((part) => part.replace(/~1/g, '/').replace(/~0/g, '~'));
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function valuesEqual(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function saveAuthorityChangedMessage(
  latestSession: AuthoringSession,
  committedCount: number,
  remainingCount: number,
  locale: string,
): string {
  const authority =
    latestSession.state !== 'ACTIVE'
      ? authoringSurfaceText('authorityChangeSetState', locale, { state: latestSession.state })
      : latestSession.writerLease?.status === 'EXPIRED'
        ? authoringSurfaceText('leaseExpired', locale)
        : authoringSurfaceText('authorityLeaseTransferred', locale);
  if (committedCount > 0) {
    return remainingCount > 0
      ? authoringSurfaceText('authorityChangedPartial', locale, {
          committed: committedCount,
          authority,
          remaining: remainingCount,
        })
      : authoringSurfaceText('authorityChangedCompleted', locale, { authority });
  }
  return authoringSurfaceText('authorityChangedIncomplete', locale, { authority });
}

function savePermissionChangedMessage(
  savedCount: number,
  remainingCount: number,
  locale: string,
): string {
  if (savedCount > 0) {
    return remainingCount > 0
      ? authoringSurfaceText('permissionRevokedPartial', locale, {
          saved: savedCount,
          remaining: remainingCount,
        })
      : authoringSurfaceText('permissionRevokedCompleted', locale);
  }
  return authoringSurfaceText('permissionRevokedIncomplete', locale);
}

function propertyEditorKind(
  propertyPath: string,
  value: unknown,
): 'text' | 'number' | 'boolean' | 'json' {
  if (typeof value === 'boolean' || /\/(visible|enabled)$/.test(propertyPath)) return 'boolean';
  if (typeof value === 'number' || /\/(span|height|pageSize)$/.test(propertyPath)) return 'number';
  if (
    (value != null && typeof value === 'object') ||
    /\/(defaultSort|defaultFilter|visibleWhen)$/.test(propertyPath)
  ) {
    return 'json';
  }
  return 'text';
}

function propertyLabel(propertyPath: string, locale: string): string {
  const key = (
    {
      '/title': 'propTitle',
      '/layout/span': 'propLayoutSpan',
      '/props/label': 'propDisplayName',
      '/props/visible': 'propVisible',
      '/props/icon': 'propIcon',
      '/props/variant': 'propVariant',
      '/props/density': 'propDensity',
      '/props/pageSize': 'propPageSize',
      '/props/defaultSort': 'propDefaultSort',
      '/props/defaultFilter': 'propDefaultFilter',
      '/props/content': 'propContent',
      '/props/height': 'propHeight',
      '/props/defaultTab': 'propDefaultTab',
    } as Record<string, AuthoringSurfaceTextKey>
  )[propertyPath];
  return key ? authoringSurfaceText(key, locale) : propertyPath;
}

function formatEditorValue(value: unknown): string {
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  return JSON.stringify(value, null, 2);
}

function parseEditorJson(value: string): { ok: true; value: unknown } | { ok: false } {
  if (!value.trim()) return { ok: true, value: null };
  try {
    return { ok: true, value: JSON.parse(value) };
  } catch {
    return { ok: false };
  }
}

function formatDiffValue(value: unknown, locale: string): string {
  if (value === undefined) return authoringSurfaceText('diffValueUnset', locale);
  if (typeof value === 'string')
    return value || authoringSurfaceText('diffValueEmptyString', locale);
  return JSON.stringify(value, null, 2);
}

function cssEscape(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') return CSS.escape(value);
  return value.replace(/["\\]/g, '\\$&');
}

export const contextualAuthoringTestUtils = {
  buildAuthoringTree,
  captureInteractionScroll,
  contextScroll,
  indexTree,
  isSafePreviewInteraction,
  restoreInteractionScroll,
};
