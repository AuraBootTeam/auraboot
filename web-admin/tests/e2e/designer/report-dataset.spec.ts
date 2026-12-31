import {
  checkR06ThreeScopedNamedQueriesJoinAt,
  checkR06PhysicalModelAndGovernedSemanticMetric,
  checkR06AMillionInputFactsAreGrouped,
  checkR06ConcurrentPaymentCommitCannotSplitA,
  checkR06DeniedSemanticSourcesAndIncompatibleSnapshots,
  checkR06ReconciliationBySellerIsEquivalentFor,
  checkR06ManagerReconcilesAuthorizedRecordsAndSelf,
  checkR06IdenticalReportCodesInDistinctTenants,
  checkR06SemanticTotalsRecomputeAVGDistinctAnd,
  checkR06AProtectedAmountBlocksSourceGrouping,
} from './report-cases-sources';
import {
  checkR07BudgetMatrixExpandsParentKeysAnd,
  checkR07SelfScopeCannotUseAnotherOwner,
  checkR06StreamingExportChecksAllMillionRows,
  checkR06ExportSourceOverflowNeverProducesA,
  checkR06SubmitADurableExportForThe,
  checkR06DesignerExportSurvivesRefreshAndInvalidates,
  checkR06SignedStagingBatchMustMatchAll,
  checkR06ConcurrentAdmissionsKeepMillionRowArtifacts,
  checkC05C06R08R16AuthorizedChildAnd,
  checkR15GrowTheMonthlySellerMatrixAnd,
} from './report-cases-large-exports';
import {
  checkRT01RT02RT03RT04SealedRunFrozen,
  checkRT05RunningCancellationStaleFencesRetentionAnd,
  checkRT06IndependentSubscriptionInboxesEnforceRowScope,
  checkR09PublishRunAsReaderRollBack,
  checkB01BlankBlockModelDragReorderUndo,
  checkB02PublishNineBlocksReadSealedChart,
  checkR12CompareSealedDonutPrintCopyPDF,
} from './report-cases-runtime';
import {
  checkDS01IndependentDesignerJoinsCustomersToOrders,
  checkDS02SemanticSemanticMetricNamedQueryCatalog,
  checkDS03IndependentDatasetRevisionsEnforceAuthorPermissions,
  checkDS04DragModelsConnectTwoHopsInspect,
  checkDP01PrepareTwoModelProjectionsInspectFused,
  checkDP02MillionRowSQLPartialsSpillAnd,
  checkDP03PartialAggregatesMatchRowExecutionEnforce,
} from './report-cases-datasets';
import {
  checkDP04MaterializedPartitionsRefreshAfterAnAuthorized,
  checkDP05Join960OrdersTo1920Details,
  checkCGP01ProcessedSharedDataExpandsTwoLevels,
  checkCGP02LedgerAndBudgetTemplatesPreserveBindings,
  checkCX02ConfigureAVersionedChildInNested,
} from './report-cases-pipeline';
import {
  checkSplitPG09CP03NestedCellGridKeepsCorrelated,
  checkIA02ReaderScopeAppliesToChoicesTotals,
  checkUP02BidirectionalDashboardFiltersAndChartAnd,
  checkUP03ComposeAndReorderBlockInputsDerive,
  checkUP04OneReaderSelectionFiltersIndependentSheet,
  checkNC02DragBrushDrillDownRefreshLive,
  checkNC03ChartRefreshRechecksReaderScopeOwnership,
  checkNC04NativeBrushAndMultiSelectDashboard,
  checkPP03PersonalQueriesStayPrivateAndFive,
  checkDS05AlignFiveBusinessFactsWithUnequal,
} from './report-cases-interactions';
import {
  checkFE06PreserveARealWorkflowDraftAcross,
  checkFE01CorePostsANativeBudgetWithout,
  checkFE06CoreRetainsAMissingWorkflowBinding,
  checkFE01SubmitApprovedModelFieldsOnceReject,
  checkFE02AuthorAnEntryGridAndPaste,
  checkFE08EditIrregularMergedEntrySlotsAnd,
  checkFE10RecheckFieldMasksAndRowScope,
  checkFE03SeparateSubmitterAndReviewerRejectSelf,
  checkFE04RollbackEarlierRowsWhenALater,
  checkFE05SubmitACustomerAndLinkedOrders,
} from './report-cases-entry';
import {
  checkPO01MoveAReportFavoriteShareOpen,
  checkPO02InheritedAudienceAndOperationLimitsRevoke,
  checkPO06ChooseDirectoryAudiencesReloadNamesAnd,
  checkPO03PersonalAndDepartmentAudiencesFollowConcurrent,
  checkRV01RequestReviewInDesignerRequireA,
  checkRV02TransferAReleaseAcrossEnvironmentsReview,
  checkAC01ConfigureAndReopenAdvancedChartsExercise,
} from './report-cases-governance';
import {
  checkAC02MapRoutesAndDirectedFlowsCross,
  checkAC03ImportCodedAdministrativeLevelsPublishDrill,
  checkAC04ConfigureASparseHeatmapBrushExact,
  checkSC01ArrangeAndGroupChartTilesRotate,
  checkPV01DragMeasuresAndDimensionsPivotTotals,
  checkPV02CompareReorderedDimensionsAndRecomputeDistinct,
  checkCL01LocalWorkCalendarGatedDeliveryAnd,
  checkPF01ReuseIsOptInScopedIdempotent,
  checkMB01TouchInputValidationLandscapeRecoveryAnd,
  checkMB02TapMarksRotateAndReturnTo,
  checkEM01EmbedViaSessionSwitchRecordDeny,
} from './report-cases-delivery';
import {
  checkTM01DomainInstallCopyCompileSealCompare,
  checkAI01MatchSheetHeadersRejectUnknownFields,
  checkFE09AnnualBudgetRequiresDepartmentAndFinance,
  checkFE06BindAnAssignedWorkflowReturnResubmit,
  checkAP01ModelProcessApprovalAndReportDraft,
  checkTM02DomainReconcileEachPrintedPageAnd,
  checkPO05ResumeTheExactDraftSubmitAnd,
  checkPO04TaskCenterLimitsHistoryToAuthorized,
  checkPP04PP10PickOrganizationChildDepartmentAnd,
  checkPP05CascadeGroupCompanyDepartmentEmployeeAnd,
  checkDS06ReconcileFivePhysicalModelsAtUnequal,
} from './report-cases-templates';
import {
  checkAnnualFE07DispatchAnAnnualBudgetRemind,
  checkCL02WaitForBothDeliveriesAndCompensate,
  checkCL03RecoverAnOverdueScheduleWithBounded,
  checkPhysicalPP11PhysicalOptionsEnforceGrantsMasks,
  checkDS07AllocateTwoPaymentsByDistinctBridge,
  checkEM02BindAPublishedReportOnOrder,
  checkEM03DragARelatedReportOntoThe,
  checkEM04MapOrderKeysAndADate,
  checkPO07WorkbenchOpensPublishedReportsAndTasks,
  checkPO08ManageALiveExportQueueWith,
} from './report-cases-parameters';
import {
  checkPV03ThreeFactsOnOneAuthenticatedBoard,
  checkPV04SelfScopeExcludesAPeerReceipt,
  checkPG06OversizedReceiptGroupKeepsNestedChild,
  checkAI03MapAMergedHeaderAndCompare,
  checkR4AnalysisCenterOpensResourcesFavoritesOperations,
  checkR4AnalysisCenterIsolatesReadersAndDrops,
  checkI09Partitions,
  checkR5ModelPivotReconcilesD04RankedTuples,
  checkR5SharedDatasetPinsTheRevisionAnd,
} from './report-cases-analysis';
import {
  checkR8ComposeALiveExplorationReusePresent,
  checkR8PlusSharedVersionsRulesMobileConcurrent,
  checkR8EditorsResolveConflictingTitlesAndSerialize,
  checkR10BlockBlockCellGridDesignsLinkedEntry,
  checkR10RollbackACustomerAndItsFirst,
  checkR11KindDrillsCensusBoundariesIdentifiesA,
  checkR11ReconcilesDistinctDirectedEndpointsInOne,
} from './report-cases-boards';
import {
  checkA04TwoSelfScopedReadersConsumeOne,
  checkA05OpenCellGridSnapshotAndDashboardLose,
  checkF05ReplaysJoinedCleanedAndGroupedOrders,
  checkP1B01SharedRecipeThroughAgentD04,
  checkP1B02SealedBranchReadsScopedCross,
  checkP1B02TruncatesOnlyTheProvenanceOf,
} from './report-cases-readers';
import {
  checkP1B03ModeCompareRecheckAndUndo,
  checkP1B03OnlyRepairsTheZeroInstance,
  checkP1B04ModeWorkbookNullsKeysReorder,
  checkP1B04ConcurrentRequestsReplayACommitted,
  checkP1B04FailedLastRowDuringRevision,
  checkB05CollaboratorsMergeAdditionsRemovalAndMovement,
  checkReconnectsAfter60SecondsOfflineRetainingFilters,
} from './report-cases-collaboration';
import {
  checkC03ThreeReaderSurfacesCause,
  checkI03RealAgentProjectionTermAndCalendar,
  checkC02CrossYearReviewDistinguishesOriginalOrders,
  checkC04RepeatableQueryCostReplay,
  checkP1C05GeneratedChartCapacitiesAndPublished,
  checkP1C05CrossExpansionNestedOrdersConsecutive,
  checkP1C05NaturalInboxDeliveryAndRetry,
  checkP1C06GroupMembershipFollowsThePrinted,
  checkP1C06MatrixHitIsPositionalAnd,
  checkP1C06WindowScopesDistinguishCalendarHistory,
  checkP1C08ModeEnglishEnglishChineseDictionary,
  checkG02BoundedReaderSearchRechecksLivePublication,
} from './report-cases-publication';
import {
  checkD01D02ModeFromCatalogToResults,
  checkD05D06QuickModeFromOrdersTo,
  checkD07D08CertifiedBusinessDataFollowUps,
  checkD09DrillConfirmOnceReplayAndResolve,
  checkF03ConcurrentExportReplayReturnsOneJob,
  checkD12TransferWithoutGrantsAndRejectA,
  checkD14D11ReconcileSixTemplatesAfterSwitching,
} from './report-cases-catalog';
import {
  checkD13CompareSerialAndConcurrentModelPreview,
  checkD11BatchFieldAndExpandedFormulaEdits,
  checkD12DetectIdleReportsAndSharedVersion,
  checkModeBlockF02BlockPrivateDraftReturn,
  checkE03ConversionSnapshotRecheckRefusalAndCancellation,
  checkE05CalendarLookupMobileAmountsAndScoped,
  checkF05ProcessedAnomalyPersonalFollowUpAnd,
  checkF04FiscalPeriodAndMobileAmountLayout,
  checkF04ChooseTheDateFieldBeforeStarting,
  checkF06RepresentativeCasesInvalidateOnResultRevision,
} from './report-cases-workbench';
import {
  checkF06ExternalTimeoutDuplicateAcknowledgmentRefusalThrottling,
  checkF07FullControlsForWeightedAndClosing,
  checkG06TraceLimitIsExplicitAndSource,
  checkG05TenantSubscriptionDeliversWhileAnotherTenant,
  checkG08SevenBusinessDaysHistoricalReplayReceipt,
  checkG07ImportedTwoSheetWorkbookMapsBusiness,
  checkH01BusinessAndExplorationPagesReauthorizeTied,
  checkH02OwnerHandoverChangesABoundedResponsibility,
  checkH02DeepCatalogReturnsToPageTwenty,
} from './report-cases-operations';
import {
  checkH00DeadlineMatchesTheSealedResultIn,
  checkH02DynamicLibraryRejectsAShiftedFavorite,
  checkH07VerifyImportedSheetAgainstLiveTotals,
  checkH07xI07GroupMappingAcrossReportsLocked,
  checkI05SealedKindContributionSourceCorrectionAnd,
  checkI06ReviewMissingReferencesRejectStaleRepair,
} from './report-cases-trust';
import { industryCases } from './report-dataset-support';
import { test, expect } from '@playwright/test';

import './report-receipt';

test.use({ locale: 'zh-CN' });
test.setTimeout(150000);

test(
  'R06 three scoped named queries join at seller grain without fan-out',
  checkR06ThreeScopedNamedQueriesJoinAt,
);

test(
  'R06 physical model and governed semantic metric give the same total',
  checkR06PhysicalModelAndGovernedSemanticMetric,
);

test(
  'R06 a million input facts are grouped at source, incomplete group sets never yield totals',
  checkR06AMillionInputFactsAreGrouped,
);

// This opt-in exercise needs a dedicated disposable local DB. A table barrier makes the
// interleaving deterministic, without test hooks, sleeps or production changes.
if (process.env.REPORT_SNAPSHOT_TEST === '1') {
  test(
    'R06 concurrent payment commit cannot split a report snapshot',
    checkR06ConcurrentPaymentCommitCannotSplitA,
  );
}

test(
  'R06 denied semantic sources and incompatible snapshots do not fall back to detail',
  checkR06DeniedSemanticSourcesAndIncompatibleSnapshots,
);

test(
  'R06 reconciliation by seller is equivalent for model, named and semantic master reads',
  checkR06ReconciliationBySellerIsEquivalentFor,
);

test(
  'R06 manager reconciles authorized records and self scope excludes another owner',
  checkR06ManagerReconcilesAuthorizedRecordsAndSelf,
);

if (process.env.REPORT_MULTITENANT_TEST === '1')
  test(
    'R06 identical report codes in distinct tenants do not share definitions or data',
    checkR06IdenticalReportCodesInDistinctTenants,
  );

test(
  'R06 semantic totals recompute AVG, distinct and ratio across unequal groups',
  checkR06SemanticTotalsRecomputeAVGDistinctAnd,
);

// Only enable on the dedicated, serial report sandbox. No pre-existing rule is modified.
if (process.env.REPORT_SNAPSHOT_TEST === '1')
  test(
    'R06 a protected amount blocks source grouping and clears totals',
    checkR06AProtectedAmountBlocksSourceGrouping,
  );

test(
  'R07 budget matrix expands parent keys and recalculates ratios after aggregation',
  checkR07BudgetMatrixExpandsParentKeysAnd,
);

test(
  'R07 self scope cannot use another owner’s prior year even for matching seller keys',
  checkR07SelfScopeCannotUseAnotherOwner,
);

if (process.env.REPORT_EXPORT_TEST === '1') {
  test(
    'R06 streaming export checks all million rows, checkpoints and authorization before delivery',
    checkR06StreamingExportChecksAllMillionRows,
  );
  test(
    'R06 export source overflow never produces a downloadable prefix',
    checkR06ExportSourceOverflowNeverProducesA,
  );
}

// Handoff for an external process-restart drill on the dedicated sandbox.
if (process.env.REPORT_RESTART_DRILL === '1')
  test('R06 submit a durable export for the restart drill', checkR06SubmitADurableExportForThe);

if (process.env.REPORT_EXPORT_TEST === '1')
  test(
    'R06 designer export survives refresh and invalidates on source drift',
    checkR06DesignerExportSurvivesRefreshAndInvalidates,
  );

// The offline publisher runs only in an isolated integration deployment. The server
// has the test public key, never the signing key. Only synthetic records are signed.
if (process.env.REPORT_BATCH_SIGNER && process.env.REPORT_BATCH_DIRECTORY)
  test(
    'R06 signed staging batch must match all three source revisions, watermarks and authorized rows',
    checkR06SignedStagingBatchMustMatchAll,
  );

if (process.env.REPORT_VOLUME_TEST === '1')
  test(
    'R06 concurrent admissions keep million-row artifacts isolated',
    checkR06ConcurrentAdmissionsKeepMillionRowArtifacts,
  );

test(
  'C05 C06 R08 R16 authorized child and reconciliation paper layout',
  checkC05C06R08R16AuthorizedChildAnd,
);
test(
  'R15 grow the monthly seller matrix and compare every instance with a clean run',
  checkR15GrowTheMonthlySellerMatrixAnd,
);

if (process.env.REPORT_SNAPSHOT_TEST === '1')
  test(
    'RT01 RT02 RT03 RT04 sealed run, frozen async files and subscription inbox',
    checkRT01RT02RT03RT04SealedRunFrozen,
  );

if (process.env.REPORT_SNAPSHOT_TEST === '1') {
  test(
    'RT05 running cancellation, stale fences, retention and metadata invalidation',
    checkRT05RunningCancellationStaleFencesRetentionAnd,
  );
}

test(
  'RT06 independent subscription inboxes enforce row scope and replay once per recipient',
  checkRT06IndependentSubscriptionInboxesEnforceRowScope,
);

test(
  'R09 publish, run as reader, roll back and withdraw a sealed report',
  checkR09PublishRunAsReaderRollBack,
);
test(
  'B01 blank block model, drag, reorder, undo, compile, save and seal',
  checkB01BlankBlockModelDragReorderUndo,
);
test(
  'B02 publish nine blocks, read sealed chart and verify PDF and workbook',
  checkB02PublishNineBlocksReadSealedChart,
);
test(
  'R12 compare sealed donut, print copy, PDF and Excel with the web page',
  checkR12CompareSealedDonutPrintCopyPDF,
);
test(
  'DS01 independent designer joins customers to orders, rejects duplicates and pins both report modes',
  checkDS01IndependentDesignerJoinsCustomersToOrders,
);

for (const semantic of [false, true])
  test(
    'DS02 ' +
      (semantic ? 'semantic metric' : 'named query') +
      ' catalog projection and shared report',
    checkDS02SemanticSemanticMetricNamedQueryCatalog(semantic),
  );

test(
  'DS03 independent dataset revisions enforce author permissions, quality gate and concurrent writes',
  checkDS03IndependentDatasetRevisionsEnforceAuthorPermissions,
);

test(
  'DS04 drag models, connect two hops, inspect cardinality and recompute ratios in both report modes',
  checkDS04DragModelsConnectTwoHopsInspect,
);

test(
  'DP01 prepare two model projections, inspect fused steps and publish a pivot round trip to both modes',
  checkDP01PrepareTwoModelProjectionsInspectFused,
);

test(
  'DP02 million-row SQL partials spill and preserve the published result',
  checkDP02MillionRowSQLPartialsSpillAnd,
);

test(
  'DP03 partial aggregates match row execution, enforce grain and feed both sealed layouts',
  checkDP03PartialAggregatesMatchRowExecutionEnforce,
);

test(
  'DP04 materialized partitions refresh after an authorized insert and feed both layouts',
  checkDP04MaterializedPartitionsRefreshAfterAnAuthorized,
);

test(
  'DP05 join 960 orders to 1920 details before partition calculations and global pivot',
  checkDP05Join960OrdersTo1920Details,
);

test(
  'CGP01 processed shared data expands two levels on each axis and prints actual totals',
  checkCGP01ProcessedSharedDataExpandsTwoLevels,
);

test(
  'CGP02 ledger and budget templates preserve bindings, guard zero and repeat headers',
  checkCGP02LedgerAndBudgetTemplatesPreserveBindings,
);

test(
  'CX02 configure a versioned child in nested master groups and render correlated orders',
  checkCX02ConfigureAVersionedChildInNested,
);

for (const split of [false, true])
  test(
    (split ? 'PG09' : 'CP03') +
      ' nested CellGrid keeps correlated rows, typed amounts and formulas through PDF and Excel',
    checkSplitPG09CP03NestedCellGridKeepsCorrelated(split),
  );

test(
  'IA02 reader scope applies to choices, totals, detail, ownership and revoked runs',
  checkIA02ReaderScopeAppliesToChoicesTotals,
);

test(
  'UP02 bidirectional dashboard filters and chart and table picks use one published panel',
  checkUP02BidirectionalDashboardFiltersAndChartAnd,
);

test(
  'UP03 compose and reorder Block inputs, derive an amount and restore the published layout',
  checkUP03ComposeAndReorderBlockInputsDerive,
);

test(
  'UP04 one reader selection filters independent sheet datasets under owner scope',
  checkUP04OneReaderSelectionFiltersIndependentSheet,
);

test(
  'NC02 drag brush, drill down, refresh live values and keep the original sealed block',
  checkNC02DragBrushDrillDownRefreshLive,
);

test(
  'NC03 chart refresh rechecks reader scope, ownership, revocation and publication',
  checkNC03ChartRefreshRechecksReaderScopeOwnership,
);

test(
  'NC04 native brush and multi-select dashboard exchange regional filters in both directions',
  checkNC04NativeBrushAndMultiSelectDashboard,
);

test(
  'PP03 personal queries stay private and five lookup levels use reader scope on every page',
  checkPP03PersonalQueriesStayPrivateAndFive,
);

test(
  'DS05 align five business facts with unequal grains before computing cost share in both layouts',
  checkDS05AlignFiveBusinessFactsWithUnequal,
);

// Use the same isolated business database across a provider outage and recovery.
if (process.env.REPORT_RECOVERY_STEP) {
  test(
    'FE06 preserve a real workflow draft across provider downtime',
    checkFE06PreserveARealWorkflowDraftAcross,
  );
}

if (process.env.REPORT_CORE_ONLY_TEST === '1') {
  test(
    'FE01 Core posts a native budget without a workflow provider',
    checkFE01CorePostsANativeBudgetWithout,
  );

  test(
    'FE06 Core retains a missing workflow binding and blocks submission',
    checkFE06CoreRetainsAMissingWorkflowBinding,
  );
}

test(
  'FE01 submit approved model fields once, reject stale drafts and correct only owned records',
  checkFE01SubmitApprovedModelFieldsOnceReject,
);

test(
  'FE02 author an entry grid and paste, import, correct and post rows from the published reader',
  checkFE02AuthorAnEntryGridAndPaste,
);

test(
  'FE08 edit irregular merged entry slots and switch records without losing corrections',
  checkFE08EditIrregularMergedEntrySlotsAnd,
);

if (process.env.REPORT_SNAPSHOT_TEST === '1')
  test(
    'FE10 recheck field masks and row scope for drafts, decisions, posted entries and replays',
    checkFE10RecheckFieldMasksAndRowScope,
  );

test(
  'FE03 separate submitter and reviewer, reject self approval and preserve revision history',
  checkFE03SeparateSubmitterAndReviewerRejectSelf,
);
if (process.env.REPORT_SNAPSHOT_TEST === '1')
  test(
    'FE04 rollback earlier rows when a later business write fails and serialize concurrent drafts',
    checkFE04RollbackEarlierRowsWhenALater,
  );

test(
  'FE05 submit a customer and linked orders without trusting client links and reject changed source records',
  checkFE05SubmitACustomerAndLinkedOrders,
);
test(
  'PO01 move a report, favorite, share, open, revisit and navigate to its jobs',
  checkPO01MoveAReportFavoriteShareOpen,
);
test(
  'PO02 inherited audience and operation limits revoke old files and hide history across readers',
  checkPO02InheritedAudienceAndOperationLimitsRevoke,
);

test(
  'PO06 choose directory audiences, reload names and recheck favorites in a fresh session',
  checkPO06ChooseDirectoryAudiencesReloadNamesAnd,
);

test(
  'PO03 personal and department audiences follow concurrent assignments and team moves',
  checkPO03PersonalAndDepartmentAudiencesFollowConcurrent,
);

test(
  'RV01 request review in designer, require a separate authorized reviewer, stamp approved exports and review rollback',
  checkRV01RequestReviewInDesignerRequireA,
);

test(
  'RV02 transfer a release across environments, review it and enforce the target audience',
  checkRV02TransferAReleaseAcrossEnvironmentsReview,
);

test(
  'AC01 configure and reopen advanced charts, exercise linked marks, geographic drill and SVG export',
  checkAC01ConfigureAndReopenAdvancedChartsExercise,
);
test(
  'AC02 map routes and directed flows cross the dateline using a governed query',
  checkAC02MapRoutesAndDirectedFlowsCross,
);

test(
  'AC03 import coded administrative levels, publish, drill and reconcile unmapped rows',
  checkAC03ImportCodedAdministrativeLevelsPublishDrill,
);

test(
  'AC04 configure a sparse heatmap, brush exact pairs, drill and export the visible tile',
  checkAC04ConfigureASparseHeatmapBrushExact,
);

test(
  'SC01 arrange and group chart tiles, rotate, pause, refresh and reflow on a phone',
  checkSC01ArrangeAndGroupChartTilesRotate,
);
test(
  'PV01 drag measures and dimensions, pivot totals, drill, save and reopen a private view',
  checkPV01DragMeasuresAndDimensionsPivotTotals,
);

test(
  'PV02 compare reordered dimensions and recompute distinct counts, weighted means and ratios after reopening',
  checkPV02CompareReorderedDimensionsAndRecomputeDistinct,
);

test(
  'CL01 local work calendar, gated delivery and idempotent make-up leave the normal cursor intact',
  checkCL01LocalWorkCalendarGatedDeliveryAnd,
);

test(
  'PF01 reuse is opt-in, scoped, idempotent and invalidated on a directory change',
  checkPF01ReuseIsOptInScopedIdempotent,
);
test.describe('Mobile reader', () => {
  test.use({ hasTouch: true, isMobile: true, viewport: { width: 390, height: 844 } });
  test(
    'MB01 touch input, validation, landscape recovery and posting',
    checkMB01TouchInputValidationLandscapeRecoveryAnd,
  );
  test('MB02 tap marks, rotate and return to all levels', checkMB02TapMarksRotateAndReturnTo);
});

test(
  'EM01 embed via session, switch record, deny undeclared inputs and clear on logout',
  checkEM01EmbedViaSessionSwitchRecordDeny,
);
for (const [domain, a, b, x, y, total, op] of industryCases)
  test(
    'TM01 ' + domain + ' install, copy, compile, seal, compare outputs and uninstall',
    checkTM01DomainInstallCopyCompileSealCompare(domain, a, x, b, y, op, total),
  );

test(
  'AI01 match sheet headers, reject unknown fields, confirm a trial and trace an outlier',
  checkAI01MatchSheetHeadersRejectUnknownFields,
);

if (process.env.REPORT_BLUEPRINT_TEST === '1') {
  test(
    'FE09 annual budget requires department and finance approvals before posting and sealing',
    checkFE09AnnualBudgetRequiresDepartmentAndFinance,
  );
  test(
    'FE06 bind an assigned workflow, return, resubmit and post only after approval',
    checkFE06BindAnAssignedWorkflowReturnResubmit,
  );
  test(
    'AP01 model, process, approval and report draft lifecycle on a BPM-enabled host',
    checkAP01ModelProcessApprovalAndReportDraft,
  );
}

for (const [domain, , , , , , op] of industryCases) {
  test(
    'TM02 ' + domain + ' reconcile each printed page and worksheet with the published reader',
    checkTM02DomainReconcileEachPrintedPageAnd(op, domain),
  );
}

test(
  'PO05 resume the exact draft, submit and review through the portal and retire old links',
  checkPO05ResumeTheExactDraftSubmitAnd,
);

test(
  'PO04 task center limits history to authorized reports, owners and active subscriptions',
  checkPO04TaskCenterLimitsHistoryToAuthorized,
);

test(
  'PP04 PP10 pick organization, child department and tenant member from live directories',
  checkPP04PP10PickOrganizationChildDepartmentAnd,
);

test(
  'PP05 cascade group, company, department, employee and customer across distinct models',
  checkPP05CascadeGroupCompanyDepartmentEmployeeAnd,
);

test(
  'DS06 reconcile five physical models at unequal grains through Block and CellGrid',
  checkDS06ReconcileFivePhysicalModelsAtUnequal,
);

for (const annual of [true, false])
  test(
    annual
      ? 'FE07 dispatch an annual budget, remind, roll up departments and seal posted amounts'
      : 'D10 monthly organization dispatch through archive',
    checkAnnualFE07DispatchAnAnnualBudgetRemind(annual),
  );

test(
  'CL02 wait for both deliveries and compensate against today instead of the future cursor',
  checkCL02WaitForBothDeliveriesAndCompensate,
);

if (process.env.REPORT_SNAPSHOT_TEST === '1')
  test(
    'CL03 recover an overdue schedule with bounded catch-up, no duplicate deliveries and a live cursor',
    checkCL03RecoverAnOverdueScheduleWithBounded,
  );

for (const physical of [false, true])
  test(
    physical
      ? 'PP11 physical options enforce grants, masks and keyset paging'
      : 'PP09 page distinct named-query options within the reader scope above the storage budget',
    checkPhysicalPP11PhysicalOptionsEnforceGrantsMasks(physical),
  );

test(
  'DS07 allocate two payments by distinct bridge owners and reconcile both published layouts',
  checkDS07AllocateTwoPaymentsByDistinctBridge,
);
test(
  'EM02 bind a published report on order detail and edit pages',
  checkEM02BindAPublishedReportOnOrder,
);

test(
  'EM03 drag a related report onto the order form, save and run the mapped input',
  checkEM03DragARelatedReportOntoThe,
);

test(
  'EM04 map order keys and a date range in the unified designer and run both predicates',
  checkEM04MapOrderKeysAndADate,
);

test(
  'PO07 workbench opens published reports and tasks, syncs favorites and drops withdrawals',
  checkPO07WorkbenchOpensPublishedReportsAndTasks,
);

if (process.env.REPORT_SNAPSHOT_TEST === '1')
  test(
    'PO08 manage a live export queue with partial cancellation, retry, audit and permission checks',
    checkPO08ManageALiveExportQueueWith,
  );

test('PV03 three facts on one authenticated board', checkPV03ThreeFactsOnOneAuthenticatedBoard);

test(
  'PV04 self scope excludes a peer receipt on an otherwise visible key',
  checkPV04SelfScopeExcludesAPeerReceipt,
);

test(
  'PG06 oversized receipt group keeps nested child totals across nine pages',
  checkPG06OversizedReceiptGroupKeepsNestedChild,
);

test(
  'AI03 map a merged header and compare real budgets in both editors',
  checkAI03MapAMergedHeaderAndCompare,
);

test(
  'R4 analysis center opens resources, favorites, operations and jobs from home',
  checkR4AnalysisCenterOpensResourcesFavoritesOperations,
);
test(
  'R4 analysis center isolates readers and drops a revoked favorite and direct link',
  checkR4AnalysisCenterIsolatesReadersAndDrops,
);
test(
  'R5 model pivot reconciles D04 ranked tuples, drill, formulas, private plans, live dashboard and both report layouts',
  checkR5ModelPivotReconcilesD04RankedTuples,
);
test(
  'R5 shared dataset pins the revision and refuses a reader deep link, D03 private exploration and withdrawal',
  checkR5SharedDatasetPinsTheRevisionAnd,
);
test(
  'R8 compose a live exploration, reuse, present, rotate, refresh, reflow and run a published report',
  checkR8ComposeALiveExplorationReusePresent,
);

test(
  'R8 plus shared versions, rules, mobile, concurrent merge and live model push',
  checkR8PlusSharedVersionsRulesMobileConcurrent,
);

test(
  'R8 editors resolve conflicting titles and serialize simultaneous updates from two accounts',
  checkR8EditorsResolveConflictingTitlesAndSerialize,
);

for (const block of [true, false])
  test(
    'R10 ' +
      (block ? 'Block' : 'CellGrid') +
      ' designs linked entry, checks a workbook, locates issues and posts both areas',
    checkR10BlockBlockCellGridDesignsLinkedEntry(block),
  );

if (process.env.REPORT_SNAPSHOT_TEST === '1')
  test(
    'R10 rollback a customer and its first order on failure of the last detail',
    checkR10RollbackACustomerAndItsFirst,
  );
for (const kind of ['block', 'cellgrid'])
  test(
    'R11 ' + kind + ' drills Census boundaries, identifies a wrong parent and reconciles values',
    checkR11KindDrillsCensusBoundariesIdentifiesA(kind),
  );

test(
  'R11 reconciles distinct directed endpoints in one category and excludes out-of-range values',
  checkR11ReconcilesDistinctDirectedEndpointsInOne,
);

test(
  'A04 two self-scoped readers consume one published pivot without its private source',
  checkA04TwoSelfScopedReadersConsumeOne,
);

test(
  'A05 open CellGrid snapshot and dashboard lose access within ten seconds and stay closed on reconnect',
  checkA05OpenCellGridSnapshotAndDashboardLose,
);

test(
  'F05 replays joined, cleaned and grouped orders in the selected month and region',
  checkF05ReplaysJoinedCleanedAndGroupedOrders,
);

if (process.env.REPORT_SHARED_LIVE === '1')
  test(
    'P1 B01 shared recipe through Agent D04 ranked review, pivot, two layouts, two restricted readers and withdrawal',
    checkP1B01SharedRecipeThroughAgentD04,
  );

test(
  'P1 B02 sealed branch reads, scoped cross-sheet coordinates and shared chart provenance',
  checkP1B02SealedBranchReadsScopedCross,
);

test(
  'P1 B02 truncates only the provenance of a 130-row reduction',
  checkP1B02TruncatesOnlyTheProvenanceOf,
);
for (const mode of ['block', 'cellGrid']) {
  test(
    'P1 B03 ' + mode + ' compare, recheck and undo measure repairs',
    checkP1B03ModeCompareRecheckAndUndo(mode),
  );
}

test(
  'P1 B03 only repairs the zero instance in an expanded formula',
  checkP1B03OnlyRepairsTheZeroInstance,
);

if (process.env.REPORT_SNAPSHOT_TEST === '1') {
  for (const mode of ['broadcast', 'row', 'sum', 'count']) {
    test(
      'P1 B04 ' + mode + ' workbook, nulls, keys, reorder, writeback and replay',
      checkP1B04ModeWorkbookNullsKeysReorder(mode),
    );
  }
}

if (process.env.REPORT_SNAPSHOT_TEST === '1') {
  test(
    'P1 B04 concurrent requests replay a committed result and reject a competing version',
    checkP1B04ConcurrentRequestsReplayACommitted,
  );
  test(
    'P1 B04 failed last row during revision preserves posted rows, version and history',
    checkP1B04FailedLastRowDuringRevision,
  );
}
test(
  'B05 collaborators merge additions, removal and movement, then independently resolve two edits',
  checkB05CollaboratorsMergeAdditionsRemovalAndMovement,
);

test.describe('B05 mobile playback', () => {
  test.use({ hasTouch: true });
  for (const live of [false, true])
    test(
      'reconnects after 60 seconds offline, retaining filters, bound widget and paused slide ' +
        (live ? 'with SSE' : 'without SSE'),
      checkReconnectsAfter60SecondsOfflineRetainingFilters(live),
    );
});

// Run on isolated report tenants. Each iteration revokes a real published report
// while an independent reader keeps an unrelated publication open as a control.
if (process.env.REPORT_ACCESS_GATE === '1') {
  for (const cause of ['withdraw', 'folder', 'model'] as const)
    test('C03 three reader surfaces ' + cause, checkC03ThreeReaderSurfacesCause(cause));
}
if (process.env.REPORT_SHARED_LIVE === '1')
  test(
    'I03 real Agent projection, term and calendar benchmark',
    checkI03RealAgentProjectionTermAndCalendar,
  );
if (process.env.REPORT_SHARED_LIVE === '1')
  test(
    'C02 cross-year review distinguishes original orders from processed rows',
    checkC02CrossYearReviewDistinguishesOriginalOrders,
  );

test('C04 repeatable query cost replay', checkC04RepeatableQueryCostReplay);

if (process.env.REPORT_C05 === '1' && process.env.REPORT_SNAPSHOT_TEST === '1') {
  test(
    'P1 C05 generated chart capacities and published detail fallbacks',
    checkP1C05GeneratedChartCapacitiesAndPublished,
  );

  test(
    'P1 C05 cross expansion, nested orders, consecutive releases and historical print',
    checkP1C05CrossExpansionNestedOrdersConsecutive,
  );

  test(
    'P1 C05 natural inbox delivery and retry from the same sealed snapshot',
    checkP1C05NaturalInboxDeliveryAndRetry,
  );
}

if (process.env.REPORT_SNAPSHOT_TEST === '1') {
  test(
    'P1 C06 group membership follows the printed row even for identical totals',
    checkP1C06GroupMembershipFollowsThePrinted,
  );

  test(
    'P1 C06 matrix hit is positional and unsupported independent review cannot apply',
    checkP1C06MatrixHitIsPositionalAnd,
  );

  test(
    'P1 C06 window scopes distinguish calendar history and missing months',
    checkP1C06WindowScopesDistinguishCalendarHistory,
  );
}

if (process.env.REPORT_SNAPSHOT_TEST === '1')
  for (const mode of ['cellGrid', 'block'])
    for (const english of [false, true])
      test(
        'P1 C08 ' +
          mode +
          (english ? ' English' : ' Chinese') +
          ' dictionary import, correct, post and reload',
        checkP1C08ModeEnglishEnglishChineseDictionary(mode, english),
      );
test(
  'G02 bounded reader search rechecks live publication and favorite visibility',
  checkG02BoundedReaderSearchRechecksLivePublication,
);

for (const mode of ['block', 'cellGrid'])
  test(
    'D01 D02 ' + mode + ' from catalog to results, export and return',
    checkD01D02ModeFromCatalogToResults(mode),
  );
for (const mode of ['block', 'grid'] as const) {
  test(
    'D05 D06 quick ' +
      mode +
      ' from orders to scoped publication, simulation, export and withdrawal',
    checkD05D06QuickModeFromOrdersTo(mode),
  );
}

test(
  'D07 D08 certified business data, follow-ups and outlier evidence stay scoped to the live release',
  checkD07D08CertifiedBusinessDataFollowUps,
);
test(
  'D09 drill, confirm once, replay and resolve a personal task',
  checkD09DrillConfirmOnceReplayAndResolve,
);
test(
  'F03 concurrent export replay returns one job and one verified file',
  checkF03ConcurrentExportReplayReturnsOneJob,
);

test(
  'D12 transfer without grants and reject a stale decision',
  checkD12TransferWithoutGrantsAndRejectA,
);

test(
  'D14 D11 reconcile six templates after switching releases and undo a trial',
  checkD14D11ReconcileSixTemplatesAfterSwitching,
);

if (process.env.REPORT_COST_GATE === '1')
  test(
    'D13 compare serial and concurrent model preview under current grants',
    checkD13CompareSerialAndConcurrentModelPreview,
  );

test(
  'D11 batch field and expanded formula edits share one reversible history entry',
  checkD11BatchFieldAndExpandedFormulaEdits,
);

test(
  'D12 detect idle reports and shared version drift without rebinding',
  checkD12DetectIdleReportsAndSharedVersion,
);

for (const mode of ['grid', 'block'] as const)
  test(
    mode === 'block'
      ? 'F02 Block private draft return resubmit and publish'
      : 'E02 scoped private report draft, review, return and release',
    checkModeBlockF02BlockPrivateDraftReturn(mode),
  );

test(
  'E03 conversion snapshot recheck, refusal and cancellation',
  checkE03ConversionSnapshotRecheckRefusalAndCancellation,
);

test(
  'E05 calendar lookup, mobile amounts and scoped file',
  checkE05CalendarLookupMobileAmountsAndScoped,
);

test(
  'F05 processed anomaly, personal follow-up and withdrawal',
  checkF05ProcessedAnomalyPersonalFollowUpAnd,
);

for (const layout of ['block', 'cellGrid']) {
  test(
    'F04 fiscal period and mobile amount ' + layout,
    checkF04FiscalPeriodAndMobileAmountLayout(layout),
  );
}

test(
  'F04 choose the date field before starting a multi-period report',
  checkF04ChooseTheDateFieldBeforeStarting,
);

test(
  'F06 representative cases invalidate on result, revision or publication changes',
  checkF06RepresentativeCasesInvalidateOnResultRevision,
);

if (process.env.REPORT_RECEIVER_PORT)
  test(
    'F06 external timeout, duplicate acknowledgment, refusal, throttling and manual redelivery',
    checkF06ExternalTimeoutDuplicateAcknowledgmentRefusalThrottling,
  );

test(
  'F07 full controls for weighted and closing balances and workbook migration',
  checkF07FullControlsForWeightedAndClosing,
);

test(
  'G06 trace limit is explicit and source-safe filtering restores evidence',
  checkG06TraceLimitIsExplicitAndSource,
);
if (process.env.REPORT_G05_PAIR === '1')
  test(
    'G05 tenant subscription delivers while another tenant exports',
    checkG05TenantSubscriptionDeliversWhileAnotherTenant,
  );

if (process.env.REPORT_G08 === '1')
  test(
    'G08 seven business days, historical replay, receipt retention and fenced cleanup',
    checkG08SevenBusinessDaysHistoricalReplayReceipt,
  );

test(
  'G07 imported two-sheet workbook maps business measures, upgrades and reprints one seal',
  checkG07ImportedTwoSheetWorkbookMapsBusiness,
);

test(
  'H01 business and exploration pages reauthorize tied titles, filters and stale cursors',
  checkH01BusinessAndExplorationPagesReauthorizeTied,
);

test(
  'H02 owner handover changes a bounded responsibility window and invalidates the old cursor',
  checkH02OwnerHandoverChangesABoundedResponsibility,
);

if (process.env.REPORT_H02 === '1')
  test(
    'H02 deep catalog returns to page twenty without replaying previous pages',
    checkH02DeepCatalogReturnsToPageTwenty,
  );

for (const mode of ['block', 'cellGrid'])
  for (const lang of ['zh-CN', 'en-US']) {
    test(
      'H00 deadline matches the sealed result in designer and reader ' + mode + ' ' + lang,
      checkH00DeadlineMatchesTheSealedResultIn(lang, mode),
    );
  }

test(
  'H02 dynamic library rejects a shifted favorite, title or publication boundary',
  checkH02DynamicLibraryRejectsAShiftedFavorite,
);

for (const sheet of ['Budget', 'GroupedOrders']) {
  test(
    'H07 verify imported ' + sheet + ' against live totals before release',
    checkH07VerifyImportedSheetAgainstLiveTotals(sheet),
  );
}
test(
  'H07x I07 group mapping across reports, locked period and immutable layout reference',
  checkH07xI07GroupMappingAcrossReportsLocked,
);

for (const kind of ['block', 'cellGrid'] as const) {
  test(
    'I05 sealed ' + kind + ' contribution, source correction and inbox verification',
    checkI05SealedKindContributionSourceCorrectionAnd(kind),
  );
  test(
    'I15 inventory ' + kind + ' joined contribution, count sheet correction and reconciliation',
    checkI05SealedKindContributionSourceCorrectionAnd(kind, true),
  );
}

test(
  'I06 review missing references, reject stale repair and reconcile a rebind and rollback',
  checkI06ReviewMissingReferencesRejectStaleRepair,
);

test('I09 merge sets and reconcile Other in both layouts', checkI09Partitions);

test('I10 I12 I13 I14 formula trial, conditional receipts and version notes', async ({
  page,
  request,
}) => {
  test.setTimeout(150000);
  const { seed, save, id, post, adminApi } = await import('./report-dataset-support');
  const { doc } = await seed(request, request, true);
  const title = doc.layout.cells.find((c: { id: string }) => c.id === 'title');
  title.content = { kind: 'formula', expr: { kind: 'number', value: '725' } };
  const { pid } = await save(request, id(), doc);
  await page.goto('/report-designer/' + pid);
  const panel = page.getByTestId('batch-bindings');
  await panel.locator('summary').click({ timeout: 30000 });
  const replace = panel.getByTestId('formula-replace');
  await replace.getByLabel(/查找公式文本|Find formula text/).fill('725');
  await replace.getByLabel(/替换为|Replace with/).fill('726');
  await expect(replace).toContainText('726');
  await replace.getByRole('button', { name: /填入试算草稿|Stage for trial/ }).click();
  await expect(panel.locator('[name=celltitle]')).toHaveValue('=726');
  await post(request, '/api/report-publications/' + pid, {
    action: 'PUBLISH',
    revision: 1,
    expected: 0,
    role: '*',
  });
  const input = {
    pid,
    revision: 1,
    publication: 1,
    parameters: {},
    options: { version: 1, repeatColumns: 0, sliceMm: 0, contribution: 'balance' },
  };
  const create = async (url: string, data: unknown) => {
    const res = await request.post(url, { data, headers: { 'Idempotency-Key': id() } });
    expect(res.status(), await res.text()).toBe(200);
    return (await res.json()).data;
  };
  const run = await create('/api/report-runs', input);
  const thread = '/api/report-jobs/' + run.jobId + '/discussion';
  const note = { kind: 'CONCLUSION', text: 'Confirm gross amount', page: 1 };
  expect(await post(request, thread, note)).toMatchObject([{ ...note, mine: true }]);
  expect((await request.post(thread, { data: { ...note, page: 100000 } })).status()).toBe(422);
  const schedules = '/api/report-schedules/runtime';
  const send = async (limit: string) =>
    create(schedules, {
      input,
      format: 'pdf',
      zone: 'UTC',
      firstAt: new Date().toISOString(),
      policy: { keep: 1, cell: 'title', rule: 'GT', limit },
    });
  for (const limit of ['700', '800']) {
    const sub = await send(limit);
    const lookup = async () =>
      (
        (await (await request.get('/api/report-runs?pid=' + pid)).json()).data as {
          jobId: string;
          subscriptionId: string;
          state: string;
        }[]
      ).find((j) => j.subscriptionId === sub);
    const hit = limit === '700';
    await expect
      .poll(async () => (await lookup())?.state, { timeout: 40000 })
      .toBe(hit ? 'SUCCEEDED' : 'CANCELLED');
    const job = (await lookup())!;
    expect(
      (await (await request.get('/api/report-jobs/' + job.jobId + '/observation')).json()).data,
    ).toMatchObject({ cell: 'title', current: '725', triggered: hit });
    const receipt = async () => {
      const res = await request.get('/api/report-portal/tasks?kind=deliveries&offset=0&query=');
      expect(res.status()).toBe(200);
      return (await res.json()).data.items.find(
        (i: { delivery: { job: string } }) => i.delivery.job === job.jobId,
      ).delivery;
    };
    if (hit) {
      const item = await receipt();
      expect(item.receipt).toBeTruthy();
      expect(item.opened).toBeFalsy();
      const follow = '/api/report-jobs/' + job.jobId + '/follow';
      expect((await post(request, follow, { phase: 'OPEN' })).phase).toBe('TRACKING');
      expect((await request.post(follow, { data: { phase: 'OPEN' } })).status()).toBe(409);
      expect(
        (await post(request, follow, { phase: 'TRACKING', resolution: 'Checked the source' }))
          .phase,
      ).toBe('REVIEW');
      expect(await post(request, follow, { phase: 'REVIEW' })).toMatchObject({
        phase: 'CLOSED',
        resolution: 'Checked the source',
      });
    }
    expect((await request.get('/api/report-artifacts/' + job.jobId + '/content')).ok()).toBe(hit);
    if (hit) expect((await receipt()).opened).toBeTruthy();
  }
  await page.goto('/reports/view/' + pid);
  const reader = page.getByTestId('reader-query');
  await reader.getByRole('button', { name: /^查询$|^Run query$/ }).click({ timeout: 30000 });
  const discussion = page.getByTestId('report-discussion');
  await page.getByRole('button', { name: /更多工具|More tools/ }).click({ timeout: 20000 });
  await reader
    .getByRole('button', { name: /查看与添加批注|Review or add notes/ })
    .click({ timeout: 20000 });
  await expect(discussion).toContainText('Confirm gross amount');
  await discussion.getByLabel(/批注内容|Note text/).fill('Reviewed');
  await discussion.getByRole('button', { name: /发布到本版|Post to version/ }).click();
  await expect(discussion.locator('li')).toHaveCount(2);
  await page.getByRole('button', { name: /收藏报表|Favorite report/ }).click();
  await page.getByRole('button', { name: /取消收藏|Unfavorite/ }).click();
  await reader.getByRole('button', { name: /异常提醒|Metric alert/ }).click();
  const policy = page.getByTestId('subscription-policy');
  await expect(policy.getByLabel(/投递条件|Deliver when/)).toBeFocused();
  await policy.getByLabel(/投递条件|Deliver when/).selectOption('GT');
  await policy.getByLabel(/从当前页选择指标|Choose a metric/).selectOption('title');
  await expect(policy.getByLabel(/唯一数值格 ID|Unique numeric cell ID/)).toHaveValue('title');
  const summary = page.getByTestId('schedule-summary');
  await expect(summary).toContainText(/08:00.*PDF/);
  await page
    .locator('[data-subscribe]')
    .getByLabel(/订阅时间|Schedule time/)
    .fill('09:15');
  await expect(summary).toContainText('09:15');
  await page
    .locator('[data-subscribe]')
    .screenshot({ path: test.info().outputPath('subscription.png') });
  const subscribe = page
    .locator('[data-subscribe]')
    .getByRole('button', { name: /创建订阅|^Subscribe$/ });
  await policy.getByLabel(/阈值|Threshold/).fill('1,000');
  await expect(subscribe).toBeDisabled();
  await policy.getByLabel(/阈值|Threshold/).fill('700');
  await expect(policy.getByTestId('watch-preview')).toContainText(/725.*(满足条件|Matches)/);
  await expect(subscribe).toBeEnabled();
  const recurring = await create(schedules, {
    input,
    format: 'pdf',
    zone: 'UTC',
    cron: '0 0 0 * * *',
    policy: { rule: 'LT', cell: 'title', limit: '100', keep: 3 },
  });
  try {
    const compensate = schedules + '/' + recurring + '/compensate';
    const key = id();
    const replay = () => request.post(compensate, { headers: { 'Idempotency-Key': key } });
    const job = await replay();
    expect(job.status(), await job.text()).toBe(200);
    const jobId = (await job.json()).data;
    await expect
      .poll(
        async () => (await (await request.get('/api/report-jobs/' + jobId)).json()).data?.stage,
        { timeout: 30000 },
      )
      .toBe('CONDITION_SKIPPED');
    expect((await (await replay()).json()).data).toBe(jobId);
  } finally {
    await request.delete(schedules + '/' + recurring);
  }
  const manifest = '/api/report-portal/retention';
  expect((await post(request, manifest, {})).applied).toBe(false);
  expect((await request.post(manifest, { data: { token: 'outdated' } })).status()).toBe(409);
  await post(request, adminApi, { action: 'MOVE', pid, folder: id(), revision: 0 });
  expect((await request.post(thread)).status()).toBe(403);
});
