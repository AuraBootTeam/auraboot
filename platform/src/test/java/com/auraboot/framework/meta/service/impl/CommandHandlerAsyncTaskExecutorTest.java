package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.service.AsyncTaskExecutor.ProgressCallback;
import com.auraboot.framework.meta.service.AsyncTaskResult;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.plugin.extension.CommandHandlerExtension;
import com.auraboot.framework.plugin.extension.RecordShareAccessor;
import com.auraboot.framework.plugin.pf4j.ExtensionRegistry;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.beans.factory.ObjectProvider;

import java.util.Map;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BiConsumer;
import java.net.ConnectException;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.mockito.Mockito.verify;

class CommandHandlerAsyncTaskExecutorTest {
    private AsyncTaskExecutionContext.Scope claim;

    @org.junit.jupiter.api.BeforeEach
    void installClaim() {
        claim = AsyncTaskExecutionContext.enter(new AsyncTaskExecutionContext.Snapshot(
                10L,"job",123L,45L,"claim"));
    }

    @org.junit.jupiter.api.AfterEach
    void releaseClaim() { claim.close(); }


    private ExtensionRegistry extensionRegistry;
    private final ObjectMapper objectMapper = new ObjectMapper();
    private CommandHandlerAsyncTaskExecutor executor;
    private final ProgressCallback noop = (pct, msg) -> {};

    @BeforeEach
    void setUp() {
        extensionRegistry = mock(ExtensionRegistry.class);
        DynamicDataService dynamicDataService = mock(DynamicDataService.class);
        executor = new CommandHandlerAsyncTaskExecutor(extensionRegistry, objectMapper, dynamicDataService);
        var members = mock(com.auraboot.framework.tenant.service.TenantMemberService.class);
        var roles = mock(com.auraboot.framework.rbac.service.UserRoleService.class);
        var member = new com.auraboot.framework.tenant.dao.entity.TenantMember();
        member.setId(67L);
        member.setTenantId(123L);
        member.setUserId(45L);
        member.setStatus("active");
        when(members.findByTenantIdAndUserId(123L, 45L)).thenReturn(member);
        when(roles.getRoleIdsByMemberIdAndTenantId(67L, 123L)).thenReturn(java.util.List.of(89L));
        var authorization = mock(DeferredCommandAuthorization.class);
        when(authorization.authorize(any(), any(), any(), any(), any(), any(), any())).thenAnswer(invocation ->
                new DeferredCommandAuthorization.Decision(null, null, 7L, invocation.getArgument(4), java.util.Map.of()));
        ReflectionTestUtils.setField(executor, "deferredAuthorization", authorization);
        ReflectionTestUtils.setField(executor, "tenantMemberService", members);
        ReflectionTestUtils.setField(executor, "userRoleService", roles);
    }

    @AfterEach
    void clearContext() {
        MetaContext.clear();
    }

    private ObjectNode params(String handlerCode) {
        ObjectNode in = objectMapper.createObjectNode();
        if (handlerCode != null) in.put("handlerCode", handlerCode);
        in.put("commandCode", "bom:import_material_library");
        in.put("tenantId", 123L);
        in.put("userId", 45L);
        in.put("currentUserPid", "user-pid-45");
        in.put("modelCode", "bom_material_master");
        in.put("clientRequestId", "client-request-async-1");
        in.put("commandExpectedVersion", 7L);
        ObjectNode payload = in.putObject("payload");
        payload.put("source_file_id", "01KFILE");
        return in;
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(strings = {"ai", "knowledge"})
    void recoveredTasksRejectMissingRequiredAccessorsWithoutInvokingTheHandler(String capability) throws Exception {
        var handler = mock(CommandHandlerExtension.class);
        if ("ai".equals(capability)) when(handler.requiresAiProvider("bom:import_material_library")).thenReturn(true);
        else when(handler.requiresKnowledgeBase("bom:import_material_library")).thenReturn(true);
        when(extensionRegistry.getCommandHandler("bom:import_material_library")).thenReturn(Optional.of(handler));
        var result = executor.execute(params("bom:import_material_library"), noop);
        assertThat(result.isSuccess()).isFalse();
        assertThat(result.isRetryable()).isFalse();
        assertThat(result.getErrorMessage()).contains("not installed");
        verify(handler, org.mockito.Mockito.never()).execute(org.mockito.ArgumentMatchers.any());
        assertThat(MetaContext.exists()).isFalse();
    }

    @Test
    void resumable_pipeline_command_uses_current_command_boundary_without_direct_handler_or_stale_permits() throws Exception {
        var handler=mock(CommandHandlerExtension.class);
        when(extensionRegistry.getCommandHandler("bom:import_material_library")).thenReturn(Optional.of(handler));
        var pipeline=mock(com.auraboot.framework.meta.service.CommandExecutor.class);
        ReflectionTestUtils.setField(executor,"commandExecutor",pipeline);
        when(pipeline.execute(eq("bom:import_material_library"),org.mockito.ArgumentMatchers.any())).thenAnswer(call->{
            com.auraboot.framework.meta.dto.CommandExecuteRequest request=call.getArgument(1);
            assertThat(request.getTargetRecordPid()).isEqualTo("owned-record");
            assertThat(request.getTargetRecordId()).isEqualTo("owned-record");
            assertThat(request.getPayload()).containsEntry("source_file_id","01KFILE");
            assertThat(MetaContext.getCurrentTenantId()).isEqualTo(123L);
            assertThat(MetaContext.snapshot().memberId()).isEqualTo(67L);
            assertThat(MetaContext.snapshot().roleIds()).containsExactly(89L);
            assertThat(MetaContext.hasCommandAuthority()).isFalse();
            assertThat(MetaContext.hasCommandPermitScope()).isFalse();
            return com.auraboot.framework.meta.dto.CommandExecuteResult.builder().commandCode("bom:import_material_library")
                    .phaseReached("completed").data(Map.of("state","succeeded","billNo","TEST-PO")).build();
        });
        var input=params("bom:import_material_library");input.put("recordPid","owned-record");
        input.put("resumeOnRestart",true);input.put("dispatchThroughPipeline",true);
        input.put("commandAuthority","stale-authority");input.put("commandPermitScope","ALL");
        var result=executor.execute(input,noop);
        assertThat(result.isSuccess()).isTrue();assertThat(result.getData().path("billNo").asText()).isEqualTo("TEST-PO");
        verify(handler,org.mockito.Mockito.never()).execute(org.mockito.ArgumentMatchers.any());
        assertThat(MetaContext.exists()).isFalse();
    }

    @Test
    void revoked_membership_stops_pipeline_dispatch_before_any_command_or_handler() throws Exception {
        var handler=mock(CommandHandlerExtension.class);
        when(extensionRegistry.getCommandHandler("bom:import_material_library")).thenReturn(Optional.of(handler));
        var pipeline=mock(com.auraboot.framework.meta.service.CommandExecutor.class);
        ReflectionTestUtils.setField(executor,"commandExecutor",pipeline);
        ReflectionTestUtils.setField(executor,"tenantMemberService",mock(com.auraboot.framework.tenant.service.TenantMemberService.class));
        var input=params("bom:import_material_library");input.put("recordPid","owned-record");
        input.put("resumeOnRestart",true);input.put("dispatchThroughPipeline",true);
        assertThat(executor.execute(input,noop).isSuccess()).isFalse();
        org.mockito.Mockito.verifyNoInteractions(pipeline);verify(handler,org.mockito.Mockito.never()).execute(org.mockito.ArgumentMatchers.any());
        assertThat(MetaContext.exists()).isFalse();
    }

    @Test
    void resumable_handler_receives_real_checkpoint_transaction_bridge() throws Exception {
        var manager = mock(org.springframework.transaction.PlatformTransactionManager.class);
        var status = mock(org.springframework.transaction.TransactionStatus.class);
        when(manager.getTransaction(org.mockito.ArgumentMatchers.any())).thenReturn(status);
        ReflectionTestUtils.setField(executor, "platformTransactionManager", manager);
        CommandHandlerExtension handler = mock(CommandHandlerExtension.class);
        when(handler.execute(org.mockito.ArgumentMatchers.any())).thenAnswer(inv -> {
            CommandHandlerExtension.CommandContext context = inv.getArgument(0);
            assertThat(context.independentTransactionAccessor()).isNotNull();
            context.independentTransactionAccessor().requiresNew(db -> {
                throw new IllegalStateException("controlled batch failure");
            });
            return Map.of("success", true);
        });
        when(extensionRegistry.getCommandHandler("bom:import_material_library"))
                .thenReturn(Optional.of(handler));
        var input = params("bom:import_material_library");
        input.put("resumeOnRestart", true);
        var mapper = mock(com.auraboot.framework.meta.mapper.AsyncTaskMapper.class);
        when(mapper.lockOwnedExecution(10L,123L,"claim")).thenReturn(10L);
        try (var scope = AsyncTaskExecutionContext.enter(AsyncTaskExecutionContext.require(), () -> false, input, mapper)) {
            org.springframework.transaction.support.TransactionSynchronizationManager.setActualTransactionActive(true);
            try {
                assertThat(executor.execute(input, noop).isSuccess()).isFalse();
            } finally {
                org.springframework.transaction.support.TransactionSynchronizationManager.setActualTransactionActive(false);
            }
        }
        org.mockito.Mockito.verify(mapper).lockOwnedExecution(10L,123L,"claim");
        org.mockito.Mockito.verify(manager).rollback(status);
        org.mockito.Mockito.verify(manager, org.mockito.Mockito.never()).commit(status);
    }

    @Test
    void resumable_handler_cannot_silently_run_without_checkpoint_transactions() throws Exception {
        CommandHandlerExtension handler = mock(CommandHandlerExtension.class);
        when(extensionRegistry.getCommandHandler("bom:import_material_library"))
                .thenReturn(Optional.of(handler));
        var input = params("bom:import_material_library");
        input.put("resumeOnRestart", true);
        assertThat(executor.execute(input, noop).isSuccess()).isFalse();
        org.mockito.Mockito.verify(handler, org.mockito.Mockito.never())
                .execute(org.mockito.ArgumentMatchers.any());
    }

    @Test
    void recovery_restores_persisted_tenant_and_clears_scheduler_thread_identity() throws Exception {
        MetaContext.clear();
        CommandHandlerExtension handler = mock(CommandHandlerExtension.class);
        when(handler.execute(org.mockito.ArgumentMatchers.any())).thenAnswer(inv -> {
            assertThat(MetaContext.getCurrentTenantId()).isEqualTo(123L);
            assertThat(MetaContext.getCurrentUserId()).isEqualTo(45L);
            assertThat(MetaContext.snapshot().memberId()).isEqualTo(67L);
            assertThat(MetaContext.snapshot().roleIds()).containsExactly(89L);
            return Map.of("success", true);
        });
        when(extensionRegistry.getCommandHandler("bom:import_material_library"))
                .thenReturn(Optional.of(handler));
        assertThat(executor.execute(params("bom:import_material_library"), noop).isSuccess()).isTrue();
        assertThat(MetaContext.exists()).isFalse();
        MetaContext.setContext(999L, 777L, "other", "other");
        assertThat(executor.execute(params("bom:import_material_library"), noop).isSuccess()).isTrue();
        assertThat(MetaContext.getCurrentTenantId()).isEqualTo(999L);
        assertThat(MetaContext.getCurrentUserId()).isEqualTo(777L);
    }

    @Test
    void removed_membership_cannot_execute_recovered_task() throws Exception {
        var members = mock(com.auraboot.framework.tenant.service.TenantMemberService.class);
        var authorization = mock(DeferredCommandAuthorization.class);
        when(authorization.authorize(any(), any(), any(), any(), any(), any(), any())).thenAnswer(invocation ->
                new DeferredCommandAuthorization.Decision(null, null, 7L, invocation.getArgument(4), java.util.Map.of()));
        ReflectionTestUtils.setField(executor, "deferredAuthorization", authorization);
        ReflectionTestUtils.setField(executor, "tenantMemberService", members);
        CommandHandlerExtension handler = mock(CommandHandlerExtension.class);
        when(extensionRegistry.getCommandHandler("bom:import_material_library"))
                .thenReturn(Optional.of(handler));
        assertThat(executor.execute(params("bom:import_material_library"), noop).isSuccess()).isFalse();
        org.mockito.Mockito.verify(handler, org.mockito.Mockito.never()).execute(org.mockito.ArgumentMatchers.any());
        assertThat(MetaContext.exists()).isFalse();
    }

    @Test
    void taskTypeIsCommandHandler() {
        assertThat(executor.getTaskType()).isEqualTo("command-handler");
    }

    @Test
    void runsResolvedHandlerAndReturnsResultData() {
        CommandHandlerExtension handler = mock(CommandHandlerExtension.class);
        try {
            when(handler.execute(org.mockito.ArgumentMatchers.any()))
                    .thenReturn(Map.of("success", true, "importedRows", 35924));
        } catch (Exception ignored) {
            // mock stub, never thrown here
        }
        when(extensionRegistry.getCommandHandler(eq("bom:import_material_library")))
                .thenReturn(Optional.of(handler));

        AsyncTaskResult result = executor.execute(params("bom:import_material_library"), noop);

        assertThat(result.isSuccess()).isTrue();
        assertThat(result.getData().get("importedRows").asInt()).isEqualTo(35924);
        assertThat(result.getData().get("success").asBoolean()).isTrue();
    }

    @Test
    void async_handler_receives_follow_up_bridge_and_writes_execution_audit() throws Exception {
        @SuppressWarnings("unchecked")
        ObjectProvider<AsyncTaskServiceImpl> provider = mock(ObjectProvider.class);
        when(provider.getIfAvailable()).thenReturn(mock(AsyncTaskServiceImpl.class));
        ReflectionTestUtils.setField(executor, "asyncTaskServiceProvider", provider);
        CommandEffectExecutor effects = mock(CommandEffectExecutor.class);
        ReflectionTestUtils.setField(executor, "commandEffectExecutor", effects);
        CommandHandlerExtension handler = mock(CommandHandlerExtension.class);
        when(handler.execute(org.mockito.ArgumentMatchers.any())).thenAnswer(inv -> {
            CommandHandlerExtension.CommandContext context = inv.getArgument(0);
            assertThat(context.asyncTaskAccessor()).isNotNull();
            return Map.of("parsed", true);
        });
        when(extensionRegistry.getCommandHandler("bom:import_material_library"))
                .thenReturn(Optional.of(handler));

        assertThat(executor.execute(params("bom:import_material_library"), noop).isSuccess()).isTrue();
        verify(effects).saveAuditLog(eq(123L), eq("bom:import_material_library"),
                org.mockito.ArgumentMatchers.isNull(), eq(45L),
                org.mockito.ArgumentMatchers.argThat(payload -> "01KFILE".equals(payload.get("source_file_id"))),
                eq(Map.of("parsed", true)), eq(true), org.mockito.ArgumentMatchers.isNull(),
                org.mockito.ArgumentMatchers.anyLong(), eq("async_handler"), eq(Map.of()));
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(strings = {"zh-CN", "en-US"})
    void translatesBusinessRejectionWithArgumentsInThePersistedLocale(String locale) throws Exception {
        var translations = mock(com.auraboot.framework.i18n.service.I18nService.class);
        ReflectionTestUtils.setField(executor, "i18nService", translations);
        var rejection = new com.auraboot.framework.plugin.extension.PluginCommandRejectionException(
                com.auraboot.framework.plugin.extension.PluginCommandRejectionException.Code.BUSINESS_RULE_BLOCKED,
                "test.duplicate", "D51GT01067100");
        var handler = mock(CommandHandlerExtension.class);
        when(handler.execute(org.mockito.ArgumentMatchers.any())).thenThrow(rejection);
        when(extensionRegistry.getCommandHandler("bom:import_material_library")).thenReturn(Optional.of(handler));
        String expected = "zh-CN".equals(locale) ? "重复物料编码：D51GT01067100" : "Duplicate material code: D51GT01067100";
        when(translations.getMessage(locale, "test.duplicate", "D51GT01067100")).thenReturn(expected);
        ObjectNode input = params("bom:import_material_library");
        input.put("locale", locale);
        var result = executor.execute(input, noop);
        assertThat(result.isSuccess()).isFalse();
        assertThat(result.isRetryable()).isFalse();
        assertThat(result.getErrorMessage()).isEqualTo(expected).doesNotContain("$i18n:");
        verify(translations).getMessage(locale, "test.duplicate", "D51GT01067100");
    }

    @Test
    void failed_async_handler_writes_failure_audit() throws Exception {
        CommandEffectExecutor effects = mock(CommandEffectExecutor.class);
        ReflectionTestUtils.setField(executor, "commandEffectExecutor", effects);
        CommandHandlerExtension handler = mock(CommandHandlerExtension.class);
        when(handler.execute(org.mockito.ArgumentMatchers.any()))
                .thenThrow(new IllegalStateException("parse failed"));
        when(extensionRegistry.getCommandHandler("bom:import_material_library"))
                .thenReturn(Optional.of(handler));

        assertThat(executor.execute(params("bom:import_material_library"), noop).isSuccess()).isFalse();
        verify(effects).saveAuditLog(eq(123L), eq("bom:import_material_library"),
                org.mockito.ArgumentMatchers.isNull(), eq(45L),
                org.mockito.ArgumentMatchers.anyMap(), eq(Map.of()), eq(false), eq("parse failed"),
                org.mockito.ArgumentMatchers.anyLong(), eq("async_handler"), eq(Map.of()));
    }

    @Test
    void injectsAuthenticatedUserAsServerOwnedPluginSetting() throws Exception {
        var factory = mock(com.auraboot.framework.plugin.extension.AiProviderAccessorFactory.class);
        var accessor = mock(com.auraboot.framework.plugin.extension.AiProviderAccessor.class);
        when(factory.create(123L)).thenReturn(accessor);
        ReflectionTestUtils.setField(executor, "aiProviderAccessorFactory", factory);
        AtomicReference<CommandHandlerExtension.CommandContext> captured = new AtomicReference<>();
        RecordShareAccessor recordShareAccessor = mock(RecordShareAccessor.class);
        ReflectionTestUtils.setField(executor, "recordShareAccessor", recordShareAccessor);
        CommandHandlerExtension handler = mock(CommandHandlerExtension.class);
        when(handler.requiresAiProvider("bom:import_material_library")).thenReturn(true);
        when(handler.execute(org.mockito.ArgumentMatchers.any())).thenAnswer(inv -> {
            captured.set(inv.getArgument(0));
            return Map.of("success", true);
        });
        when(extensionRegistry.getCommandHandler(eq("bom:import_material_library")))
                .thenReturn(Optional.of(handler));

        AsyncTaskResult result = executor.execute(params("bom:import_material_library"), noop);

        assertThat(result.isSuccess()).isTrue();
        assertThat(captured.get().settings()).containsEntry("__currentUser", "45");
        assertThat(captured.get().currentUserPid()).isEqualTo("user-pid-45");
        assertThat(captured.get().recordShareAccessor()).isSameAs(recordShareAccessor);
        assertThat(captured.get().aiProviderAccessor()).isSameAs(accessor);
        verify(factory).create(123L);
        assertThat(captured.get().clientRequestId()).isEqualTo("client-request-async-1");
        assertThat(captured.get().expectedVersion()).isEqualTo(7L);
    }

    @Test
    void installsScopedSecretBridgeDuringAuthenticatedAsyncExecution() throws Exception {
        var configs=mock(com.auraboot.framework.cloudconfig.service.CloudConfigService.class);
        ReflectionTestUtils.setField(executor,"cloudConfigService",configs);
        for(Object optIn:java.util.List.of(true,false,"true")) {
            AtomicReference<CommandHandlerExtension.CommandContext> captured=new AtomicReference<>();
            CommandHandlerExtension handler=mock(CommandHandlerExtension.class);
            when(handler.execute(org.mockito.ArgumentMatchers.any())).thenAnswer(inv->{
                CommandHandlerExtension.CommandContext context=inv.getArgument(0); captured.set(context);
                assertThat(MetaContext.getCurrentTenantId()).isEqualTo(123L);
                assertThat(context.tenantSecretAccessor()!=null).isEqualTo(Boolean.TRUE.equals(optIn));
                return Map.of("success",true);
            });
            when(extensionRegistry.getCommandHandler("bom:import_material_library")).thenReturn(Optional.of(handler));
            var input=params("bom:import_material_library");
            input.set("handlerParams",objectMapper.valueToTree(Map.of("tenantSecretRead",optIn,
                    "tenantSecretServiceTypes",java.util.List.of("integration"),"tenantSecretFields",java.util.List.of("appSecret"))));
            var currentPolicy = Map.<String,Object>of("tenantSecretRead",optIn,
                    "tenantSecretServiceTypes",java.util.List.of("integration"),"tenantSecretFields",java.util.List.of("appSecret"));
            var authorization = mock(DeferredCommandAuthorization.class);
            when(authorization.authorize(any(),any(),any(),any(),any(),any(),any())).thenReturn(
                    new DeferredCommandAuthorization.Decision(null,null,7L,Map.of(),currentPolicy));
            ReflectionTestUtils.setField(executor,"deferredAuthorization",authorization);
            input.set("handlerParams",objectMapper.valueToTree(Map.of("tenantSecretRead",!Boolean.TRUE.equals(optIn))));
            assertThat(executor.execute(input,noop).isSuccess()).isTrue();
            assertThat(captured.get()).isNotNull();
        }
        org.mockito.Mockito.verifyNoInteractions(configs);
    }

    @Test
    void restoresExactCommandWriterIdentityOnlyFromCurrentPermitPlan() throws Exception {
        AtomicReference<String> commandSeen = new AtomicReference<>();
        CommandHandlerExtension handler = mock(CommandHandlerExtension.class);
        when(handler.execute(org.mockito.ArgumentMatchers.any())).thenAnswer(inv -> {
            commandSeen.set(MetaContext.getAuthorizedCommandCode());
            return Map.of("success", true);
        });
        when(extensionRegistry.getCommandHandler(eq("bom:import_material_library")))
                .thenReturn(Optional.of(handler));
        ObjectNode input = params("bom:import_material_library");
        input.put("commandPermitScope", "ALL");
        var authorization = mock(DeferredCommandAuthorization.class);
        when(authorization.authorize(any(),any(),any(),any(),any(),any(),any())).thenReturn(
                new DeferredCommandAuthorization.Decision("current.duty","TARGET",11L,Map.of(),Map.of()));
        ReflectionTestUtils.setField(executor,"deferredAuthorization",authorization);


        AsyncTaskResult result = executor.execute(input, noop);

        assertThat(result.isSuccess()).isTrue();
        assertThat(commandSeen).hasValue("bom:import_material_library");
        assertThat(MetaContext.getAuthorizedCommandCode()).isNull();
    }

    @Test
    void currentDecisionWithoutScopeDoesNotBecomeWriterAuthority() throws Exception {
        AtomicReference<String> commandSeen = new AtomicReference<>("not-run");
        CommandHandlerExtension handler = mock(CommandHandlerExtension.class);
        when(handler.execute(org.mockito.ArgumentMatchers.any())).thenAnswer(inv -> {
            commandSeen.set(MetaContext.getAuthorizedCommandCode());
            return Map.of("success", true);
        });
        when(extensionRegistry.getCommandHandler(eq("bom:import_material_library")))
                .thenReturn(Optional.of(handler));

        AsyncTaskResult result = executor.execute(params("bom:import_material_library"), noop);

        assertThat(result.isSuccess()).isTrue();
        assertThat(commandSeen.get()).isNull();
    }

    @Test
    void persistedPermitPlanWithoutCommandCodeDoesNotTrustHandlerIdentity() throws Exception {
        AtomicReference<String> commandSeen = new AtomicReference<>("not-run");
        CommandHandlerExtension handler = mock(CommandHandlerExtension.class);
        when(handler.execute(org.mockito.ArgumentMatchers.any())).thenAnswer(inv -> {
            commandSeen.set(MetaContext.getAuthorizedCommandCode());
            return Map.of("success", true);
        });
        when(extensionRegistry.getCommandHandler(eq("bom:import_material_library")))
                .thenReturn(Optional.of(handler));
        ObjectNode input = params("bom:import_material_library");
        input.remove("commandCode");
        input.put("commandPermitScope", "ALL");

        AsyncTaskResult result = executor.execute(input, noop);

        assertThat(result.isSuccess()).isFalse();
        assertThat(commandSeen).hasValue("not-run");
    }

    @Test
    void failsWhenHandlerNotRegistered() {
        when(extensionRegistry.getCommandHandler(org.mockito.ArgumentMatchers.anyString()))
                .thenReturn(Optional.empty());

        AsyncTaskResult result = executor.execute(params("bom:missing"), noop);

        assertThat(result.isSuccess()).isFalse();
        assertThat(result.getErrorMessage()).contains("No plugin command handler");
        assertThat(result.isRetryable()).isFalse();
    }

    @Test
    void failsWhenHandlerThrows() {
        CommandHandlerExtension handler = mock(CommandHandlerExtension.class);
        try {
            when(handler.execute(org.mockito.ArgumentMatchers.any()))
                    .thenThrow(new IllegalStateException("source_file_id is required"));
        } catch (Exception ignored) {
            // mock stub
        }
        when(extensionRegistry.getCommandHandler(org.mockito.ArgumentMatchers.anyString()))
                .thenReturn(Optional.of(handler));

        AsyncTaskResult result = executor.execute(params("bom:import_material_library"), noop);

        assertThat(result.isSuccess()).isFalse();
        assertThat(result.getErrorMessage()).contains("source_file_id is required");
        assertThat(result.isRetryable()).isFalse();
        assertThat(DynamicDataQueryScope.isActive()).isFalse();
    }

    @Test
    void marksTypedTransientInfrastructureFailureRetryable() throws Exception {
        CommandHandlerExtension handler = mock(CommandHandlerExtension.class);
        when(handler.execute(org.mockito.ArgumentMatchers.any()))
                .thenThrow(new ConnectException("provider temporarily unreachable"));
        when(extensionRegistry.getCommandHandler(org.mockito.ArgumentMatchers.anyString()))
                .thenReturn(Optional.of(handler));

        AsyncTaskResult result = executor.execute(params("bom:import_material_library"), noop);

        assertThat(result.isSuccess()).isFalse();
        assertThat(result.isRetryable()).isTrue();
    }

    @Test
    @SuppressWarnings("unchecked")
    void injectsProgressReporterThatForwardsToTaskCallback() throws Exception {
        AtomicReference<BiConsumer<Integer, String>> captured = new AtomicReference<>();
        CommandHandlerExtension handler = mock(CommandHandlerExtension.class);
        when(handler.execute(org.mockito.ArgumentMatchers.any())).thenAnswer(inv -> {
            CommandHandlerExtension.CommandContext ctx = inv.getArgument(0);
            Object reporter = ctx.settings().get("__progressReporter");
            captured.set((BiConsumer<Integer, String>) reporter);
            return Map.of("success", true);
        });
        when(extensionRegistry.getCommandHandler(eq("bom:import_material_library")))
                .thenReturn(Optional.of(handler));

        AtomicReference<Integer> reportedPct = new AtomicReference<>();
        AtomicReference<String> reportedMsg = new AtomicReference<>();
        ProgressCallback recording = (pct, msg) -> {
            reportedPct.set(pct);
            reportedMsg.set(msg);
        };

        AsyncTaskResult result = executor.execute(params("bom:import_material_library"), recording);

        assertThat(result.isSuccess()).isTrue();
        assertThat(captured.get())
                .as("plugin settings must carry a __progressReporter BiConsumer")
                .isInstanceOf(BiConsumer.class);

        // Invoking the injected reporter forwards to the task ProgressCallback.
        captured.get().accept(42, "halfway");
        assertThat(reportedPct.get()).isEqualTo(42);
        assertThat(reportedMsg.get()).isEqualTo("halfway");
    }

    @Test
    void runsHandlerInsideDynamicDataQueryScopeAndClosesIt() throws Exception {
        AtomicReference<Boolean> scopeActiveDuringExecute = new AtomicReference<>(false);
        CommandHandlerExtension handler = mock(CommandHandlerExtension.class);
        when(handler.execute(org.mockito.ArgumentMatchers.any())).thenAnswer(inv -> {
            scopeActiveDuringExecute.set(DynamicDataQueryScope.isActive());
            return Map.of("success", true);
        });
        when(extensionRegistry.getCommandHandler(eq("bom:import_material_library")))
                .thenReturn(Optional.of(handler));

        AsyncTaskResult result = executor.execute(params("bom:import_material_library"), noop);

        assertThat(result.isSuccess()).isTrue();
        assertThat(scopeActiveDuringExecute.get()).isTrue();
        assertThat(DynamicDataQueryScope.isActive()).isFalse();
    }

    @Test
    void failsOnMissingHandlerCode() {
        AsyncTaskResult result = executor.execute(params(null), noop);
        assertThat(result.isSuccess()).isFalse();
        assertThat(result.getErrorMessage()).contains("handlerCode");
        assertThat(result.isRetryable()).isFalse();
    }

    @Test void directAndPipelineRejectChangedTargetOrActorBeforeLookup() {
        for (boolean pipeline : new boolean[]{false,true}) {
            var original = params("bom:import_material_library").put("recordPid","target").put("dispatchThroughPipeline",pipeline);
            var mapper = mock(com.auraboot.framework.meta.mapper.AsyncTaskMapper.class);
            try (var scope = AsyncTaskExecutionContext.enter(AsyncTaskExecutionContext.require(), () -> false, original, mapper)) {
                for (var changed : java.util.List.of(original.deepCopy().put("recordPid","other"),
                        original.deepCopy().put("userId",46),original.deepCopy().put("tenantId",124),
                        original.deepCopy().put("commandCode","other"))) {
                    assertThat(executor.execute(changed,noop).isSuccess()).isFalse();
                }
            }
        }
        org.mockito.Mockito.verifyNoInteractions(extensionRegistry);
    }
}
