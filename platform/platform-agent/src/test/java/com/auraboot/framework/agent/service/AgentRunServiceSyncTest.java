package com.auraboot.framework.agent.service;

import com.auraboot.framework.agent.config.AgentProperties;
import com.auraboot.framework.agent.identity.ExecutionPrincipalResolver;
import com.auraboot.framework.agent.identity.DelegationGrant;
import com.auraboot.framework.agent.identity.ExecutionPrincipal;
import com.auraboot.framework.agent.identity.ExecutionPrincipalContext;
import com.auraboot.framework.agent.identity.Initiator;
import com.auraboot.framework.agent.dto.AgentPlanStep;
import com.auraboot.framework.agent.dto.AgentToolDefinition;
import com.auraboot.framework.agent.dto.BusinessIntentFrame;
import com.auraboot.framework.agent.provider.LlmProvider;
import com.auraboot.framework.agent.provider.LlmProviderFactory;
import com.auraboot.framework.agent.runtime.AgentRuntimeStateFactory;
import com.auraboot.framework.agent.runtime.context.ContextEnvelope;
import com.auraboot.framework.agent.runtime.context.ContextEnvelopeFactory;
import com.auraboot.framework.agent.trace.AiTraceService;
import com.auraboot.framework.agent.trace.TraceContext;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import com.auraboot.framework.meta.service.CommandExecutor;
import com.auraboot.framework.meta.service.NamedQueryService;
import com.auraboot.framework.agent.provider.ToolProviderRegistry;
import com.auraboot.framework.agent.provider.ToolDefinition;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;
import org.springframework.context.ApplicationEventPublisher;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/**
 * Phase C.3a unit tests for {@link AgentRunService#executeTaskSync}. Asserts
 * the {@link RunOutcome} contract — every terminal path of the ACP run loop
 * must surface a typed outcome so {@code ConversationTurnService.runTurn} can
 * map it to {@link com.auraboot.framework.conversation.TurnOutcome} without
 * polling {@code ab_agent_run.status} (Q-C3.2=β "sync core + async at
 * adapter").
 *
 * <p>Deep-path success / failure scenarios that traverse the full plan loop
 * are covered by {@code CustomerServiceAgentIntegrationTest} (real DB +
 * mocked LLM) — this class focuses on the outcome wiring at the
 * {@code AgentRunService} boundary, mocking every collaborator so each
 * outcome variant is verified deterministically.
 */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
@DisplayName("AgentRunService.executeTaskSync — RunOutcome contract")
class AgentRunServiceSyncTest {

    @Mock private AgentProperties agentProperties;
    @Mock private ToolProviderRegistry toolProviderRegistry;
    @Mock private AgentObservationService observationService;
    @Mock private AgentApprovalGateService approvalGate;
    @Mock private AiTraceService aiTraceService;
    @Mock private ToolLoopService toolLoopService;
    @Mock private DynamicDataMapper dynamicDataMapper;
    @Mock private DeclaredAgentToolResolver declaredAgentToolResolver;
    @Mock private CommandExecutor commandExecutor;
    @Mock private NamedQueryService namedQueryService;
    @Mock private LlmProviderFactory providerFactory;
    @Mock private AgentMemoryService memoryService;
    @Mock private PlanService planService;
    @Mock private StepLoopService stepLoopService;
    @Mock private RunLifecycleService runLifecycleService;
    @Mock private GroundingService groundingService;
    @Mock private AgentSkillService skillService;
    @Mock private ApplicationEventPublisher eventPublisher;
    @Mock private LlmProvider provider;
    @Mock private ExecutionPrincipalResolver executionPrincipalResolver;

    private AgentRunService service;
    private ObjectMapper objectMapper;

    private static final Long TENANT_ID = 7L;
    private static final String TASK_PID = "task-001";
    private static final String AGENT_CODE = "test-agent";

    @BeforeEach
    void setUp() {
        objectMapper = new ObjectMapper().findAndRegisterModules();
        service = new AgentRunService(
                agentProperties,
                toolProviderRegistry,
                observationService,
                approvalGate,
                aiTraceService,
                toolLoopService,
                dynamicDataMapper,
                declaredAgentToolResolver,
                new com.auraboot.framework.agent.runtime.policy.AgentToolScopePolicy(objectMapper),
                commandExecutor,
                namedQueryService,
                objectMapper,
                providerFactory,
                memoryService,
                planService,
                stepLoopService,
                runLifecycleService,
                groundingService,
                skillService,
                eventPublisher,
                new AgentRuntimeStateFactory(),
                executionPrincipalResolver,
                new ContextEnvelopeFactory()
        );
        // executeTaskSync explicitly does NOT manage MetaContext — caller's
        // job. Bind a system tenant for tests so the deeper code paths that
        // read MetaContext.getCurrentUserId() / .exists() do not throw.
        MetaContext.setSystemTenantContext(TENANT_ID);
        org.mockito.Mockito.doAnswer(inv -> {
            String runPid = inv.getArgument(1);
            when(runLifecycleService.readTerminalOutcome(TENANT_ID, runPid, TASK_PID))
                    .thenReturn(new RunOutcome.Failed(runPid, inv.getArgument(4)));
            return null;
        }).when(runLifecycleService).failRun(any(), anyString(), anyString(), any(), any());
    }

    private boolean persistLoopResult(org.mockito.invocation.InvocationOnMock inv) {
        String runPid = inv.getArgument(1);
        AgentRunService.AgentLoopResult result = inv.getArgument(4);
        RunOutcome outcome = result.success
                ? new RunOutcome.Success(runPid, result.lastResponse, result.totalInputTokens,
                        result.totalOutputTokens, result.totalCost)
                : new RunOutcome.Failed(runPid, "Plan execution did not reach success terminal state");
        when(runLifecycleService.readTerminalOutcome(TENANT_ID, runPid, TASK_PID)).thenReturn(outcome);
        return result.success;
    }

    @Test
    void cancelledRunDoesNotReturnLateLoopSuccess() throws Exception {
        primeHappyPath();
        AgentRunService.AgentLoopResult ok = new AgentRunService.AgentLoopResult();
        ok.success = true;
        ok.lastResponse = "Late success must not escape";
        when(stepLoopService.executePlanSteps(any(), anyInt(), any(), anyString(), anyString(), anyString(),
                anyString(), anyString(), any(), any(), any(), any(), any(), any(), anyBoolean(), any())).thenReturn(ok);
        when(runLifecycleService.readTerminalOutcome(eq(TENANT_ID), anyString(), eq(TASK_PID)))
                .thenAnswer(inv -> new RunOutcome.Cancelled(inv.getArgument(1), "cancelled by user interrupt"));
        assertThat(service.executeTaskSync(TENANT_ID, TASK_PID, AGENT_CODE, null))
                .isInstanceOf(RunOutcome.Cancelled.class);
        verify(observationService, never()).publish(any(), eq("agent_run.outcome"), any(), any(), any(), any());
        verify(observationService).publish(eq(TENANT_ID), eq("run_completed"), eq(AGENT_CODE),
                eq("agent_run"), anyString(), argThat(detail -> "cancelled".equals(detail.get("status"))));
    }

    @Test
    void cancelledRunDoesNotReturnLateExceptionAsFailure() throws Exception {
        primeHappyPath();
        when(stepLoopService.executePlanSteps(any(), anyInt(), any(), anyString(), anyString(), anyString(),
                anyString(), anyString(), any(), any(), any(), any(), any(), any(), anyBoolean(), any()))
                .thenThrow(new IllegalStateException("teardown after cancellation"));
        org.mockito.Mockito.doNothing().when(runLifecycleService).failRun(any(), anyString(), anyString(), any(), any());
        when(runLifecycleService.readTerminalOutcome(eq(TENANT_ID), anyString(), eq(TASK_PID)))
                .thenAnswer(inv -> new RunOutcome.Cancelled(inv.getArgument(1), "cancelled"));
        assertThat(service.executeTaskSync(TENANT_ID, TASK_PID, AGENT_CODE, null))
                .isInstanceOf(RunOutcome.Cancelled.class);
        verify(observationService, never()).publish(any(), eq("run_failed"), any(), any(), any(), any());
        verify(runLifecycleService, never()).markSessionEndedPublished(anyString());
    }

    @AfterEach
    void tearDown() {
        ExecutionPrincipalContext.clear();
        MetaContext.clear();
    }

    // =========================================================================
    // Tests
    // =========================================================================

    @Test
    @DisplayName("scheduled async entry resolves an employee principal instead of user 0")
    void scheduledEntryResolvesEmployeePrincipal() {
        ExecutionPrincipal principal = new ExecutionPrincipal(
                TENANT_ID,
                301L,
                401L,
                "USR_AGENT",
                "agent-scheduled",
                501L,
                "EMP_SCHEDULED",
                new Initiator(
                        Initiator.Type.SCHEDULE,
                        null,
                        null,
                        "schedule:SCH_1"),
                DelegationGrant.employeeAutonomous(),
                AGENT_CODE,
                "AGENT_RELEASE_1",
                "DEPLOYMENT_1",
                "release-hash-1",
                "schedule:SCH_1",
                ExecutionPrincipal.Type.DIGITAL_EMPLOYEE,
                Set.of(11L));
        when(executionPrincipalResolver.resolve(any())).thenReturn(principal);
        when(agentProperties.isEnabled()).thenReturn(false);

        service.executeScheduledTask(
                TENANT_ID, TASK_PID, AGENT_CODE, "SCH_1");

        ArgumentCaptor<ExecutionPrincipalResolver.ResolveRequest> request =
                ArgumentCaptor.forClass(ExecutionPrincipalResolver.ResolveRequest.class);
        verify(executionPrincipalResolver).resolve(request.capture());
        assertThat(request.getValue().initiatorOverride().type())
                .isEqualTo(Initiator.Type.SCHEDULE);
        assertThat(request.getValue().initiatorUserId()).isNull();
        assertThat(ExecutionPrincipalContext.current()).isEmpty();
    }

    @Test
    @DisplayName("approval resume restores the exact persisted principal and envelope")
    void resumeRestoresPersistedExecutionContext() throws Exception {
        ExecutionPrincipal principal = new ExecutionPrincipal(
                TENANT_ID,
                301L,
                401L,
                "USR_AGENT",
                "agent-resume",
                501L,
                "EMP_RESUME",
                Initiator.human(101L, 201L, "approval"),
                DelegationGrant.employeeAutonomous(),
                AGENT_CODE,
                "AGENT_RELEASE_V1",
                "DEPLOYMENT_1",
                "release-hash-v1",
                "approval",
                ExecutionPrincipal.Type.DIGITAL_EMPLOYEE,
                Set.of(11L));
        ContextEnvelope envelope = new ContextEnvelopeFactory().compile(
                new ContextEnvelopeFactory.CompileRequest(
                        "RUN_V1",
                        principal,
                        "approval",
                        null,
                        null,
                        null,
                        "ACP_RUN",
                        Set.of(),
                        List.of("KB_1"),
                        Map.of("durable", true),
                        "zh-CN",
                        "Asia/Shanghai",
                        Instant.parse("2026-07-29T10:00:00Z")));
        when(dynamicDataMapper.selectByQuery(
                argThat(sql -> sql != null && sql.contains("context_envelope")),
                anyMap()))
                .thenReturn(List.of(Map.of(
                        "context_envelope", objectMapper.writeValueAsString(envelope),
                        "context_envelope_hash", envelope.envelopeHash())));
        when(agentProperties.isEnabled()).thenReturn(false);

        service.executeTaskWithResume(
                TENANT_ID,
                TASK_PID,
                AGENT_CODE,
                "RUN_V1");

        verifyNoInteractions(executionPrincipalResolver);
        assertThat(ExecutionPrincipalContext.current()).isEmpty();
    }

    @Test
    void rejectedClaimReleasesOnlyItsOwnDispatchAndNeverBlocksANewerAttempt() {
        MetaContext.clear();
        when(dynamicDataMapper.selectByQuery(argThat(sql -> sql != null && sql.contains("context_envelope")),
                anyMap())).thenReturn(List.of());
        org.assertj.core.api.Assertions.assertThatThrownBy(() ->
                service.executeClaimedResume(TENANT_ID, TASK_PID, AGENT_CODE, "paused", "first"))
                .isInstanceOf(IllegalStateException.class).hasMessageContaining("source run not found");
        verify(dynamicDataMapper).updateByQuery(argThat(sql -> sql.contains("resumeClaim") && sql.contains("RESUME_DISPATCHED")),
                eq(Map.of("tenant", TENANT_ID, "task", TASK_PID, "source", "paused", "agent", AGENT_CODE, "claim", "first")));
        verifyNoInteractions(runLifecycleService);
        assertThat(MetaContext.exists()).isFalse();
        assertThat(ExecutionPrincipalContext.current()).isEmpty();
    }

    @Test
    @DisplayName("synchronous approval resume binds and clears the original immutable identity")
    void syncResumeRestoresPersistedExecutionContext() throws Exception {
        ExecutionPrincipal principal = new ExecutionPrincipal(
                TENANT_ID,
                301L,
                401L,
                "USR_AGENT",
                "agent-resume",
                501L,
                "EMP_RESUME",
                Initiator.human(101L, 201L, "approval"),
                DelegationGrant.employeeAutonomous(),
                AGENT_CODE,
                "AGENT_RELEASE_V1",
                "DEPLOYMENT_1",
                "release-hash-v1",
                "approval",
                ExecutionPrincipal.Type.DIGITAL_EMPLOYEE,
                Set.of(11L));
        ContextEnvelope envelope = new ContextEnvelopeFactory().compile(
                new ContextEnvelopeFactory.CompileRequest(
                        "RUN_V1",
                        principal,
                        "approval",
                        null,
                        null,
                        null,
                        "ACP_RUN",
                        Set.of(),
                        List.of("KB_1"),
                        Map.of("durable", true),
                        "zh-CN",
                        "Asia/Shanghai",
                        Instant.parse("2026-07-29T10:00:00Z")));
        when(dynamicDataMapper.selectByQuery(
                argThat(sql -> sql != null && sql.contains("context_envelope")),
                anyMap()))
                .thenReturn(List.of(Map.of(
                        "context_envelope", objectMapper.writeValueAsString(envelope),
                        "context_envelope_hash", envelope.envelopeHash())));
        when(agentProperties.isEnabled()).thenAnswer(invocation -> {
            assertThat(ExecutionPrincipalContext.current()).contains(principal);
            assertThat(com.auraboot.framework.agent.runtime.context.ContextEnvelopeContext.current())
                    .contains(envelope);
            return false;
        });

        service.resumeTaskSync(
                TENANT_ID,
                TASK_PID,
                AGENT_CODE,
                "RUN_V1");

        verifyNoInteractions(executionPrincipalResolver);
        assertThat(ExecutionPrincipalContext.current()).isEmpty();
    }

    @Test
    @DisplayName("async principal resolution failure is persisted as blocked task evidence")
    void asyncPrincipalResolutionFailureIsPersisted() {
        when(executionPrincipalResolver.resolve(any()))
                .thenThrow(new IllegalStateException("employee identity is broken"));

        service.executeScheduledTask(
                TENANT_ID, TASK_PID, AGENT_CODE, "SCH_BROKEN");

        verify(runLifecycleService).failTask(
                eq(TENANT_ID),
                eq(TASK_PID),
                argThat(message -> message.contains("Execution principal/context setup failed")
                        && message.contains("employee identity is broken")));
        verify(agentProperties, never()).isEnabled();
        assertThat(ExecutionPrincipalContext.current()).isEmpty();
    }

    @Test
    @DisplayName("agent runtime disabled -> RunOutcome.Skipped (no run row created)")
    void disabledRuntime_returnsSkipped() {
        when(agentProperties.isEnabled()).thenReturn(false);

        RunOutcome outcome = service.executeTaskSync(TENANT_ID, TASK_PID, AGENT_CODE, null);

        assertThat(outcome).isInstanceOf(RunOutcome.Skipped.class);
        assertThat(((RunOutcome.Skipped) outcome).reason()).contains("Agent runtime disabled");
        // No run record should have been written when the gate fires before runPid creation
        verify(runLifecycleService, never()).createRunRecord(any(), any(), any(), any(), any(), any());
        verifyNoInteractions(stepLoopService, providerFactory, dynamicDataMapper);
    }

    @Test
    @DisplayName("concurrency cap reached -> RunOutcome.Failed with cap message")
    void concurrencyCap_returnsFailed() {
        when(agentProperties.isEnabled()).thenReturn(true);
        when(aiTraceService.createTrace(any(), anyString(), anyString(), any(), anyMap()))
                .thenReturn(TraceContext.builder().build());
        // loadAgentDefinition returns one row with a max_concurrent_runs cap
        Map<String, Object> agentDef = baseAgentDef();
        agentDef.put("max_concurrent_runs", 1);
        when(dynamicDataMapper.selectByQuery(argThat(sql -> sql != null && sql.contains("ab_agent_definition")),
                anyMap()))
                .thenReturn(List.of(agentDef));
        when(providerFactory.resolveProviderByModel("model-under-test")).thenReturn("provider-under-test");
        when(providerFactory.getDefaultModel(anyString())).thenReturn("model-under-test");
        when(runLifecycleService.countActiveRuns(eq(TENANT_ID), eq(AGENT_CODE), anyString()))
                .thenReturn(99); // way over cap
        when(dynamicDataMapper.update(eq("ab_agent_run"),argThat(row -> "queued".equals(row.get("run_status"))),
                argThat(where -> TENANT_ID.equals(where.get("tenant_id")) && TASK_PID.equals(where.get("task_id"))
                        && "running".equals(where.get("run_status"))))).thenReturn(1);

        RunOutcome outcome = service.executeTaskSync(TENANT_ID, TASK_PID, AGENT_CODE, null);

        assertThat(outcome).isInstanceOf(RunOutcome.Failed.class);
        RunOutcome.Failed failed = (RunOutcome.Failed) outcome;
        assertThat(failed.runPid()).isNotBlank();
        assertThat(failed.errorMessage()).contains("Concurrency limit").contains("99/1");
        // Run row was created and then flipped to queued — verify the queued update
        verify(runLifecycleService, times(1)).createRunRecord(eq(TENANT_ID), anyString(),
                eq(TASK_PID), eq(AGENT_CODE), anyString(), any());
        verify(dynamicDataMapper, times(1)).update(eq("ab_agent_run"),
                argThat(updates -> "queued".equals(((Map<?, ?>) updates).get("run_status"))),
                anyMap());
        // Plan loop must not have started
        verifyNoInteractions(stepLoopService);
        verify(runLifecycleService, never()).recordExecutionStarted(any(), anyString(), anyString());
    }

    @Test
    @DisplayName("no LLM provider configured -> RunOutcome.Failed via failRun")
    void noProviderConfigured_returnsFailed() {
        when(agentProperties.isEnabled()).thenReturn(true);
        when(aiTraceService.createTrace(any(), anyString(), anyString(), any(), anyMap()))
                .thenReturn(TraceContext.builder().build());
        when(dynamicDataMapper.selectByQuery(argThat(sql -> sql != null && sql.contains("ab_agent_definition")),
                anyMap()))
                .thenReturn(List.of(baseAgentDef()));
        when(providerFactory.resolveProviderByModel("model-under-test")).thenReturn("provider-under-test");
        when(providerFactory.getDefaultModel(anyString())).thenReturn("model-under-test");
        when(runLifecycleService.countActiveRuns(any(), any(), any())).thenReturn(0);
        // Every provider in the chain returns null — none configured
        when(providerFactory.resolveConfig(any(), anyString())).thenReturn(null);
        when(providerFactory.listConfiguredProviders(any())).thenReturn(List.of());

        RunOutcome outcome = service.executeTaskSync(TENANT_ID, TASK_PID, AGENT_CODE, null);

        assertThat(outcome).isInstanceOf(RunOutcome.Failed.class);
        RunOutcome.Failed failed = (RunOutcome.Failed) outcome;
        assertThat(failed.errorMessage()).contains("No LLM provider configured");
        verify(runLifecycleService, times(1)).failRun(eq(TENANT_ID), anyString(), eq(TASK_PID),
                any(), argThat(msg -> msg != null && msg.contains("No LLM provider configured")));
        verifyNoInteractions(stepLoopService);
        verify(runLifecycleService, never()).recordExecutionStarted(any(), anyString(), anyString());
    }

    @Test
    @DisplayName("configured provider without runtime bean fails before step loop")
    void configuredProviderWithoutRuntimeBeanFailsBeforeStepLoop() {
        primeHappyPath();
        when(providerFactory.getProvider(anyString())).thenReturn(null);

        RunOutcome outcome = service.executeTaskSync(TENANT_ID, TASK_PID, AGENT_CODE, null);

        assertThat(outcome).isInstanceOf(RunOutcome.Failed.class);
        assertThat(((RunOutcome.Failed) outcome).errorMessage())
                .contains("LLM provider not available: provider-under-test");
        verify(runLifecycleService, times(1)).failRun(eq(TENANT_ID), anyString(), eq(TASK_PID),
                any(), argThat(msg -> msg != null && msg.contains("LLM provider not available: provider-under-test")));
        verifyNoInteractions(stepLoopService);
        verify(runLifecycleService, never()).recordExecutionStarted(any(), anyString(), anyString());
    }

    @Test
    @DisplayName("missing agent definition fails before provider resolution")
    void missingAgentDefinitionFailsBeforeProviderResolution() {
        when(agentProperties.isEnabled()).thenReturn(true);
        when(aiTraceService.createTrace(any(), anyString(), anyString(), any(), anyMap()))
                .thenReturn(TraceContext.builder().build());
        when(dynamicDataMapper.selectByQuery(argThat(sql -> sql != null && sql.contains("ab_agent_definition")),
                anyMap()))
                .thenReturn(List.of());

        RunOutcome outcome = service.executeTaskSync(TENANT_ID, TASK_PID, AGENT_CODE, null);

        assertThat(outcome).isInstanceOf(RunOutcome.Failed.class);
        assertThat(((RunOutcome.Failed) outcome).errorMessage())
                .contains("Agent not found: " + AGENT_CODE);
        verify(runLifecycleService).failRun(eq(TENANT_ID), anyString(), eq(TASK_PID), any(),
                argThat(msg -> msg != null && msg.contains("Agent not found: " + AGENT_CODE)));
        verify(providerFactory, never()).resolveConfig(any(), anyString());
        verify(providerFactory, never()).getProvider(anyString());
        verifyNoInteractions(stepLoopService);
        verify(runLifecycleService, never()).recordExecutionStarted(any(), anyString(), anyString());
    }

    @Test
    @DisplayName("unresolved agent provider fails before concurrency checks")
    void unresolvedAgentProviderFailsBeforeConcurrencyChecks() {
        when(agentProperties.isEnabled()).thenReturn(true);
        when(aiTraceService.createTrace(any(), anyString(), anyString(), any(), anyMap()))
                .thenReturn(TraceContext.builder().build());
        Map<String, Object> agentDef = baseAgentDef();
        agentDef.put("model", "unknown-model");
        when(dynamicDataMapper.selectByQuery(argThat(sql -> sql != null && sql.contains("ab_agent_definition")),
                anyMap()))
                .thenReturn(List.of(agentDef));
        when(runLifecycleService.countActiveRuns(eq(TENANT_ID), eq(AGENT_CODE), anyString()))
                .thenReturn(99);

        RunOutcome outcome = service.executeTaskSync(TENANT_ID, TASK_PID, AGENT_CODE, null);

        assertThat(outcome).isInstanceOf(RunOutcome.Failed.class);
        assertThat(((RunOutcome.Failed) outcome).errorMessage())
                .contains("No LLM provider configured for agent: " + AGENT_CODE)
                .contains("known model");
        verify(runLifecycleService).failRun(eq(TENANT_ID), anyString(), eq(TASK_PID), any(),
                argThat(msg -> msg != null && msg.contains("No LLM provider configured for agent")));
        verify(runLifecycleService, never()).countActiveRuns(any(), any(), any());
        verify(providerFactory, never()).resolveConfig(any(), anyString());
        verifyNoInteractions(stepLoopService);
        verify(runLifecycleService, never()).recordExecutionStarted(any(), anyString(), anyString());
    }

    @Test
    @DisplayName("missing preferred provider fails instead of using unrelated configured provider")
    void missingPreferredProviderDoesNotUseUnrelatedConfiguredProvider() {
        when(agentProperties.isEnabled()).thenReturn(true);
        when(aiTraceService.createTrace(any(), anyString(), anyString(), any(), anyMap()))
                .thenReturn(TraceContext.builder().build());
        Map<String, Object> agentDef = baseAgentDef();
        agentDef.put("model", "preferred-model");
        agentDef.put("guardrails", "{\"provider\":\"preferred-provider\"}");
        when(dynamicDataMapper.selectByQuery(argThat(sql -> sql != null && sql.contains("ab_agent_definition")),
                anyMap()))
                .thenReturn(List.of(agentDef));
        when(providerFactory.getDefaultModel(anyString())).thenReturn("preferred-model");
        when(runLifecycleService.countActiveRuns(any(), any(), any())).thenReturn(0);

        LlmProviderFactory.ProviderConfig unrelatedConfig = LlmProviderFactory.ProviderConfig.builder()
                .providerCode("unrelated-provider")
                .apiKey("sk-unrelated")
                .baseUrl("https://llm.example.test")
                .defaultModel("unrelated-model")
                .maxTokens(4000)
                .build();
        when(providerFactory.resolveConfig(eq(TENANT_ID), eq("preferred-provider"))).thenReturn(null);
        when(providerFactory.resolveConfig(eq(TENANT_ID), eq("unrelated-provider"))).thenReturn(unrelatedConfig);
        when(providerFactory.listConfiguredProviders(eq(TENANT_ID))).thenReturn(List.of(
                LlmProviderFactory.ProviderInfo.builder()
                        .providerCode("unrelated-provider")
                        .displayName("Unrelated provider")
                        .apiFormat("chat")
                        .configured(true)
                        .build()));
        when(providerFactory.getProvider("unrelated-provider")).thenReturn(provider);

        RunOutcome outcome = service.executeTaskSync(TENANT_ID, TASK_PID, AGENT_CODE, null);

        assertThat(outcome).isInstanceOf(RunOutcome.Failed.class);
        assertThat(((RunOutcome.Failed) outcome).errorMessage())
                .contains("No LLM provider configured")
                .contains("preferred-provider");
        verify(providerFactory, never()).getProvider("unrelated-provider");
        verifyNoInteractions(stepLoopService);
        verify(runLifecycleService, never()).recordExecutionStarted(any(), anyString(), anyString());
    }

    @Test
    void startFactFailureStopsBeforePlanOrToolExecution() {
        primeHappyPath();
        org.mockito.Mockito.doThrow(new IllegalStateException("execution fact unavailable"))
                .when(runLifecycleService).recordExecutionStarted(any(), anyString(), anyString());
        RunOutcome outcome = service.executeTaskSync(TENANT_ID, TASK_PID, AGENT_CODE, null);
        assertThat(outcome).isInstanceOf(RunOutcome.Failed.class);
        assertThat(((RunOutcome.Failed) outcome).errorMessage()).isEqualTo("execution fact unavailable");
        verifyNoInteractions(planService, stepLoopService);
    }

    @Test
    @DisplayName("plan loop succeeds -> RunOutcome.Success carries finalResponse + telemetry")
    void planLoopSucceeds_returnsSuccess() throws Exception {
        primeHappyPath();
        AgentRunService.AgentLoopResult ok = new AgentRunService.AgentLoopResult();
        ok.success = true;
        ok.lastResponse = "All steps completed.";
        ok.totalInputTokens = 123;
        ok.totalOutputTokens = 45;
        ok.totalCost = 0.0123d;
        when(stepLoopService.executePlanSteps(any(), anyInt(), any(), anyString(), anyString(), anyString(),
                anyString(), anyString(), any(), any(), any(), any(), any(), any(), anyBoolean(), any()))
                .thenReturn(ok);
        // completeRunRecord — caller of completeRun expects this to return true on success
        when(runLifecycleService.completeRunRecord(any(), anyString(), anyString(), any(), any(), anyString()))
                .thenAnswer(this::persistLoopResult);

        RunOutcome outcome = service.executeTaskSync(TENANT_ID, TASK_PID, AGENT_CODE, null);

        assertThat(outcome).isInstanceOf(RunOutcome.Success.class);
        RunOutcome.Success success = (RunOutcome.Success) outcome;
        assertThat(success.finalResponse()).isEqualTo("All steps completed.");
        assertThat(success.inputTokens()).isEqualTo(123);
        assertThat(success.outputTokens()).isEqualTo(45);
        assertThat(success.totalCost()).isEqualTo(0.0123d);
        assertThat(success.runPid()).isNotBlank();
        verify(runLifecycleService).recordExecutionStarted(TENANT_ID, success.runPid(), TASK_PID);
    }

    @Test
    void successfulRunWithoutResolvedModelPublishesCompletionWithoutFailing() throws Exception {
        primeHappyPath();
        Map<String, Object> definition = baseAgentDef();
        definition.remove("model");
        definition.put("guardrails", "{\"provider\":\"provider-under-test\"}");
        when(dynamicDataMapper.selectByQuery(argThat(sql -> sql != null && sql.contains("ab_agent_definition")),
                anyMap())).thenReturn(List.of(definition));
        when(providerFactory.getDefaultModel("provider-under-test")).thenReturn(null);
        when(planService.generatePlan(any(), any(), org.mockito.ArgumentMatchers.isNull(),
                anyString(), anyString(), any()))
                .thenReturn(new ArrayList<>(List.of(new AgentPlanStep(0, "do-it"))));
        AgentRunService.AgentLoopResult ok = new AgentRunService.AgentLoopResult();
        ok.success = true;
        ok.lastResponse = "Completed with provider-managed model.";
        when(stepLoopService.executePlanSteps(any(), anyInt(), any(), anyString(), anyString(), anyString(),
                anyString(), anyString(), any(), any(), any(), any(), any(), any(), anyBoolean(), any()))
                .thenReturn(ok);
        when(runLifecycleService.completeRunRecord(any(), anyString(), anyString(), any(), any(),
                org.mockito.ArgumentMatchers.isNull())).thenAnswer(this::persistLoopResult);

        RunOutcome outcome = service.executeTaskSync(TENANT_ID, TASK_PID, AGENT_CODE, null);

        assertThat(outcome).isInstanceOf(RunOutcome.Success.class);
        verify(observationService).publish(eq(TENANT_ID), eq("run_completed"), eq(AGENT_CODE),
                eq("agent_run"), anyString(), argThat(detail -> "success".equals(detail.get("status"))
                        && "provider-under-test".equals(detail.get("provider")) && !detail.containsKey("model")));
        verify(runLifecycleService, never()).failRun(any(), anyString(), anyString(), any(), any());
        verify(aiTraceService).endTrace(any(), eq(ok.lastResponse), eq("success"));
    }

    @Test
    @DisplayName("plan setup writes secret-free runtime state and fallback audit into run metadata")
    void planSetupPersistsRuntimeStateMetadata() throws Exception {
        primeHappyPath();
        AgentRunService.AgentLoopResult ok = new AgentRunService.AgentLoopResult();
        ok.success = true;
        ok.lastResponse = "All steps completed.";
        when(stepLoopService.executePlanSteps(any(), anyInt(), any(), anyString(), anyString(), anyString(),
                anyString(), anyString(), any(), any(), any(), any(), any(), any(), anyBoolean(), any()))
                .thenReturn(ok);
        when(runLifecycleService.completeRunRecord(any(), anyString(), anyString(), any(), any(), anyString()))
                .thenAnswer(this::persistLoopResult);

        service.executeTaskSync(TENANT_ID, TASK_PID, AGENT_CODE, null);

        ArgumentCaptor<Map<String, Object>> updateCaptor = ArgumentCaptor.forClass(Map.class);
        verify(dynamicDataMapper, atLeastOnce()).update(eq("ab_agent_run"), updateCaptor.capture(), anyMap());
        String metadata = updateCaptor.getAllValues().stream()
                .filter(update -> update.containsKey("metadata"))
                .map(update -> String.valueOf(update.get("metadata")))
                .findFirst()
                .orElse(null);

        assertThat(metadata).isNotBlank();
        Map<String, Object> parsed = new ObjectMapper().readValue(metadata, Map.class);
        assertThat(parsed).containsKeys("runtimeState", "fallbackAudit");
        Map<String, Object> runtimeState = (Map<String, Object>) parsed.get("runtimeState");
        assertThat(runtimeState)
                .containsEntry("schemaVersion", "agent-runtime-state/v1")
                .containsEntry("executionKind", "acp_run")
                .containsEntry("agentCode", AGENT_CODE)
                .containsEntry("providerCode", "provider-under-test")
                .containsEntry("model", "model-under-test");
        assertThat((String) runtimeState.get("stateHash")).hasSize(64);
        assertThat(runtimeState.get("context")).isInstanceOf(Map.class);

        Map<String, Object> fallbackAudit = (Map<String, Object>) parsed.get("fallbackAudit");
        Map<String, Object> providerAudit = (Map<String, Object>) fallbackAudit.get("provider");
        assertThat(providerAudit)
                .containsEntry("preferred", "provider-under-test")
                .containsEntry("resolved", "provider-under-test")
                .containsEntry("fallbackUsed", false);
        assertThat((List<Object>) providerAudit.get("chain")).contains("provider-under-test");
        Map<String, Object> toolDiscovery = (Map<String, Object>) fallbackAudit.get("toolDiscovery");
        assertThat(toolDiscovery).containsEntry("mode", "registry_all");

        assertThat(metadata)
                .doesNotContain("sk-test")
                .doesNotContain("https://api.example.com")
                .doesNotContain("You are a test agent.")
                .doesNotContain("Test description");
    }

    @Test
    @DisplayName("declared tools are additively merged into the run plan tool set")
    void declaredToolsAreMergedIntoPlanTools() throws Exception {
        primeHappyPath();
        Map<String, Object> agentDef = baseAgentDef();
        agentDef.put("tools", "[\"cmd:crm:create_activity\"]");
        when(dynamicDataMapper.selectByQuery(argThat(sql -> sql != null && sql.contains("ab_agent_definition")),
                anyMap()))
                .thenReturn(List.of(agentDef));
        when(toolProviderRegistry.discoverAll(any())).thenReturn(List.of(
                ToolDefinition.builder()
                        .toolCode("list:crm_complaint")
                        .toolType("dsl_query")
                        .sourceCode("crm_complaint")
                        .build()
        ));
        when(declaredAgentToolResolver.resolveDeclaredTools(eq(TENANT_ID), any(), eq(AGENT_CODE),
                eq(List.of("cmd:crm:create_activity"))))
                .thenReturn(List.of(
                        ToolDefinition.builder()
                                .toolCode("cmd:crm:create_activity")
                                .toolType("dsl_command")
                                .sourceCode("crm:create_activity")
                                .riskLevel("L1")
                                .build()
                ));
        AgentRunService.AgentLoopResult ok = new AgentRunService.AgentLoopResult();
        ok.success = true;
        ok.lastResponse = "done";
        when(stepLoopService.executePlanSteps(any(), anyInt(), any(), anyString(), anyString(), anyString(),
                anyString(), anyString(), any(), any(), any(), any(), any(), any(), anyBoolean(), any()))
                .thenReturn(ok);
        when(runLifecycleService.completeRunRecord(any(), anyString(), anyString(), any(), any(), anyString()))
                .thenAnswer(this::persistLoopResult);

        service.executeTaskSync(TENANT_ID, TASK_PID, AGENT_CODE, null);

        ArgumentCaptor<List<AgentToolDefinition>> toolsCaptor = ArgumentCaptor.forClass(List.class);
        verify(planService).generatePlan(any(), any(), anyString(), anyString(), anyString(), toolsCaptor.capture());
        assertThat(toolsCaptor.getValue()).extracting(AgentToolDefinition::getName)
                .contains("list:crm_complaint", "cmd:crm:create_activity");
    }

    @Test
    @DisplayName("approval resume restores only the exact visible skill omitted by discovery limits")
    void resumeRestoresExactVisibleSkill() throws Exception {
        assertResumedSkillDiscovery(true, false);
    }

    @Test
    @DisplayName("approval resume cannot restore a skill hidden by current permissions")
    void resumeCannotRestoreRevokedSkill() throws Exception {
        assertResumedSkillDiscovery(false, false);
    }

    @Test
    @DisplayName("approval resume preserves current agent scope restrictions")
    void resumePreservesAgentScope() throws Exception {
        assertResumedSkillDiscovery(true, true);
    }

    private void assertResumedSkillDiscovery(boolean visible, boolean restricted) throws Exception {
        primeHappyPath();
        String exact = "aurabot:model:create";
        AgentPlanStep pending = new AgentPlanStep(0, "create approved model");
        pending.setStatus(AgentPlanStep.StepStatus.AWAITING_APPROVAL);
        pending.setOutput(Map.of("approvalToolName", exact, "approvalPreviewToken", "saved-preview"));
        when(planService.loadPlanFromRun("RUN_PENDING")).thenReturn(List.of(pending));
        when(toolProviderRegistry.discoverByProvider(eq("aurabot"), any())).thenReturn(visible
                ? List.of(ToolDefinition.builder().toolCode(exact).toolType("AURABOT_SKILL")
                        .sourceCode("model:create").modelCode("restricted_model").operationKind("create").build(),
                        ToolDefinition.builder().toolCode("aurabot:field:add").toolType("AURABOT_SKILL").build())
                : List.of());
        if (restricted) {
            Map<String, Object> agent = baseAgentDef();
            agent.put("allowed_operations", "[\"query\"]");
            when(dynamicDataMapper.selectByQuery(argThat(sql -> sql != null && sql.contains("ab_agent_definition")),
                    anyMap())).thenReturn(List.of(agent));
        }
        AgentRunService.AgentLoopResult ok = new AgentRunService.AgentLoopResult();
        ok.success = true;
        ok.lastResponse = "done";
        when(stepLoopService.executePlanSteps(any(), anyInt(), any(), anyString(), anyString(), anyString(),
                anyString(), anyString(), any(), any(), any(), any(), any(), any(), anyBoolean(), any())).thenReturn(ok);
        when(runLifecycleService.completeRunRecord(any(), anyString(), anyString(), any(), any(), anyString()))
                .thenAnswer(this::persistLoopResult);

        service.executeTaskSync(TENANT_ID, TASK_PID, AGENT_CODE, "RUN_PENDING");

        ArgumentCaptor<List<AgentToolDefinition>> captured = ArgumentCaptor.forClass(List.class);
        verify(stepLoopService).executePlanSteps(any(), anyInt(), any(), anyString(), anyString(), anyString(),
                anyString(), anyString(), captured.capture(), any(), any(), any(), any(), any(), eq(true), any());
        if (visible && !restricted) {
            assertThat(captured.getValue()).extracting(AgentToolDefinition::getName).containsExactly(exact);
        } else {
            assertThat(captured.getValue()).isEmpty();
        }
        verify(planService, never()).generatePlan(any(), any(), any(), anyString(), anyString(), any());
    }

    @Test
    @DisplayName("stub-routed provider config -> uses stub provider bean, not preferred provider")
    void stubRoutedConfigUsesStubProviderBean() throws Exception {
        primeHappyPath();
        LlmProviderFactory.ProviderConfig stubConfig = LlmProviderFactory.ProviderConfig.builder()
                .providerCode("stub")
                .apiKey("stub_key_for_no_llm_paths")
                .baseUrl("stub://local")
                .defaultModel("stub-model")
                .maxTokens(4096)
                .build();
        when(providerFactory.resolveConfig(any(), anyString())).thenReturn(stubConfig);
        when(providerFactory.getProvider("stub")).thenReturn(provider);
        AgentRunService.AgentLoopResult ok = new AgentRunService.AgentLoopResult();
        ok.success = true;
        ok.lastResponse = "[stub response]";
        when(stepLoopService.executePlanSteps(any(), anyInt(), any(), anyString(), anyString(), anyString(),
                anyString(), anyString(), any(), any(), any(), any(), any(), any(), anyBoolean(), any()))
                .thenReturn(ok);
        when(runLifecycleService.completeRunRecord(any(), anyString(), anyString(), any(), any(), anyString()))
                .thenAnswer(this::persistLoopResult);

        RunOutcome outcome = service.executeTaskSync(TENANT_ID, TASK_PID, AGENT_CODE, null);

        assertThat(outcome).isInstanceOf(RunOutcome.Success.class);
        verify(providerFactory, times(1)).getProvider("stub");
        verify(providerFactory, never()).getProvider("provider-under-test");
    }

    @Test
    void catalogAppliesActorChannelAgentScopeAndAclBeforeReturningSchemas() {
        MetaContext.setContext(TENANT_ID, 55L, "actor", "actor");
        var ctx = com.auraboot.framework.agent.provider.ToolDiscoveryContext.builder()
                .tenantId(TENANT_ID).userId(55L).agentCode(AGENT_CODE).maxResults(1).build();
        var frame = com.auraboot.framework.agent.dto.BusinessIntentFrame.builder()
                .intent("query").actionability("read_only").channel("im").profileId("sales").build();
        var allowed = ToolDefinition.builder().toolCode("get:lead").toolType("dsl_query").modelCode("lead")
                .requiredPermissions(Set.of("model.lead.read")).build();
        var denied = ToolDefinition.builder().toolCode("list:lead").toolType("dsl_query").modelCode("lead").build();
        var other = ToolDefinition.builder().toolCode("get:private").toolType("dsl_query").modelCode("private").build();
        var write = ToolDefinition.builder().toolCode("cmd:update").toolType("dsl_command").modelCode("lead").build();
        when(toolProviderRegistry.search(argThat(c -> c.getUserId().equals(55L) && c.getTenantId().equals(TENANT_ID)
                && c.getModelHint() == null && "im".equals(c.getChannel()) && c.getMaxResults() > 1), eq("lead")))
                .thenReturn(List.of(other, denied, write, allowed));
        var checked = new ArrayList<String>();
        when(toolLoopService.discoveryFilter(TENANT_ID, "sales", "im")).thenReturn(name -> {
            checked.add(name);
            return "get:lead".equals(name);
        });
        var catalog = service.runCatalog(ctx, Map.of("allowed_models", List.of("lead")), frame, List.of(), 1);
        var results = catalog.search().apply("lead");
        assertThat(results).extracting(AgentToolDefinition::getName).containsExactly("get:lead");
        assertThat(results.getFirst().getRequiredPermissions()).containsExactly("model.lead.read");
        assertThat(checked).containsExactly("list:lead", "get:lead");
        verify(toolLoopService, times(1)).discoveryFilter(TENANT_ID, "sales", "im");
        MetaContext.setContext(TENANT_ID, 56L, "actor", "actor");
        assertThat(catalog.search().apply("lead")).isEmpty();
        MetaContext.setContext(TENANT_ID + 1, 55L, "actor", "actor");
        assertThat(catalog.search().apply("lead")).isEmpty();
        ctx.setUserId(null);
        assertThat(service.runCatalog(ctx, Map.of(), frame, List.of(), 1)).isNull();
    }

    @Test
    void fixedSkillScopeCannotLoadOtherSkillsOrSearchGlobally() {
        MetaContext.setContext(TENANT_ID, 55L, "actor", "actor");
        var ctx = com.auraboot.framework.agent.provider.ToolDiscoveryContext.builder()
                .tenantId(TENANT_ID).userId(55L).agentCode(AGENT_CODE).build();
        var frame = com.auraboot.framework.agent.dto.BusinessIntentFrame.builder()
                .candidateSkillsMode("fixed").candidateSkills(List.of("assigned")).build();
        var configured = List.of("assigned", "other");
        when(skillService.parseToolCodes(configured)).thenReturn(configured);
        var catalog = service.runCatalog(ctx, Map.of("skills", configured), frame, List.of(), 3);
        assertThat(catalog.skills()).containsExactly("assigned");
        assertThat(catalog.search().apply("lead")).isEmpty();
        verifyNoInteractions(toolProviderRegistry);
        assertThat(catalog.load().apply("other")).isEmpty();
        verify(skillService, never()).resolveSkillTools(any(), anyString());
        var read = AgentToolDefinition.builder().name("get:lead").toolType("dsl_query").modelCode("lead").build();
        when(skillService.resolveSkillTools(TENANT_ID, "assigned")).thenReturn(List.of(read));
        when(toolLoopService.discoveryFilter(TENANT_ID, null, null)).thenReturn("get:lead"::equals);
        assertThat(catalog.load().apply("assigned")).containsExactly(read);
        MetaContext.setContext(TENANT_ID + 1, 55L, "actor", "actor");
        assertThat(catalog.load().apply("assigned")).isEmpty();
        verify(skillService, times(1)).resolveSkillTools(TENANT_ID, "assigned");
    }

    private void allowPendingTransition() {
        when(dynamicDataMapper.update(eq("ab_agent_run"), argThat(values -> "pending".equals(values.get("run_status"))),
                argThat(where -> TENANT_ID.equals(where.get("tenant_id")) && where.get("pid") != null
                        && "running".equals(where.get("run_status"))))).thenReturn(1);
    }

    @Test
    void cancellationWinningApprovalRaceRemainsTerminal() throws Exception {
        primeHappyPath();
        when(stepLoopService.executePlanSteps(any(), anyInt(), any(), anyString(), anyString(), anyString(),
                anyString(), anyString(), any(), any(), any(), any(), any(), any(), anyBoolean(), any()))
                .thenThrow(new AgentApprovalPendingException("approval", "pending"));
        var cancelled = new RunOutcome.Cancelled("run", "cancelled");
        when(runLifecycleService.readTerminalOutcome(eq(TENANT_ID), anyString(), eq(TASK_PID))).thenReturn(cancelled);
        assertThat(service.executeTaskSync(TENANT_ID, TASK_PID, AGENT_CODE, null)).isEqualTo(cancelled);
    }

    @Test
    @DisplayName("plan loop throws AgentApprovalPendingException -> RunOutcome.PendingApproval carries approvalPid")
    void planLoopPending_returnsPendingApproval() throws Exception {
        primeHappyPath();
        allowPendingTransition();
        // Phase C.3d: StepLoopService throws with approvalPid populated so the
        // chokepoint can use it as the resumption token on the
        // confirm_required SSE event.
        when(stepLoopService.executePlanSteps(any(), anyInt(), any(), anyString(), anyString(), anyString(),
                anyString(), anyString(), any(), any(), any(), any(), any(), any(), anyBoolean(), any()))
                .thenThrow(new AgentApprovalPendingException(
                        "APPROVAL_PID_42", "Step 2 awaits approval"));

        RunOutcome outcome = service.executeTaskSync(TENANT_ID, TASK_PID, AGENT_CODE, null);

        assertThat(outcome).isInstanceOf(RunOutcome.PendingApproval.class);
        RunOutcome.PendingApproval pending = (RunOutcome.PendingApproval) outcome;
        assertThat(pending.message()).isEqualTo("Step 2 awaits approval");
        assertThat(pending.runPid()).isNotBlank();
        assertThat(pending.approvalPid()).isEqualTo("APPROVAL_PID_42");
        // Run row flipped to pending status
        verify(dynamicDataMapper, times(1)).update(eq("ab_agent_run"),
                argThat(updates -> "pending".equals(((Map<?, ?>) updates).get("run_status"))),
                anyMap());
        // Failed path should NOT have fired
        verify(runLifecycleService, never()).failRun(any(), anyString(), anyString(), any(), anyString());
    }

    @Test
    @DisplayName("legacy AgentApprovalPendingException(message) -> PendingApproval with null approvalPid")
    void planLoopPending_legacyConstructor_nullApprovalPid() throws Exception {
        primeHappyPath();
        allowPendingTransition();
        when(stepLoopService.executePlanSteps(any(), anyInt(), any(), anyString(), anyString(), anyString(),
                anyString(), anyString(), any(), any(), any(), any(), any(), any(), anyBoolean(), any()))
                .thenThrow(new AgentApprovalPendingException("legacy message"));

        RunOutcome outcome = service.executeTaskSync(TENANT_ID, TASK_PID, AGENT_CODE, null);

        assertThat(outcome).isInstanceOf(RunOutcome.PendingApproval.class);
        RunOutcome.PendingApproval pending = (RunOutcome.PendingApproval) outcome;
        assertThat(pending.message()).isEqualTo("legacy message");
        assertThat(pending.approvalPid()).isNull();
    }

    @Test
    @DisplayName("plan loop throws generic exception -> RunOutcome.Failed via failRun + SessionEnded")
    void planLoopThrows_returnsFailed() throws Exception {
        primeHappyPath();
        when(stepLoopService.executePlanSteps(any(), anyInt(), any(), anyString(), anyString(), anyString(),
                anyString(), anyString(), any(), any(), any(), any(), any(), any(), anyBoolean(), any()))
                .thenThrow(new RuntimeException("LLM provider exploded"));

        RunOutcome outcome = service.executeTaskSync(TENANT_ID, TASK_PID, AGENT_CODE, null);

        assertThat(outcome).isInstanceOf(RunOutcome.Failed.class);
        RunOutcome.Failed failed = (RunOutcome.Failed) outcome;
        assertThat(failed.errorMessage()).isEqualTo("LLM provider exploded");
        assertThat(failed.runPid()).isNotBlank();
        verify(runLifecycleService, times(1)).failRun(eq(TENANT_ID), anyString(), eq(TASK_PID),
                any(), eq("LLM provider exploded"));
        // SessionEndedEvent guard must be claimed for FAILED terminal state so
        // L1 memory promoter still runs.
        verify(runLifecycleService, times(1)).markSessionEndedPublished(anyString());
    }

    // =========================================================================
    // CAP-03: run-completion outcome/goal verdict observation
    // =========================================================================

    @Test
    @DisplayName("terminal run emits CAP-03 agent_run.outcome observation with 'achieved' verdict")
    void completeRun_emitsRunOutcomeObservation_achieved() throws Exception {
        primeHappyPath();
        AgentRunService.AgentLoopResult ok = new AgentRunService.AgentLoopResult();
        ok.success = true;
        ok.lastResponse = "done";
        // The real StepLoopService mutates each step's status in place; the mock
        // mirrors that so the in-memory plan handed to completeRun carries final
        // statuses (COMPLETED) for the evaluator to read.
        when(stepLoopService.executePlanSteps(any(), anyInt(), any(), anyString(), anyString(), anyString(),
                anyString(), anyString(), any(), any(), any(), any(), any(), any(), anyBoolean(), any()))
                .thenAnswer(inv -> {
                    List<AgentPlanStep> plan = inv.getArgument(0);
                    plan.forEach(s -> s.setStatus(AgentPlanStep.StepStatus.COMPLETED));
                    return ok;
                });
        when(runLifecycleService.completeRunRecord(any(), anyString(), anyString(), any(), any(), anyString()))
                .thenAnswer(this::persistLoopResult);

        service.executeTaskSync(TENANT_ID, TASK_PID, AGENT_CODE, null);

        ArgumentCaptor<Map<String, Object>> detailCaptor = ArgumentCaptor.forClass(Map.class);
        verify(observationService).publish(eq(TENANT_ID), eq("agent_run.outcome"), eq(AGENT_CODE),
                eq("achieved"), anyString(), detailCaptor.capture());
        assertThat(detailCaptor.getValue())
                .containsEntry("verdict", "achieved")
                .containsEntry("completedSteps", 1)
                .containsEntry("totalSteps", 1)
                .containsEntry("runStatus", "success");
    }

    @Test
    @DisplayName("terminal soft-failed run emits CAP-03 agent_run.outcome observation with 'abandoned' verdict")
    void completeRun_emitsRunOutcomeObservation_abandoned() throws Exception {
        primeHappyPath();
        AgentRunService.AgentLoopResult failed = new AgentRunService.AgentLoopResult();
        failed.success = false;
        failed.lastResponse = "gave up";
        when(stepLoopService.executePlanSteps(any(), anyInt(), any(), anyString(), anyString(), anyString(),
                anyString(), anyString(), any(), any(), any(), any(), any(), any(), anyBoolean(), any()))
                .thenAnswer(inv -> {
                    List<AgentPlanStep> plan = inv.getArgument(0);
                    plan.forEach(s -> s.setStatus(AgentPlanStep.StepStatus.FAILED));
                    return failed;
                });
        when(runLifecycleService.completeRunRecord(any(), anyString(), anyString(), any(), any(), anyString()))
                .thenAnswer(this::persistLoopResult);

        service.executeTaskSync(TENANT_ID, TASK_PID, AGENT_CODE, null);

        ArgumentCaptor<Map<String, Object>> detailCaptor = ArgumentCaptor.forClass(Map.class);
        verify(observationService).publish(eq(TENANT_ID), eq("agent_run.outcome"), eq(AGENT_CODE),
                eq("abandoned"), anyString(), detailCaptor.capture());
        assertThat(detailCaptor.getValue())
                .containsEntry("verdict", "abandoned")
                .containsEntry("completedSteps", 0)
                .containsEntry("runStatus", "failed");
    }

    @Test
    void promptRecallUsesInitiatorAndOnlyReinforcesInjectedRows() {
        when(agentProperties.getMemoryMaxItems()).thenReturn(20);
        when(agentProperties.getMemoryMaxChars()).thenReturn(320);
        when(dynamicDataMapper.selectByQuery(argThat(sql -> sql != null && sql.contains("ab_agent_definition")), anyMap()))
                .thenReturn(List.of(baseAgentDef()));
        ExecutionPrincipal principal = new ExecutionPrincipal(TENANT_ID, 301L, 401L,
                "USR_AGENT", "agent", 501L, "EMP", Initiator.human(101L, 201L, "web"),
                DelegationGrant.employeeAutonomous(), AGENT_CODE, "release", "deployment", "hash",
                "web", ExecutionPrincipal.Type.DIGITAL_EMPLOYEE, Set.of());
        ExecutionPrincipalContext.restore(principal);
        when(memoryService.loadForPrompt(TENANT_ID, "101", AGENT_CODE, null, 20)).thenReturn(List.of(
                Map.of("pid", "visible", "memory_type", "turn_summary", "memory_content", "A short observation"),
                Map.of("pid", "over-budget", "memory_content", "x".repeat(500))));
        String text = org.springframework.test.util.ReflectionTestUtils.invokeMethod(service,
                "loadMemorySection", TENANT_ID, AGENT_CODE);
        assertThat(text).contains("A short observation", "[Historical model response; verify current business data]").doesNotContain("xxx");
        verify(memoryService).trackAccess(TENANT_ID, "101", "visible");
        verify(memoryService, never()).trackAccess(TENANT_ID, "101", "over-budget");
        verify(memoryService).recordMemoryAccess("visible", "101");
    }

    @Test
    void promptRecallDoesNotInferPrivateOwnerFromAmbientMetaContext() {
        when(agentProperties.getMemoryMaxItems()).thenReturn(20);
        MetaContext.setContext(TENANT_ID, 666L, "ambient", "ambient");
        org.springframework.test.util.ReflectionTestUtils.invokeMethod(service,
                "loadMemorySection", TENANT_ID, AGENT_CODE);
        verify(memoryService).loadForPrompt(TENANT_ID, null, AGENT_CODE, null, 20);
    }

    // =========================================================================
    // Helpers
    // =========================================================================

    /**
     * Prime mocks so executeTaskSync runs through the entire setup phase up to
     * the {@code stepLoopService.executePlanSteps} call. Tests then customise
     * the executePlanSteps stub to drive their target outcome.
     */
    private void primeHappyPath() {
        when(agentProperties.isEnabled()).thenReturn(true);
        when(aiTraceService.createTrace(any(), anyString(), anyString(), any(), anyMap()))
                .thenReturn(TraceContext.builder().build());
        when(dynamicDataMapper.selectByQuery(argThat(sql -> sql != null && sql.contains("ab_agent_definition")),
                anyMap()))
                .thenReturn(List.of(baseAgentDef()));
        when(dynamicDataMapper.selectByQuery(argThat(sql -> sql != null && sql.contains("ab_agent_task")),
                anyMap()))
                .thenReturn(List.of(baseTask()));
        when(dynamicDataMapper.selectByQuery(argThat(sql -> sql != null && sql.contains("ab_agent_memory")),
                anyMap()))
                .thenReturn(List.of());
        when(providerFactory.resolveProviderByModel("model-under-test")).thenReturn("provider-under-test");
        when(providerFactory.getDefaultModel(anyString())).thenReturn("model-under-test");
        when(runLifecycleService.countActiveRuns(any(), any(), any())).thenReturn(0);
        // First provider in chain has a usable api key
        LlmProviderFactory.ProviderConfig cfg = LlmProviderFactory.ProviderConfig.builder()
                .providerCode("provider-under-test")
                .apiKey("sk-test")
                .baseUrl("https://api.example.com")
                .defaultModel("model-under-test")
                .maxTokens(4000)
                .build();
        when(providerFactory.resolveConfig(any(), anyString())).thenReturn(cfg);
        when(providerFactory.getProvider(anyString())).thenReturn(provider);
        when(providerFactory.listConfiguredProviders(any())).thenReturn(List.of());
        // Grounding D1 returns a usable BIF with no quality gate fired
        BusinessIntentFrame bif = BusinessIntentFrame.builder()
                .intent("query")
                .object("widget")
                .candidateSkills(List.of())
                .build();
        when(groundingService.ground(any(), anyString(), any())).thenReturn(bif);
        when(groundingService.checkQualityGate(any())).thenReturn(null);
        when(toolProviderRegistry.discoverAll(any())).thenReturn(List.of());
        // Plan: a single trivial step (no approval needed)
        AgentPlanStep step = new AgentPlanStep(0, "do-it");
        List<AgentPlanStep> plan = new ArrayList<>(List.of(step));
        when(planService.generatePlan(any(), any(), anyString(), anyString(), anyString(), any()))
                .thenReturn(plan);
    }

    @Test
    void groundingReceivesTaskDescriptionWithoutRunnerInstructions() {
        primeHappyPath();
        var task = new java.util.HashMap<>(baseTask());
        task.put("description", "Update the order delivery address.");
        task.put("input_data", "{\"summary\":\"Historical context\"}");
        when(dynamicDataMapper.selectByQuery(argThat(sql -> sql != null && sql.contains("ab_agent_task")),
                anyMap())).thenReturn(List.of(task));

        service.executeTaskSync(TENANT_ID, TASK_PID, AGENT_CODE, null);

        verify(groundingService).ground(eq(TENANT_ID), eq("Update the order delivery address."), any());
    }

    private Map<String, Object> baseAgentDef() {
        java.util.Map<String, Object> def = new java.util.HashMap<>();
        def.put("agent_code", AGENT_CODE);
        def.put("name", "Test Agent");
        def.put("system_prompt", "You are a test agent.");
        def.put("model", "model-under-test");
        def.put("status", "active");
        return def;
    }

    private Map<String, Object> baseTask() {
        java.util.Map<String, Object> task = new java.util.HashMap<>();
        task.put("pid", TASK_PID);
        task.put("title", "Test task");
        task.put("description", "Test description");
        task.put("input_data", "{}");
        return task;
    }
}
