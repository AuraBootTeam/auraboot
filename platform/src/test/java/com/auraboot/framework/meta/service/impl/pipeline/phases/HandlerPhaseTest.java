package com.auraboot.framework.meta.service.impl.pipeline.phases;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.dto.AsyncTaskDTO;
import com.auraboot.framework.meta.service.CommandTaskSubmission;
import com.auraboot.framework.runtime.RuntimeIdentity;
import com.auraboot.framework.meta.dto.AsyncTaskSubmitRequest;
import com.auraboot.framework.meta.dto.CommandExecuteRequest;
import com.auraboot.framework.meta.dto.DynamicQueryRequest;
import com.auraboot.framework.meta.dto.PaginationResult;
import com.auraboot.framework.meta.entity.BindingRule;
import com.auraboot.framework.meta.entity.CommandDefinition;
import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import com.auraboot.framework.exception.BusinessException;
import com.auraboot.framework.meta.service.CommandHandler;
import com.auraboot.framework.meta.service.DataDomainService;
import com.auraboot.framework.meta.service.DataPermissionEngine;
import com.auraboot.framework.meta.service.impl.AsyncTaskServiceImpl;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.meta.service.MetaModelService;
import com.auraboot.framework.meta.service.impl.pipeline.CommandPipelineContext;
import com.auraboot.framework.meta.service.impl.pipeline.RecordSnapshotReader;
import com.auraboot.framework.file.service.FileService;
import com.auraboot.framework.infrastructure.storage.StorageProvider;
import com.auraboot.framework.plugin.extension.CommandHandlerExtension;
import com.auraboot.framework.plugin.extension.PluginCommandRejectionException;
import com.auraboot.framework.plugin.extension.FileAccessor;
import com.auraboot.framework.plugin.extension.TenantProjectionAccessor;
import com.auraboot.framework.plugin.pf4j.ExtensionRegistry;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.context.ApplicationContext;
import org.springframework.security.access.AccessDeniedException;

import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.concurrent.atomic.AtomicReference;
import java.util.concurrent.atomic.AtomicBoolean;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class HandlerPhaseTest {

    private static final String BUSINESS_COMMAND_CODE = "pr:submit_purchase_order";
    private static final String PLUGIN_HANDLER_CODE = "pr:start_approval_flow";

    @Mock
    private ApplicationContext applicationContext;

    @Mock
    private ExtensionRegistry extensionRegistry;

    @Mock
    private ObjectMapper objectMapper;

    @Mock
    private DynamicDataService dynamicDataService;

    @Mock
    private DynamicDataMapper dynamicDataMapper;

    @Mock
    private MetaModelService metaModelService;

    @Mock
    private RecordSnapshotReader snapshotReader;

    @Mock
    private DataPermissionEngine dataPermissionEngine;

    @Mock
    private DataDomainService dataDomainService;

    @Mock
    private com.auraboot.framework.cloudconfig.service.CloudConfigService cloudConfigService;

    @Mock
    private FileService fileService;

    @Mock
    private StorageProvider storageProvider;

    @Mock
    private AsyncTaskServiceImpl asyncTaskService;

    @Mock
    private org.springframework.transaction.PlatformTransactionManager platformTransactionManager;

    @InjectMocks
    private HandlerPhase phase;

    @BeforeEach
    void setUp() {
        ReflectionTestUtils.setField(phase, "cloudConfigService", cloudConfigService);
        ReflectionTestUtils.setField(phase, "fileService", fileService);
        ReflectionTestUtils.setField(phase, "storageProvider", storageProvider);
        ReflectionTestUtils.setField(phase, "asyncTaskService", asyncTaskService);
        ReflectionTestUtils.setField(phase, "platformTransactionManager", platformTransactionManager);
        // Default: no chained secondaries (the common case). Individual tests override.
        lenient().when(extensionRegistry.getSecondaryCommandHandlers(any())).thenReturn(List.of());
    }

    @AfterEach
    void tearDown() {
        org.springframework.web.context.request.RequestContextHolder.resetRequestAttributes();
        MetaContext.clear();
    }

    @Test
    void handlerOwnedResultsAreResponseOnly() {
        CommandHandler owner = new CommandHandler() {
            @Override public String getHandlerName() { return "owner"; }
            @Override public Map<String,Object> execute(com.auraboot.framework.meta.service.CommandHandlerContext ctx) {
                assertThat(ctx.getClientRequestId()).isEqualTo("operation-1");
                assertThat(ctx.getExpectedVersion()).isEqualTo(3);
                return Map.of("status","draft","row_version",4);
            }
        };
        when(applicationContext.getBean("owner", CommandHandler.class)).thenReturn(owner);
        CommandPipelineContext ctx=buildContext("notice:save","ab_announcement",Map.of("type","update"));
        BindingRule rule=new BindingRule(); rule.setHandlerClass("owner");
        ctx.setRulesByType(Map.of("handler",List.of(rule)));
        ctx.setHandlerOwnedMutation(true);
        ctx.getRequest().setClientRequestId("operation-1");
        ctx.getRequest().setExpectedVersion(3);
        phase.execute(ctx);
        assertThat(ctx.getHandlerResults()).containsEntry("row_version",4).containsEntry("status","draft");
        verify(metaModelService,never()).getModelDefinition("ab_announcement");
        org.mockito.Mockito.verifyNoInteractions(dynamicDataMapper);
    }

    @Test
    void nativeOwnershipAndConcurrencyDenialsKeepTheirHttpSemantics() {
        CommandHandler owner=org.mockito.Mockito.mock(CommandHandler.class);
        when(applicationContext.getBean("owner",CommandHandler.class)).thenReturn(owner);
        for(RuntimeException failure : List.of(new AccessDeniedException("ownership revoked"),
                new com.auraboot.framework.exception.ConflictException("CAS_VERSION_CONFLICT","changed",Map.of()))) {
            org.mockito.Mockito.doThrow(failure).when(owner).execute(any());
            var ctx=buildContext("notice:save","ab_announcement",Map.of("type","update"));
            BindingRule rule=new BindingRule();rule.setHandlerClass("owner");
            ctx.setRulesByType(Map.of("handler",List.of(rule)));
            assertThatThrownBy(()->phase.execute(ctx)).isSameAs(failure);
        }
        org.mockito.Mockito.verifyNoInteractions(dynamicDataMapper);
    }

    @Test
    void dryRunNeverInvokesAnUnmarkedNativeHandler() {
        AtomicBoolean invoked=new AtomicBoolean();
        CommandHandler owner=new CommandHandler() {
            @Override public String getHandlerName(){return "owner";}
            @Override public Map<String,Object> execute(com.auraboot.framework.meta.service.CommandHandlerContext ctx){
                invoked.set(true);return Map.of("status","published");
            }
        };
        when(applicationContext.getBean("owner",CommandHandler.class)).thenReturn(owner);
        var ctx=buildContext("notice:save","ab_announcement",Map.of("type","update"));
        BindingRule rule=new BindingRule();rule.setHandlerClass("owner");
        ctx.setRulesByType(Map.of("handler",List.of(rule)));ctx.getRequest().setDryRun(true);
        phase.execute(ctx);
        assertThat(invoked).isFalse();
        org.mockito.Mockito.verifyNoInteractions(dynamicDataMapper);
    }

    @Test
    void declaredNativeHandlerIdentityResolvesWithoutDependingOnBeanName() {
        CommandHandler owner=new CommandHandler() {
            @Override public String getHandlerName(){return "declaredOwner";}
            @Override public Map<String,Object> execute(com.auraboot.framework.meta.service.CommandHandlerContext ctx){
                return Map.of("recordPid","created-record");
            }
        };
        when(applicationContext.getBean("declaredOwner",CommandHandler.class))
                .thenThrow(new org.springframework.beans.factory.NoSuchBeanDefinitionException("declaredOwner"));
        when(applicationContext.getBeansOfType(CommandHandler.class)).thenReturn(Map.of("actualBean",owner));
        var ctx=buildContext("notice:save","ab_announcement",Map.of("type","update"));
        BindingRule rule=new BindingRule();rule.setHandlerClass("declaredOwner");
        ctx.setRulesByType(Map.of("handler",List.of(rule)));
        phase.execute(ctx);
        assertThat(ctx.getHandlerResults()).containsEntry("recordPid","created-record");
    }

    @Test
    void aQueryWithNoHandlerAnswersAPage() {
        ReflectionTestUtils.setField(phase, "objectMapper", new ObjectMapper());
        var ctx = buildContext("crm:list_accounts", "crm_account", Map.of("type", "query"));
        ctx.getRequest().setTargetRecordId(null);
        ctx.setPayload(new HashMap<>(Map.of("keyword", "north", "pageSize", 5,
                "filters", List.of(Map.of("fieldName", "crm_acc_stage", "operator", "EQ", "value", "won")))));
        when(dynamicDataService.list(eq("crm_account"), any(DynamicQueryRequest.class)))
                .thenReturn(new PaginationResult<>(List.of(Map.of("pid", "a"), Map.of("pid", "b")), 2L, 1, 5));

        phase.execute(ctx);

        ArgumentCaptor<DynamicQueryRequest> read = ArgumentCaptor.forClass(DynamicQueryRequest.class);
        verify(dynamicDataService).list(eq("crm_account"), read.capture());
        assertThat(read.getValue().getPageNum()).isEqualTo(1);
        assertThat(read.getValue().getPageSize()).isEqualTo(5);
        assertThat(read.getValue().getKeyword()).isEqualTo("north");
        assertThat(read.getValue().getConditions()).hasSize(1);
        assertThat(ctx.getHandlerResults()).containsEntry("total", 2L);
        assertThat((List<?>) ctx.getHandlerResults().get("records")).hasSize(2);
        verify(dynamicDataService, never()).getById(any(), any());
        // The page is the response: no result field is looked up for the target record.
        verify(metaModelService, never()).getModelDefinition("crm_account");
        org.mockito.Mockito.verifyNoInteractions(dynamicDataMapper);
    }

    @Test
    void aQueryNamingATargetRecordAnswersThatRecord() {
        var ctx = buildContext("crm:detail_account", "crm_account", Map.of("type", "query"));
        when(dynamicDataService.getById("crm_account", "po-1")).thenReturn(Map.of("pid", "po-1"));

        phase.execute(ctx);

        assertThat(ctx.getHandlerResults()).containsExactly(Map.entry("record", Map.of("pid", "po-1")));
        verify(dynamicDataService, never()).list(any(), any());
        verify(metaModelService, never()).getModelDefinition("crm_account");
        org.mockito.Mockito.verifyNoInteractions(dynamicDataMapper);
    }

    @Test
    void aQueryNamesARecordThroughItsPayloadToo() {
        var ctx = buildContext("crm:detail_account", "crm_account", Map.of("type", "query"));
        ctx.getRequest().setTargetRecordId(null);
        ctx.setPayload(new HashMap<>(Map.of("recordPid", "po-9")));
        when(dynamicDataService.getById("crm_account", "po-9")).thenReturn(Map.of("pid", "po-9"));

        phase.execute(ctx);

        assertThat(ctx.getHandlerResults()).containsExactly(Map.entry("record", Map.of("pid", "po-9")));
        verify(dynamicDataService, never()).list(any(), any());
    }

    @Test
    void aQueryNamingAnAbsentRecordIsNotFound() {
        var ctx = buildContext("crm:detail_account", "crm_account", Map.of("type", "query"));
        when(dynamicDataService.getById("crm_account", "po-1")).thenReturn(null);

        assertThatThrownBy(() -> phase.execute(ctx))
                .isInstanceOf(com.auraboot.framework.meta.exception.MetaRecordNotFoundException.class);
    }

    @Test
    void aQueryRefusesAFilterItCannotReadAndAParameterThatIsNotOne() {
        ReflectionTestUtils.setField(phase, "objectMapper", new ObjectMapper());
        var unreadable = buildContext("crm:list_accounts", "crm_account", Map.of("type", "query"));
        unreadable.getRequest().setTargetRecordId(null);
        unreadable.setPayload(new HashMap<>(Map.of("filters", "not a list")));
        assertThatThrownBy(() -> phase.execute(unreadable))
                .isInstanceOf(BusinessException.class).hasMessageContaining("filters");

        var notAParameter = buildContext("crm:list_accounts", "crm_account", Map.of("type", "query"));
        notAParameter.getRequest().setTargetRecordId(null);
        notAParameter.setPayload(new HashMap<>(Map.of("crm_acc_stage", "won")));
        assertThatThrownBy(() -> phase.execute(notAParameter))
                .isInstanceOf(BusinessException.class).hasMessageContaining("crm_acc_stage");

        verifyNoInteractions(dynamicDataService);
    }

    @Test
    void aQueryWhoseBindingRuleHandlerRanKeepsThatHandlersAnswer() {
        CommandHandler owner = new CommandHandler() {
            @Override public String getHandlerName() { return "accountQuery"; }
            @Override public Map<String,Object> execute(com.auraboot.framework.meta.service.CommandHandlerContext ctx) {
                return Map.of("account", "read by the handler");
            }
        };
        when(applicationContext.getBean("accountQuery", CommandHandler.class)).thenReturn(owner);
        var ctx = buildContext("crm:detail_account", "crm_account", Map.of("type", "query"));
        BindingRule rule = new BindingRule(); rule.setHandlerClass("accountQuery");
        ctx.setRulesByType(Map.of("handler", List.of(rule)));

        phase.execute(ctx);

        assertThat(ctx.getHandlerResults()).containsExactly(Map.entry("account", "read by the handler"));
        verifyNoInteractions(dynamicDataService);
    }

    @Test
    void execute_usesConfiguredPluginHandlerAndPassesHandlerParamsAsSettings() throws Exception {
        var factory = org.mockito.Mockito.mock(com.auraboot.framework.plugin.extension.AiProviderAccessorFactory.class);
        var accessor = org.mockito.Mockito.mock(com.auraboot.framework.plugin.extension.AiProviderAccessor.class);
        when(factory.create(1L)).thenReturn(accessor);
        ReflectionTestUtils.setField(phase, "aiProviderAccessorFactory", factory);
        RecordingPluginHandler handler = new RecordingPluginHandler(PLUGIN_HANDLER_CODE) {
            @Override public boolean requiresAiProvider(String code) { return true; }
        };
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(handler));
        when(metaModelService.getModelDefinition("pr_purchase_order")).thenReturn(Optional.empty());

        CommandPipelineContext ctx = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order", Map.of(
                "type", "state_transition",
                "handler", PLUGIN_HANDLER_CODE,
                "handlerParams", Map.of(
                        "processKey", "po_approval",
                        "amountField", "pr_po_total_amount",
                        "statusField", "pr_po_status"
                )
        ));
        ctx.getRequest().setExpectedVersion(5);

        MetaContext.runWithCommandPermitPlan(
                "SELF", 5L, "pr_purchase_order", "po-1", () -> phase.execute(ctx));

        verify(extensionRegistry).getCommandHandler(PLUGIN_HANDLER_CODE);
        verify(extensionRegistry, never()).getCommandHandler(BUSINESS_COMMAND_CODE);
        assertThat(handler.capturedContext.get()).isNotNull();
        assertThat(handler.capturedContext.get().commandType()).isEqualTo(PLUGIN_HANDLER_CODE);
        assertThat(handler.capturedContext.get().namespace()).isEqualTo("pr");
        assertThat(handler.capturedContext.get().recordId()).isEqualTo("po-1");
        assertThat(handler.capturedContext.get().settings())
                .containsEntry("processKey", "po_approval")
                .containsEntry("amountField", "pr_po_total_amount")
                .containsEntry("statusField", "pr_po_status")
                .containsEntry("__commandCode", BUSINESS_COMMAND_CODE)
                .containsEntry("__handlerCode", PLUGIN_HANDLER_CODE)
                .containsEntry("__currentUser", "2")
                .containsEntry(CommandHandlerExtension.CLIENT_REQUEST_ID_KEY, "client-request-1")
                .containsEntry(CommandHandlerExtension.EXPECTED_VERSION_KEY, 5L)
                .containsKey(CommandHandlerExtension.DATA_ACCESSOR_KEY)
                .containsKey(CommandHandlerExtension.FILE_ACCESSOR_KEY)
                .containsKey(CommandHandlerExtension.INDEPENDENT_TRANSACTION_ACCESSOR_KEY);
        assertThat(handler.capturedContext.get().fileAccessor()).isInstanceOf(FileAccessor.class);
        assertThat(handler.capturedContext.get().aiProviderAccessor()).isSameAs(accessor);
        verify(factory).create(1L);
        assertThat(handler.capturedContext.get().expectedVersion()).isEqualTo(5L);
        assertThat(handler.capturedContext.get().clientRequestId()).isEqualTo("client-request-1");
        assertThat(handler.capturedContext.get().independentTransactionAccessor()).isNotNull();
        assertThat(handler.capturedContext.get().tenantProjectionAccessor()).isNull();
        assertThat(ctx.getHandlerResults()).containsEntry("observedProcessKey", "po_approval");
    }

    @Test
    void execute_exposesTenantProjectionReaderOnlyForExplicitBooleanOptIn() throws Exception {
        RecordingPluginHandler optedIn = new RecordingPluginHandler(PLUGIN_HANDLER_CODE);
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(optedIn));
        when(metaModelService.getModelDefinition("pr_purchase_order")).thenReturn(Optional.empty());

        CommandPipelineContext allowed = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order", Map.of(
                "type", "custom",
                "handler", PLUGIN_HANDLER_CODE,
                "handlerParams", Map.of(TenantProjectionAccessor.OPT_IN_HANDLER_PARAM, true)
        ));

        var history = mock(com.auraboot.framework.meta.mapper.DataChangeLogMapper.class);
        ReflectionTestUtils.setField(phase, "transitionHistory", history);
        when(history.independentTransition(1L, "pr_purchase_order", "po-1", 2L,
                "pr:submit", "state", "draft", "pending")).thenReturn(true);
        phase.execute(allowed);
        var prior = (CommandHandlerExtension.PriorTransition) optedIn.capturedContext.get()
                .settings().get(CommandHandlerExtension.PriorTransition.KEY);
        assertThat(prior.byAnotherActor("pr:submit", "state", "draft", "pending")).isTrue();

        assertThat(optedIn.capturedContext.get().tenantProjectionAccessor()).isNotNull();

        RecordingPluginHandler stringValue = new RecordingPluginHandler(PLUGIN_HANDLER_CODE);
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(stringValue));
        CommandPipelineContext rejected = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order", Map.of(
                "type", "custom",
                "handler", PLUGIN_HANDLER_CODE,
                "handlerParams", Map.of(TenantProjectionAccessor.OPT_IN_HANDLER_PARAM, "true")
        ));

        phase.execute(rejected);

        assertThat(stringValue.capturedContext.get().tenantProjectionAccessor()).isNull();
        assertThat(stringValue.capturedContext.get().settings()).doesNotContainKey(CommandHandlerExtension.PriorTransition.KEY);
    }

    @Test
    void execute_installsCurrencyReaderOnlyFromServerMetadataAndDelegatesBoundRead() {
        MetaContext.setContext(1L,2L,"buyer-pid","Buyer");
        var service=org.mockito.Mockito.mock(com.auraboot.framework.currency.spi.CurrencyConversionSpi.class);
        ReflectionTestUtils.setField(phase,"currencyConversionService",service);
        String currency="01M5DB6RC8P9DKDWT1HKSDCR7R";var date=java.time.LocalDate.of(2026,10,25);
        var expected=new com.auraboot.framework.plugin.extension.DocumentCurrencyAccessor.Snapshot(currency,"CNY",currency,"CNY",java.math.BigDecimal.ONE,date,2,java.math.RoundingMode.HALF_UP);
        when(service.verifyDocumentSourceCurrency(currency,"CNY",java.math.BigDecimal.ONE,date)).thenReturn(expected);
        for(Object optIn:List.of(true,false,"true")) {
            var handler=new RecordingPluginHandler(PLUGIN_HANDLER_CODE);
            when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(handler));
            var context=buildContext(BUSINESS_COMMAND_CODE,"pr_purchase_order",Map.of("type","custom","handler",PLUGIN_HANDLER_CODE,
                    "handlerParams",Map.of("documentCurrencyRead",optIn)));
            context.getPayload().put("documentCurrencyRead",true);
            context.getPayload().put("__documentCurrencyAccessor","forged");
            phase.execute(context);
            var cap=handler.capturedContext.get().documentCurrencyAccessor();
            assertThat(cap!=null).isEqualTo(Boolean.TRUE.equals(optIn));
            if(Boolean.TRUE.equals(optIn))assertThat(cap.verifySourceRate(currency,"CNY",java.math.BigDecimal.ONE,date)).isSameAs(expected);
        }
        verify(service).verifyDocumentSourceCurrency(currency,"CNY",java.math.BigDecimal.ONE,date);org.mockito.Mockito.verifyNoMoreInteractions(service);
    }

    @Test
    void execute_missingCurrencyModuleRejectsBeforeCallingThePlugin() {
        var handler=new RecordingPluginHandler(PLUGIN_HANDLER_CODE);
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(handler));
        var context=buildContext(BUSINESS_COMMAND_CODE,"pr_purchase_order",Map.of("type","custom","handler",PLUGIN_HANDLER_CODE,
                "handlerParams",Map.of("documentCurrencyRead",true)));
        assertThatThrownBy(()->phase.execute(context)).isInstanceOf(BusinessException.class)
                .hasMessage("$i18n:currency.error.document_snapshot_unavailable")
                .hasCauseInstanceOf(com.auraboot.framework.plugin.extension.DocumentCurrencyAccessor.Unavailable.class);
        assertThat(handler.capturedContext.get()).isNull();
    }

    @Test
    void execute_installsTenantSecretOnlyForExplicitServerScope() {
        for (Object optIn : List.of(true, false, "true")) {
            RecordingPluginHandler handler = new RecordingPluginHandler(PLUGIN_HANDLER_CODE);
            when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(handler));
            var context = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order", Map.of(
                    "type", "custom", "handler", PLUGIN_HANDLER_CODE,
                    "handlerParams", Map.of("tenantSecretRead", optIn,
                            "tenantSecretServiceTypes", List.of("integration"), "tenantSecretFields", List.of("appSecret"))));
            context.getPayload().put("tenantSecretRead", true);
            phase.execute(context);
            assertThat(handler.capturedContext.get().tenantSecretAccessor() != null).isEqualTo(Boolean.TRUE.equals(optIn));
        }
        org.mockito.Mockito.verifyNoInteractions(cloudConfigService);
    }

    @Test
    void execute_installsRelatedDeleteOnlyWithTargetAuthorizationAndProjection() throws Exception {
        MetaContext.setContext(1L,2L,"supplier-pid","Supplier");
        RecordingPluginHandler handler = new RecordingPluginHandler(PLUGIN_HANDLER_CODE);
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(handler));
        when(metaModelService.getModelDefinition("pr_purchase_order")).thenReturn(Optional.empty());
        var allowed=buildContext(BUSINESS_COMMAND_CODE,"pr_purchase_order",Map.of("type","custom",
                "handler",PLUGIN_HANDLER_CODE,"handlerParams",Map.of("targetRecordAuthorization","handler",
                        TenantProjectionAccessor.OPT_IN_HANDLER_PARAM,true,"relatedDeleteAuthorization",true)));
        phase.execute(allowed);
        assertThat(handler.capturedContext.get().dataAccessor())
                .isInstanceOf(com.auraboot.framework.plugin.pf4j.RelatedCommandDataAccessor.class);
        handler.capturedContext.set(null);
        var missing=buildContext(BUSINESS_COMMAND_CODE,"pr_purchase_order",Map.of("type","custom",
                "handler",PLUGIN_HANDLER_CODE,"handlerParams",Map.of("relatedDeleteAuthorization",true)));
        assertThatThrownBy(()->phase.execute(missing)).isInstanceOf(org.springframework.security.access.AccessDeniedException.class);
        assertThat(handler.capturedContext.get()).isNull();
    }

    @Test
    void execute_runsChainedSecondaryAfterPrimary_sharingTheSameContext() throws Exception {
        RecordingPluginHandler primary = new RecordingPluginHandler(PLUGIN_HANDLER_CODE);
        RecordingSecondaryHandler secondary = new RecordingSecondaryHandler();
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(primary));
        when(extensionRegistry.getSecondaryCommandHandlers(PLUGIN_HANDLER_CODE))
                .thenReturn(List.of(secondary));
        when(metaModelService.getModelDefinition("pr_purchase_order")).thenReturn(Optional.empty());

        CommandPipelineContext ctx = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order", Map.of(
                "type", "state_transition", "handler", PLUGIN_HANDLER_CODE));

        phase.execute(ctx);

        // both the primary and the chained secondary ran, against the same record/context
        assertThat(primary.capturedContext.get()).isNotNull();
        assertThat(secondary.capturedContext.get()).isNotNull();
        assertThat(secondary.capturedContext.get().recordId()).isEqualTo("po-1");
        assertThat(secondary.capturedContext.get().settings())
                .containsKey(CommandHandlerExtension.DATA_ACCESSOR_KEY);
        // the secondary's result is merged into handlerResults (without clobbering the primary's)
        assertThat(ctx.getHandlerResults())
                .containsEntry("observedCommandType", PLUGIN_HANDLER_CODE) // from the primary
                .containsEntry("secondaryRan", true);                      // from the secondary
    }

    @Test
    void execute_runsPluginHandlersInsideDynamicDataQueryScopeAndClosesIt() throws Exception {
        ScopeRecordingHandler handler = new ScopeRecordingHandler(PLUGIN_HANDLER_CODE);
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(handler));
        when(metaModelService.getModelDefinition("pr_purchase_order")).thenReturn(Optional.empty());

        CommandPipelineContext ctx = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order", Map.of(
                "type", "state_transition", "handler", PLUGIN_HANDLER_CODE));

        phase.execute(ctx);

        assertThat(handler.scopeActiveDuringExecute.get()).isTrue();
        assertThat(com.auraboot.framework.meta.service.impl.DynamicDataQueryScope.isActive()).isFalse();
    }

    @Test
    void execute_chainedSecondaryFailure_propagatesAndAbortsTheCommand() {
        RecordingPluginHandler primary = new RecordingPluginHandler(PLUGIN_HANDLER_CODE);
        CommandHandlerExtension boom = new CommandHandlerExtension() {
            @Override public String getCommandType() { return PLUGIN_HANDLER_CODE; }
            @Override public boolean chainsAfterPrimary() { return true; }
            @Override public Object execute(CommandContext context) {
                throw new IllegalStateException("over credit limit");
            }
        };
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(primary));
        when(extensionRegistry.getSecondaryCommandHandlers(PLUGIN_HANDLER_CODE))
                .thenReturn(List.of(boom));
        // (no metaModelService stub: the secondary throws before result persistence runs)

        CommandPipelineContext ctx = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order", Map.of(
                "type", "state_transition", "handler", PLUGIN_HANDLER_CODE));

        // a failing secondary aborts the whole command (so the transaction rolls back)
        assertThatThrownBy(() -> phase.execute(ctx))
                .hasMessageContaining("over credit limit");
        assertThat(com.auraboot.framework.meta.service.impl.DynamicDataQueryScope.isActive()).isFalse();
    }

    @Test
    void execute_mapsPluginVersionConflictToHttpConflictSemantic() {
        CommandHandlerExtension staleWrite = new CommandHandlerExtension() {
            @Override public String getCommandType() { return PLUGIN_HANDLER_CODE; }
            @Override public Object execute(CommandContext context) {
                throw new IllegalStateException("iot.error.version_conflict:expected=2,actual=3");
            }
        };
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(staleWrite));

        CommandPipelineContext ctx = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order", Map.of(
                "type", "state_transition", "handler", PLUGIN_HANDLER_CODE));

        assertThatThrownBy(() -> phase.execute(ctx))
                .isInstanceOf(com.auraboot.framework.exception.ConflictException.class)
                .hasMessageContaining("iot.error.version_conflict");
        assertThat(com.auraboot.framework.meta.service.impl.DynamicDataQueryScope.isActive()).isFalse();
    }

    @Test
    void execute_preservesRecordVersionConflictFromTheOriginalWriter() {
        var conflict = new com.auraboot.framework.meta.exception.RecordVersionConflictException("Stale record version");
        CommandHandlerExtension staleWrite = new CommandHandlerExtension() {
            @Override public String getCommandType() { return PLUGIN_HANDLER_CODE; }
            @Override public Object execute(CommandContext context) { throw conflict; }
        };
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(staleWrite));
        var context = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order", Map.of(
                "type", "state_transition", "handler", PLUGIN_HANDLER_CODE));
        assertThatThrownBy(() -> phase.execute(context)).isSameAs(conflict);
        assertThat(com.auraboot.framework.meta.service.impl.DynamicDataQueryScope.isActive()).isFalse();
    }

    @Test
    void execute_preservesWrappedSerializationFailureWithoutBusinessErrorLeakage() {
        var conflict = new org.springframework.dao.CannotSerializeTransactionException(
                "private SQL diagnostics", new java.sql.SQLException("private table", "40001"));
        assertWrappedPersistenceFailurePreserved(conflict);
    }

    @Test
    void execute_preservesWrappedPersistenceFailureForSanitizedTransportHandling() {
        assertWrappedPersistenceFailurePreserved(new org.springframework.dao.DataIntegrityViolationException(
                "private constraint and SQL diagnostics"));
    }

    @Test
    void execute_recognizesWrappedSerializationDuringMetadataLookup() {
        var cause = new IllegalStateException("private table", new java.sql.SQLException("private query", "40001"));
        assertSerializationConflict(cause);
    }

    @Test
    void execute_recognizesSerializationBehindAnAbortedTransaction() {
        var original = new java.sql.SQLException("private query", "40001");
        var aborted = new java.sql.SQLException("private table", "25P02", original);
        assertSerializationConflict(new org.springframework.jdbc.UncategorizedSQLException("read", "private SQL", aborted));
    }

    @Test
    void execute_doesNotInferSerializationFromAbortedTransactionAlone() {
        assertWrappedPersistenceFailurePreserved(new org.springframework.jdbc.UncategorizedSQLException(
                "read", "private SQL", new java.sql.SQLException("40001", "25P02")));
    }

    private void assertSerializationConflict(RuntimeException cause) {
        stubHandlerFailure(cause);
        CommandPipelineContext ctx = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order", Map.of(
                "type", "state_transition", "handler", PLUGIN_HANDLER_CODE));
        assertThatThrownBy(() -> phase.execute(ctx))
                .isInstanceOf(org.springframework.dao.CannotSerializeTransactionException.class)
                .hasMessage("Command transaction conflicted")
                .hasRootCauseInstanceOf(java.sql.SQLException.class);
    }

    private void stubHandlerFailure(RuntimeException failure) {
        CommandHandlerExtension rejected = new CommandHandlerExtension() {
            @Override public String getCommandType() { return PLUGIN_HANDLER_CODE; }
            @Override public Object execute(CommandContext context) {
                throw new com.auraboot.framework.meta.exception.MetaServiceException("Update failed: private SQL", failure);
            }
        };
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(rejected));
    }

    private void assertWrappedPersistenceFailurePreserved(org.springframework.dao.DataAccessException failure) {
        stubHandlerFailure(failure);
        CommandPipelineContext ctx = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order", Map.of(
                "type", "state_transition", "handler", PLUGIN_HANDLER_CODE));
        assertThatThrownBy(() -> phase.execute(ctx)).isSameAs(failure);
        assertThat(com.auraboot.framework.meta.service.impl.DynamicDataQueryScope.isActive()).isFalse();
    }

    @Test
    void execute_doesNotInstallRelatedUpdatesWithoutReadableAuthorizedTarget() {
        CommandHandlerExtension rejected = new CommandHandlerExtension() {
            @Override public String getCommandType() { return PLUGIN_HANDLER_CODE; }
            @Override public Object execute(CommandContext context) {
                throw new AssertionError("Handler must not execute without its boundary decision");
            }
        };
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(rejected));
        CommandPipelineContext ctx = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_receipt", Map.of(
                "type", "custom", "handler", PLUGIN_HANDLER_CODE, "handlerParams", Map.of(
                        "tenantProjectionRead", true, "relatedUpdateAuthorization", true)));
        assertThatThrownBy(() -> phase.execute(ctx)).isInstanceOf(AccessDeniedException.class)
                .hasMessage("Related update requires an authorized readable target and projection");
    }

    @Test
    void execute_installsRelatedUpdatesOnlyForAnAuthorizedReadableRoot() {
        MetaContext.setContext(1L,2L,"buyer-pid","Buyer");
        CommandHandlerExtension recording = new CommandHandlerExtension() {
            @Override public String getCommandType() { return PLUGIN_HANDLER_CODE; }
            @Override public Object execute(CommandContext context) {
                assertThat(context.settings().get(CommandHandlerExtension.DATA_ACCESSOR_KEY)).isInstanceOf(com.auraboot.framework.plugin.pf4j.RelatedUpdateCommandDataAccessor.class);
                assertThat(context.tenantProjectionAccessor()).isNotNull();
                return Map.of("success",true);
            }
        };
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(recording));
        CommandPipelineContext ctx = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_receipt", Map.of(
                "type", "custom", "handler", PLUGIN_HANDLER_CODE, "handlerParams", Map.of(
                        "tenantProjectionRead", true, "relatedUpdateAuthorization", true)));
        ctx.setTargetRecordReadable(true);
        ctx.setPermitPlan(new com.auraboot.framework.meta.service.impl.pipeline.CommandPermitPlan(
                com.auraboot.framework.meta.service.impl.pipeline.CommandPermitPlan.Decision.PERMIT,
                null,null,"po-1",com.auraboot.framework.meta.service.impl.pipeline.CommandPermitPlan.ScopeGrade.ALL,0L));
        ctx.setAuthorizationVerdict(com.auraboot.framework.meta.service.impl.pipeline.CommandAuthorizationVerdict.authorized("pr.purchase.manage"));
        phase.execute(ctx);
    }

    @Test
    void execute_combinesExplicitRelatedDeleteAndUpdateWithoutDiscardingEitherBoundary() {
        MetaContext.setContext(1L,2L,"buyer-pid","Buyer");
        var recording=new RecordingPluginHandler(PLUGIN_HANDLER_CODE);
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(recording));
        when(metaModelService.getModelDefinition("pr_purchase_order")).thenReturn(Optional.empty());
        var ctx=buildContext(BUSINESS_COMMAND_CODE,"pr_purchase_order",Map.of("type","custom","handler",PLUGIN_HANDLER_CODE,
                "handlerParams",Map.of("tenantProjectionRead",true,"relatedUpdateAuthorization",true,
                        "relatedDeleteAuthorization",true,"targetRecordAuthorization","handler")));
        ctx.setTargetRecordReadable(true);
        ctx.setPermitPlan(new com.auraboot.framework.meta.service.impl.pipeline.CommandPermitPlan(
                com.auraboot.framework.meta.service.impl.pipeline.CommandPermitPlan.Decision.PERMIT,
                null,null,"po-1",com.auraboot.framework.meta.service.impl.pipeline.CommandPermitPlan.ScopeGrade.ALL,0L));
        ctx.setAuthorizationVerdict(com.auraboot.framework.meta.service.impl.pipeline.CommandAuthorizationVerdict.authorized("pr.purchase.manage"));
        phase.execute(ctx);
        assertThat(recording.capturedContext.get().dataAccessor())
                .isInstanceOf(com.auraboot.framework.plugin.pf4j.RelatedUpdateCommandDataAccessor.class);
    }

    @Test
    void execute_rejectsRelatedUpdateAsyncBeforeSubmittingAnUnscopedTask() {
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(new RecordingPluginHandler(PLUGIN_HANDLER_CODE)));
        CommandPipelineContext ctx = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_receipt", Map.of(
                "type", "custom", "handler", PLUGIN_HANDLER_CODE, "handlerParams", Map.of(
                        "async", true, "relatedUpdateAuthorization", true)));
        assertThatThrownBy(() -> phase.execute(ctx)).isInstanceOf(AccessDeniedException.class)
                .hasMessage("Related updates cannot execute asynchronously");
        org.mockito.Mockito.verifyNoInteractions(asyncTaskService);
    }

    @Test
    void execute_preservesLocalizedPluginBusinessErrorKeyAndCause() {
        PluginCommandRejectionException overQuantity = new PluginCommandRejectionException(
                PluginCommandRejectionException.Code.INVALID_ARGUMENT,
                "inventory.error.putaway_quantity_exceeds_remaining", "D51GT01067100");
        CommandHandlerExtension rejected = new CommandHandlerExtension() {
            @Override public String getCommandType() { return PLUGIN_HANDLER_CODE; }
            @Override public Object execute(CommandContext context) { throw overQuantity; }
        };
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(rejected));
        CommandPipelineContext ctx = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order", Map.of(
                "type", "state_transition", "handler", PLUGIN_HANDLER_CODE));
        assertThatThrownBy(() -> phase.execute(ctx))
                .isInstanceOf(com.auraboot.framework.exception.BusinessException.class)
                .hasMessage("$i18n:inventory.error.putaway_quantity_exceeds_remaining")
                .hasCause(overQuantity)
                .satisfies(error -> assertThat(((BusinessException) error).getI18nArgs()).containsExactly("D51GT01067100"));
        assertThat(com.auraboot.framework.meta.service.impl.DynamicDataQueryScope.isActive()).isFalse();
    }

    @Test
    void execute_preservesExplicitPluginRejectionOverItsPersistenceDiagnosticCause() {
        for (var code : PluginCommandRejectionException.Code.values()) {
            var persistence = new org.springframework.dao.DuplicateKeyException("private database diagnostic",
                    new java.sql.SQLException("private constraint", "23505"));
            var rejection = new PluginCommandRejectionException(code, "source.error.original_conflict");
            rejection.initCause(new IllegalStateException("plugin diagnostic", persistence));
            CommandHandlerExtension handler = new CommandHandlerExtension() {
                @Override public String getCommandType() { return PLUGIN_HANDLER_CODE; }
                @Override public Object execute(CommandContext context) { throw rejection; }
            };
            when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(handler));
            var context = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order",
                    Map.of("type", "custom", "handler", PLUGIN_HANDLER_CODE));
            assertThatThrownBy(() -> phase.execute(context)).isInstanceOf(BusinessException.class)
                    .hasMessage("$i18n:source.error.original_conflict").hasCause(rejection)
                    .satisfies(error -> assertThat(((BusinessException) error).getResponseCode()).isEqualTo(com.auraboot.framework.common.constant.ResponseCode.BadParam));
            assertThat(com.auraboot.framework.meta.service.impl.DynamicDataQueryScope.isActive()).isFalse();
        }
    }

    @Test
    void execute_doesNotReclassifyHostOriginalIoFailureAsInvalidClientInput() {
        var failure = new java.io.UncheckedIOException("Original response failed", new java.io.IOException("private stream diagnostic"));
        CommandHandlerExtension handler = new CommandHandlerExtension() {
            @Override public String getCommandType() { return PLUGIN_HANDLER_CODE; }
            @Override public Object execute(CommandContext context) { throw failure; }
        };
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(handler));
        var context = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order",Map.of("type","custom","handler",PLUGIN_HANDLER_CODE));
        assertThatThrownBy(() -> phase.execute(context)).isSameAs(failure);
    }

    @Test
    void execute_preservesTypedDomainClientRejections() {
        for (org.springframework.http.HttpStatus status : List.of(org.springframework.http.HttpStatus.FORBIDDEN,
                org.springframework.http.HttpStatus.NOT_FOUND, org.springframework.http.HttpStatus.CONFLICT)) {
            var rejection = new org.springframework.web.server.ResponseStatusException(status, "Domain constraint");
            CommandHandlerExtension handler = new CommandHandlerExtension() {
                @Override public String getCommandType() { return PLUGIN_HANDLER_CODE; }
                @Override public Object execute(CommandContext context) { throw rejection; }
            };
            when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(handler));
            var context = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order", Map.of("type", "custom", "handler", PLUGIN_HANDLER_CODE));
            assertThatThrownBy(() -> phase.execute(context)).isSameAs(rejection);
            assertThat(com.auraboot.framework.meta.service.impl.DynamicDataQueryScope.isActive()).isFalse();
        }
    }

    @Test
    void execute_mapsTypedBusinessRuleBlockWithoutMessageClassification() {
        PluginCommandRejectionException blocked = new PluginCommandRejectionException(
                PluginCommandRejectionException.Code.BUSINESS_RULE_BLOCKED,
                "inventory.error.quality_hold.issue");
        CommandHandlerExtension rejected = new CommandHandlerExtension() {
            @Override public String getCommandType() { return PLUGIN_HANDLER_CODE; }
            @Override public Object execute(CommandContext context) { throw blocked; }
        };
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(rejected));
        CommandPipelineContext ctx = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order", Map.of(
                "type", "state_transition", "handler", PLUGIN_HANDLER_CODE));
        assertThatThrownBy(() -> phase.execute(ctx))
                .isInstanceOf(BusinessException.class)
                .hasMessage("$i18n:inventory.error.quality_hold.issue")
                .hasCause(blocked);
    }

    @Test
    void execute_preservesSafeInstalledRequestValidationCause() {
        var invalid=new com.auraboot.framework.plugin.extension.integration.ExternalEventIngressExtension.RequestValidationException(
                List.of(new com.auraboot.framework.plugin.extension.integration.ExternalEventIngressExtension.FieldError(
                        "data.context.accountId","conflict","The account does not match the installed source.")));
        CommandHandlerExtension rejected=new CommandHandlerExtension() {
            @Override public String getCommandType() { return PLUGIN_HANDLER_CODE; }
            @Override public Object execute(CommandContext context) { throw invalid; }
        };
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(rejected));
        var ctx=buildContext(BUSINESS_COMMAND_CODE,"pr_purchase_order",Map.of("type","custom","handler",PLUGIN_HANDLER_CODE));
        assertThatThrownBy(()->phase.execute(ctx)).isInstanceOf(BusinessException.class)
                .hasMessage("Integration business request validation failed").hasCause(invalid);
    }

    @Test
    void execute_doesNotTreatDiagnosticTextAsTypedBusinessRejection() {
        IllegalStateException diagnostic = new IllegalStateException("$i18n:inventory.error.quality_hold.issue");
        CommandHandlerExtension rejected = new CommandHandlerExtension() {
            @Override public String getCommandType() { return PLUGIN_HANDLER_CODE; }
            @Override public Object execute(CommandContext context) { throw diagnostic; }
        };
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(rejected));
        CommandPipelineContext ctx = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order", Map.of(
                "type", "state_transition", "handler", PLUGIN_HANDLER_CODE));
        assertThatThrownBy(() -> phase.execute(ctx))
                .isInstanceOf(BusinessException.class)
                .hasMessage("Plugin handler execution failed: $i18n:inventory.error.quality_hold.issue");
    }

    @Test
    void execute_mapsTransportNeutralSecurityDenialWithoutDiagnosticLeakage() {
        SecurityException denial = new SecurityException("FOREIGN_ORDER_LINE:private-record-id");
        CommandHandlerExtension rejected = new CommandHandlerExtension() {
            @Override public String getCommandType() { return PLUGIN_HANDLER_CODE; }
            @Override public Object execute(CommandContext context) { throw denial; }
        };
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(rejected));
        CommandPipelineContext ctx = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order", Map.of(
                "type", "state_transition", "handler", PLUGIN_HANDLER_CODE));

        assertThatThrownBy(() -> phase.execute(ctx))
                .isInstanceOf(AccessDeniedException.class)
                .hasMessage("Access denied")
                .hasCause(denial);
        assertThat(com.auraboot.framework.meta.service.impl.DynamicDataQueryScope.isActive()).isFalse();
    }

    @Test
    void execute_preservesPluginAccessDeniedSemantic() {
        CommandHandlerExtension denied = new CommandHandlerExtension() {
            @Override public String getCommandType() { return PLUGIN_HANDLER_CODE; }
            @Override public Object execute(CommandContext context) {
                throw new AccessDeniedException("record ownership required");
            }
        };
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(denied));

        CommandPipelineContext ctx = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order", Map.of(
                "type", "state_transition", "handler", PLUGIN_HANDLER_CODE));

        assertThatThrownBy(() -> phase.execute(ctx))
                .isInstanceOf(AccessDeniedException.class)
                .hasMessage("record ownership required");
        assertThat(com.auraboot.framework.meta.service.impl.DynamicDataQueryScope.isActive()).isFalse();
        CommandHandlerExtension codedDenial = new CommandHandlerExtension() {
            @Override public String getCommandType() { return PLUGIN_HANDLER_CODE; }
            @Override public Object execute(CommandContext context) {
                throw new com.auraboot.framework.plugin.extension.DataAccessorException(
                        com.auraboot.framework.plugin.extension.DataAccessErrorCode.PERMISSION_DENIED,
                        new AccessDeniedException("record ownership required"));
            }
        };
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(codedDenial));
        assertThatThrownBy(() -> phase.execute(buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order", Map.of(
                "type", "state_transition", "handler", PLUGIN_HANDLER_CODE))))
                .isInstanceOf(AccessDeniedException.class)
                .hasCauseInstanceOf(com.auraboot.framework.plugin.extension.DataAccessorException.class);
        assertThat(com.auraboot.framework.meta.service.impl.DynamicDataQueryScope.isActive()).isFalse();
    }

    @Test
    void execute_fallsBackToCommandCodeWhenNoConfiguredPluginHandler() throws Exception {
        RecordingPluginHandler handler = new RecordingPluginHandler(BUSINESS_COMMAND_CODE);
        when(extensionRegistry.getCommandHandler(BUSINESS_COMMAND_CODE)).thenReturn(Optional.of(handler));

        CommandPipelineContext ctx = buildContext(BUSINESS_COMMAND_CODE, null, Map.of("type", "custom"));

        phase.execute(ctx);

        verify(extensionRegistry).getCommandHandler(BUSINESS_COMMAND_CODE);
        assertThat(handler.capturedContext.get()).isNotNull();
        assertThat(handler.capturedContext.get().commandType()).isEqualTo(BUSINESS_COMMAND_CODE);
        assertThat(handler.capturedContext.get().settings())
                .containsEntry("__commandCode", BUSINESS_COMMAND_CODE)
                .containsEntry("__handlerCode", BUSINESS_COMMAND_CODE);
    }

    @Test
    void execute_preservesBusinessErrorWithoutLeakingHandlerBeanName() {
        CommandHandler handler = new CommandHandler() {
            @Override
            public String getHandlerName() {
                return "internalSecretHandlerBean";
            }

            @Override
            public Map<String, Object> execute(
                    com.auraboot.framework.meta.service.CommandHandlerContext context) {
                throw new BusinessException("MCP stdio shell executables are forbidden: sh");
            }
        };
        when(applicationContext.getBean("internalSecretHandlerBean", CommandHandler.class))
                .thenReturn(handler);
        BindingRule rule = new BindingRule();
        rule.setHandlerClass("internalSecretHandlerBean");
        CommandPipelineContext ctx =
                buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order", Map.of("type", "custom"));
        ctx.getRulesByType().put("handler", List.of(rule));

        assertThatThrownBy(() -> phase.execute(ctx))
                .isInstanceOf(BusinessException.class)
                .hasMessage("MCP stdio shell executables are forbidden: sh")
                .hasMessageNotContaining("internalSecretHandlerBean");
    }

    @Test
    void clusteredAsyncCommandRequiresApiAndBoundSubmission() throws Exception {
        var runtime = org.mockito.Mockito.mock(com.auraboot.framework.runtime.RuntimeAdmission.class);
        ReflectionTestUtils.setField(phase, "runtime", runtime);
        var handler = new RecordingPluginHandler(PLUGIN_HANDLER_CODE);
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(handler));
        when(objectMapper.valueToTree(any())).thenAnswer(i -> new ObjectMapper().valueToTree(i.getArgument(0)));
        MetaContext.setContext(1L, 2L, "user-pid", "tester");
        var config = Map.<String,Object>of("type", "custom", "handler", PLUGIN_HANDLER_CODE,
                "handlerParams", Map.of("async", true));
        ReflectionTestUtils.setField(phase, "asyncTaskService", null);
        var incarnation = java.util.UUID.randomUUID();
        var api = new RuntimeIdentity(RuntimeIdentity.Topology.CLUSTER, "node", incarnation,
                java.util.Set.of(RuntimeIdentity.Role.API));
        var worker = new RuntimeIdentity(RuntimeIdentity.Topology.CLUSTER, "node", incarnation,
                java.util.Set.of(RuntimeIdentity.Role.WORKER));
        var store = org.mockito.Mockito.mock(com.auraboot.framework.meta.service.IdempotencyService.class);
        when(store.claimScopedIdempotency(any(), any(), any(), any())).thenReturn(null);
        var claims = new IdempotencyPhase(store);
        java.util.function.Supplier<CommandPipelineContext> claimed = () -> {
            var ctx = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order", config);
            claims.execute(ctx);
            return ctx;
        };
        org.assertj.core.api.ThrowableAssert.ThrowingCallable execute = () -> phase.execute(claimed.get());
        when(runtime.identity()).thenReturn(api);
        org.assertj.core.api.Assertions.assertThatThrownBy(execute)
                .hasMessageContaining("Command submission unavailable");
        CommandTaskSubmission submitter = (task, tenant, user) -> {
            assertThat(tenant).isEqualTo(1L);
            assertThat(user).isEqualTo(2L);
            assertThat(task.getInputParams().path("handlerCode").asText()).isEqualTo(PLUGIN_HANDLER_CODE);
            return "BOUND";
        };
        var forbidden = org.mockito.Mockito.mock(CommandTaskSubmission.class);
        ReflectionTestUtils.setField(phase, "commandSubmission", forbidden);
        var unclaimed = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order", config);
        var preview = claimed.get();
        preview.getRequest().setDryRun(true);
        var changed = claimed.get();
        changed.getRequest().setClientRequestId("different");
        var redirected = claimed.get();
        redirected.getRequest().setTargetRecordId("po-2");
        var inline = claimed.get();
        inline.getRulesByType().put("handler", List.of(new BindingRule()));
        var uncached = claimed.get();
        uncached.getExecConfig().put("type", "query");
        uncached.getExecConfig().put("cacheResult", false);
        var workflow = claimed.get();
        workflow.getExecConfig().put("bpmTrigger", Map.of("processKey","test"));
        var webhook = claimed.get();
        webhook.getRulesByType().put("webhook", List.of(new BindingRule()));
        var replay = claimed.get();
        when(store.claimScopedIdempotency(any(), any(), any(), any())).thenReturn(Map.of("taskCode","OLD"));
        claims.execute(replay);
        assertThat(replay.isShortCircuited()).isTrue();
        when(store.claimScopedIdempotency(any(), any(), any(), any())).thenReturn(null);
        for (var invalid : List.of(unclaimed, preview, changed, redirected, inline, uncached, workflow, webhook, replay)) {
            org.assertj.core.api.Assertions.assertThatThrownBy(() -> phase.execute(invalid))
                    .hasMessageContaining("new direct request claim");
        }
        when(extensionRegistry.getSecondaryCommandHandlers(PLUGIN_HANDLER_CODE)).thenReturn(List.of(handler));
        org.assertj.core.api.Assertions.assertThatThrownBy(execute).hasMessageContaining("exactly one primary");
        when(extensionRegistry.getSecondaryCommandHandlers(PLUGIN_HANDLER_CODE)).thenReturn(List.of());
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.empty());
        org.assertj.core.api.Assertions.assertThatThrownBy(execute).hasMessageContaining("exactly one primary");
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(handler));
        org.mockito.Mockito.verifyNoInteractions(forbidden);
        ReflectionTestUtils.setField(phase, "commandSubmission", submitter);
        var context = claimed.get();
        phase.execute(context);
        assertThat(context.getHandlerResults()).containsEntry("taskCode", "BOUND");

        ReflectionTestUtils.setField(phase, "asyncTaskService", asyncTaskService);
        when(runtime.identity()).thenReturn(worker);
        org.assertj.core.api.Assertions.assertThatThrownBy(execute)
                .hasMessageContaining("Command submission unavailable");
        when(runtime.identity()).thenReturn(api);
        ReflectionTestUtils.setField(phase, "commandSubmission", (CommandTaskSubmission) (task, tenant, user) -> " ");
        org.assertj.core.api.Assertions.assertThatThrownBy(execute)
                .hasMessageContaining("Missing command tracking code");
        MetaContext.setContext(1L, 3L, "another-pid", "another");
        org.assertj.core.api.Assertions.assertThatThrownBy(execute)
                .hasMessageContaining("Command submission unavailable");
        org.mockito.Mockito.verifyNoInteractions(asyncTaskService);
        assertThat(handler.capturedContext.get()).isNull();
    }

    @Test
    void execute_dispatchesAsyncWhenHandlerParamsAsyncTrue() throws Exception {
        var targetFiles = org.mockito.Mockito.mock(com.auraboot.framework.plugin.pf4j.CommandTargetFileAccessorFactory.class);
        ReflectionTestUtils.setField(phase, "commandTargetFiles", targetFiles);
        RecordingPluginHandler handler = new RecordingPluginHandler(PLUGIN_HANDLER_CODE);
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(handler));
        AsyncTaskDTO dto = new AsyncTaskDTO();
        dto.setTaskCode("TASK-ASYNC-1");
        when(asyncTaskService.submitTask(any(), eq(1L), eq(2L))).thenReturn(dto);
        when(objectMapper.valueToTree(any())).thenAnswer(invocation ->
                new ObjectMapper().valueToTree(invocation.getArgument(0)));

        CommandPipelineContext ctx = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order", Map.of(
                "type", "custom",
                "handler", PLUGIN_HANDLER_CODE,
                "handlerParams", Map.of("async", true)
        ));
        var localeRequest = new org.springframework.mock.web.MockHttpServletRequest();
        localeRequest.addHeader("X-Locale", "en-US");
        localeRequest.addHeader("Accept-Language", "zh-CN");
        org.springframework.web.context.request.RequestContextHolder.setRequestAttributes(
                new org.springframework.web.context.request.ServletRequestAttributes(localeRequest));
        ReflectionTestUtils.setField(phase, "i18nLocaleResolver",
                new com.auraboot.framework.i18n.util.I18nLocaleResolver());
        ctx.getRequest().setExpectedVersion(6);
        MetaContext.setContext(1L, 2L, "user-pid", "tester");

        MetaContext.runWithCommandPermitPlan(
                "SELF", 6L, "pr_purchase_order", "po-1", () -> phase.execute(ctx));

        // Handler must NOT run inline on the request thread or acquire a target write capability.
        org.mockito.Mockito.verifyNoInteractions(targetFiles);
        assertThat(handler.capturedContext.get()).isNull();
        assertThat(ctx.getHandlerResults())
                .containsEntry("async", true)
                .containsEntry("taskCode", "TASK-ASYNC-1")
                .containsEntry("taskType", "command-handler")
                // The async envelope surfaces the target record pid so a form that
                // submits a model-bound async command can redirect to the new
                // record's detail page instead of falling back to the list route.
                .containsEntry("recordPid", "po-1");
        ArgumentCaptor<AsyncTaskSubmitRequest> taskCaptor =
                ArgumentCaptor.forClass(AsyncTaskSubmitRequest.class);
        verify(asyncTaskService).submitTask(taskCaptor.capture(), eq(1L), eq(2L));
        com.fasterxml.jackson.databind.JsonNode taskInput = taskCaptor.getValue().getInputParams();
        assertThat(taskInput.path("locale").asText()).isEqualTo("en-US");
        org.springframework.web.context.request.RequestContextHolder.resetRequestAttributes();
        assertThat(taskInput.path("commandPermitScope").asText()).isEqualTo("SELF");
        assertThat(taskInput.path("commandExpectedVersion").asLong()).isEqualTo(6L);
        assertThat(taskInput.path("clientRequestId").asText()).isEqualTo("client-request-1");
        assertThat(taskInput.path("currentUserPid").asText()).isEqualTo("user-pid");
    }

    @Test
    void execute_doesNotExposeAServerFilledVersionWhenTheCallerOmittedThePrecondition() throws Exception {
        RecordingPluginHandler handler = new RecordingPluginHandler(PLUGIN_HANDLER_CODE);
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(handler));
        when(metaModelService.getModelDefinition("pr_purchase_order")).thenReturn(Optional.empty());
        CommandPipelineContext ctx = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order", Map.of(
                "type", "custom",
                "handler", PLUGIN_HANDLER_CODE));

        MetaContext.runWithCommandPermitPlan(
                "SELF", 9L, "pr_purchase_order", "po-1", () -> phase.execute(ctx));

        assertThat(handler.capturedContext.get().expectedVersion()).isNull();
        assertThat(handler.capturedContext.get().settings())
                .doesNotContainKey(CommandHandlerExtension.EXPECTED_VERSION_KEY);
    }

    @Test
    void execute_runsInlineUnderDryRunEvenWhenAsyncDeclared() throws Exception {
        RecordingPluginHandler handler = new RecordingPluginHandler(PLUGIN_HANDLER_CODE);
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(handler));

        CommandPipelineContext ctx = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order", Map.of(
                "type", "custom",
                "handler", PLUGIN_HANDLER_CODE,
                "handlerParams", Map.of("async", true)
        ));
        ctx.getRequest().setDryRun(true);

        phase.execute(ctx);

        // Dry-run never goes async — it must stay inside the JDBC rollback envelope.
        verify(asyncTaskService, never()).submitTask(any(), any(), any());
    }

    /**
     * Regression for PB-2: a custom handler that returns a full record map (lifecycle
     * status-transition handlers do exactly this — they return the whole updated row)
     * must persist jsonb host columns via {@code updateWithJsonb}, NOT the plain
     * {@code update} provider. Before the fix, a jsonb column in the handler result
     * (e.g. cr_cj_seed_urls) was bound as varchar → "column is of type jsonb but
     * expression is of type character varying".
     */
    @Test
    void persistHandlerResults_usesJsonbAwareUpdateWhenResultIncludesJsonbColumn() throws Exception {
        RecordingFullRowHandler handler = new RecordingFullRowHandler(BUSINESS_COMMAND_CODE);
        when(extensionRegistry.getCommandHandler(BUSINESS_COMMAND_CODE)).thenReturn(Optional.of(handler));

        String modelCode = "cr_crawl_job";
        String tableName = "mt_cr_crawl_job";

        com.auraboot.framework.meta.dto.FieldDefinition statusField =
                com.auraboot.framework.meta.dto.FieldDefinition.builder()
                        .code("cr_cj_status").columnName("cr_cj_status").dataType("string").build();
        com.auraboot.framework.meta.dto.FieldDefinition seedUrlsField =
                com.auraboot.framework.meta.dto.FieldDefinition.builder()
                        .code("cr_cj_seed_urls").columnName("cr_cj_seed_urls").dataType("array").build(); // jsonb host
        com.auraboot.framework.meta.dto.ModelDefinition model =
                com.auraboot.framework.meta.dto.ModelDefinition.builder()
                        .code(modelCode).tableName(tableName)
                        .fields(java.util.List.of(statusField, seedUrlsField)).build();

        when(metaModelService.getModelDefinition(modelCode)).thenReturn(Optional.of(model));
        when(metaModelService.getTableName(modelCode)).thenReturn(tableName);
        when(dynamicDataMapper.findJsonbColumns(tableName)).thenReturn(java.util.Set.of("cr_cj_seed_urls"));
        // pid → db id lookup
        when(dynamicDataMapper.selectByQuery(any(), any()))
                .thenReturn(java.util.List.of(Map.of("id", 42L)));

        CommandPipelineContext ctx = buildContext(BUSINESS_COMMAND_CODE, modelCode, Map.of("type", "custom"));
        phase.execute(ctx);

        // jsonb-aware path must be taken (cr_cj_seed_urls is jsonb)
        @SuppressWarnings("unchecked")
        ArgumentCaptor<java.util.Set<String>> jsonbCaptor = ArgumentCaptor.forClass(java.util.Set.class);
        verify(dynamicDataMapper).updateWithJsonb(eq(tableName), any(), any(), jsonbCaptor.capture());
        assertThat(jsonbCaptor.getValue()).contains("cr_cj_seed_urls");
        verify(dynamicDataMapper, never()).update(eq(tableName), any(), any());
    }

    @Test
    void persistHandlerResults_neverCopiesReturnedIdentityOntoTargetRecord() throws Exception {
        CommandHandlerExtension handler = new CommandHandlerExtension() {
            @Override
            public String getCommandType() {
                return BUSINESS_COMMAND_CODE;
            }

            @Override
            public Object execute(CommandContext context) {
                return Map.of(
                        "id", 99L,
                        "pid", "successor-pid",
                        "cr_cj_status", "PAUSED");
            }
        };
        when(extensionRegistry.getCommandHandler(BUSINESS_COMMAND_CODE)).thenReturn(Optional.of(handler));

        String modelCode = "cr_crawl_job";
        String tableName = "mt_cr_crawl_job";
        com.auraboot.framework.meta.dto.ModelDefinition model =
                com.auraboot.framework.meta.dto.ModelDefinition.builder()
                        .code(modelCode)
                        .tableName(tableName)
                        .fields(java.util.List.of(
                                com.auraboot.framework.meta.dto.FieldDefinition.builder()
                                        .code("id").columnName("id").dataType("long").build(),
                                com.auraboot.framework.meta.dto.FieldDefinition.builder()
                                        .code("pid").columnName("pid").dataType("string").build(),
                                com.auraboot.framework.meta.dto.FieldDefinition.builder()
                                        .code("cr_cj_status").columnName("cr_cj_status")
                                        .dataType("string").build()))
                        .build();

        when(metaModelService.getModelDefinition(modelCode)).thenReturn(Optional.of(model));
        when(metaModelService.getTableName(modelCode)).thenReturn(tableName);
        when(dynamicDataMapper.findJsonbColumns(tableName)).thenReturn(java.util.Set.of());
        when(dynamicDataMapper.selectByQuery(any(), any()))
                .thenReturn(java.util.List.of(Map.of("id", 42L)));

        phase.execute(buildContext(BUSINESS_COMMAND_CODE, modelCode, Map.of("type", "custom")));

        @SuppressWarnings("unchecked")
        ArgumentCaptor<Map<String, Object>> dataCaptor = ArgumentCaptor.forClass(Map.class);
        verify(dynamicDataMapper).update(eq(tableName), dataCaptor.capture(), any());
        assertThat(dataCaptor.getValue())
                .containsEntry("cr_cj_status", "PAUSED")
                .doesNotContainKeys("id", "pid");
    }

    @Test
    void persistHandlerResults_usesScopedSqlGuardsWhenUserContextExists() throws Exception {
        MetaContext.setContext(1L, 2L, "user-pid", "tester");
        RecordingFullRowHandler handler = new RecordingFullRowHandler(BUSINESS_COMMAND_CODE);
        when(extensionRegistry.getCommandHandler(BUSINESS_COMMAND_CODE)).thenReturn(Optional.of(handler));

        String modelCode = "cr_crawl_job";
        String tableName = "mt_cr_crawl_job";
        com.auraboot.framework.meta.dto.FieldDefinition statusField =
                com.auraboot.framework.meta.dto.FieldDefinition.builder()
                        .code("cr_cj_status").columnName("cr_cj_status").dataType("string").build();
        com.auraboot.framework.meta.dto.FieldDefinition seedUrlsField =
                com.auraboot.framework.meta.dto.FieldDefinition.builder()
                        .code("cr_cj_seed_urls").columnName("cr_cj_seed_urls").dataType("array").build();
        com.auraboot.framework.meta.dto.ModelDefinition model =
                com.auraboot.framework.meta.dto.ModelDefinition.builder()
                        .code(modelCode).tableName(tableName)
                        .fields(java.util.List.of(statusField, seedUrlsField)).build();

        when(metaModelService.getModelDefinition(modelCode)).thenReturn(Optional.of(model));
        when(metaModelService.getTableName(modelCode)).thenReturn(tableName);
        when(dynamicDataMapper.findJsonbColumns(tableName)).thenReturn(java.util.Set.of("cr_cj_seed_urls"));
        when(dynamicDataMapper.selectByQuery(any(), any()))
                .thenReturn(java.util.List.of(Map.of("id", 42L)));
        when(dataPermissionEngine.buildRowFilter(1L, modelCode, 2L))
                .thenReturn("AND created_by = 2");
        when(dataDomainService.buildDomainFilter(modelCode, 2L))
                .thenReturn("AND domain_id = 7");
        when(dynamicDataMapper.updateByQuery(any(), any())).thenReturn(1);

        CommandPipelineContext ctx = buildContext(BUSINESS_COMMAND_CODE, modelCode, Map.of("type", "custom"));
        phase.execute(ctx);

        ArgumentCaptor<String> sqlCaptor = ArgumentCaptor.forClass(String.class);
        @SuppressWarnings("unchecked")
        ArgumentCaptor<Map<String, Object>> paramsCaptor = ArgumentCaptor.forClass(Map.class);
        verify(dynamicDataMapper).updateByQuery(sqlCaptor.capture(), paramsCaptor.capture());
        verify(dynamicDataMapper, never()).update(eq(tableName), any(), any());
        verify(dynamicDataMapper, never()).updateWithJsonb(eq(tableName), any(), any(), any());
        assertThat(sqlCaptor.getValue())
                .contains("UPDATE " + tableName + " SET")
                .containsPattern("cr_cj_seed_urls = #\\{params\\.set\\d+,jdbcType=OTHER,typeHandler=.*JsonbStringTypeHandler}::jsonb")
                .contains("row_version = row_version + 1")
                .contains("WHERE id = #{params.recordId}")
                .contains("tenant_id = #{params.tenantId}")
                .contains("created_by = 2")
                .contains("domain_id = 7");
        assertThat(paramsCaptor.getValue())
                .containsEntry("recordId", 42L)
                .containsEntry("tenantId", 1L)
                .containsValue("[\"https://example.com/\"]");
    }

    @Test
    void persistHandlerResults_rejectsStaleServerVersionWithoutReconsultingDataScope() throws Exception {
        MetaContext.setContext(1L, 2L, "user-pid", "tester");
        RecordingFullRowHandler handler = new RecordingFullRowHandler(BUSINESS_COMMAND_CODE);
        when(extensionRegistry.getCommandHandler(BUSINESS_COMMAND_CODE)).thenReturn(Optional.of(handler));

        String modelCode = "cr_crawl_job";
        String tableName = "mt_cr_crawl_job";
        com.auraboot.framework.meta.dto.ModelDefinition model =
                com.auraboot.framework.meta.dto.ModelDefinition.builder()
                        .code(modelCode)
                        .tableName(tableName)
                        .fields(java.util.List.of(
                                com.auraboot.framework.meta.dto.FieldDefinition.builder()
                                        .code("cr_cj_status").columnName("cr_cj_status")
                                        .dataType("string").build(),
                                com.auraboot.framework.meta.dto.FieldDefinition.builder()
                                        .code("cr_cj_seed_urls").columnName("cr_cj_seed_urls")
                                        .dataType("array").build()))
                        .build();

        when(metaModelService.getModelDefinition(modelCode)).thenReturn(Optional.of(model));
        when(metaModelService.getTableName(modelCode)).thenReturn(tableName);
        when(dynamicDataMapper.findJsonbColumns(tableName)).thenReturn(java.util.Set.of());
        when(dynamicDataMapper.selectByQuery(any(), any()))
                .thenReturn(java.util.List.of(Map.of("id", 42L)));
        when(dynamicDataMapper.updateByQuery(any(), any())).thenReturn(0);

        CommandPipelineContext ctx = buildContext(
                BUSINESS_COMMAND_CODE, modelCode, Map.of("type", "custom"));

        assertThatThrownBy(() -> MetaContext.runWithCommandPermitPlan(
                "SELF", 4L, modelCode, "po-1", () -> phase.execute(ctx)))
                .isInstanceOf(com.auraboot.framework.exception.ConflictException.class)
                .hasMessageContaining("target changed");

        ArgumentCaptor<String> sqlCaptor = ArgumentCaptor.forClass(String.class);
        verify(dynamicDataMapper).updateByQuery(sqlCaptor.capture(), any());
        assertThat(sqlCaptor.getValue())
                .contains("row_version = row_version + 1")
                .contains("row_version = #{params.expectedVersion}")
                .contains("created_by = 2");
        verify(dataPermissionEngine, never()).buildRowFilter(any(), any(), any());
        verify(dataDomainService, never()).buildDomainFilter(any(), any());
    }

    @Test
    void execute_failClosedWhenDeclaredHandlerMissingFromRegistry() {
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.empty());

        CommandPipelineContext ctx = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order", Map.of(
                "type", "custom",
                "handler", PLUGIN_HANDLER_CODE,
                "handlerParams", Map.of("dslPersistence", false)
        ));

        MetaContext.runWithCommandPermitPlan(
                "SELF", 5L, "pr_purchase_order", "po-1", () ->
                        assertThatThrownBy(() -> phase.execute(ctx))
                                .isInstanceOf(IllegalStateException.class)
                                .hasMessageContaining("No plugin command handler registered")
                                .hasMessageContaining(PLUGIN_HANDLER_CODE)
                                .hasMessageContaining(BUSINESS_COMMAND_CODE));
        verify(extensionRegistry).getCommandHandler(PLUGIN_HANDLER_CODE);
    }

    @Test
    void execute_silentSkipRetainedForPurelyDeclarativeCommands() {
        when(extensionRegistry.getCommandHandler(any())).thenReturn(Optional.empty());

        CommandPipelineContext ctx = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order", Map.of(
                "type", "state_transition",
                "statusField", "pr_po_status"
        ));

        MetaContext.runWithCommandPermitPlan(
                "SELF", 5L, "pr_purchase_order", "po-1", () -> phase.execute(ctx));

        verify(extensionRegistry).getCommandHandler(BUSINESS_COMMAND_CODE);
        org.assertj.core.api.Assertions.assertThat(ctx.getHandlerResults()).isEmpty();
    }


    @Test
    void handlerReturnedFieldsRetainParentAndRecordSqlProtection() throws Exception {
        MetaContext.setContext(1L,null,null,"system");
        var handler=new RecordingFullRowHandler(BUSINESS_COMMAND_CODE);
        when(extensionRegistry.getCommandHandler(BUSINESS_COMMAND_CODE)).thenReturn(Optional.of(handler));
        var marker=com.auraboot.framework.meta.dto.FieldDefinition.builder().code("managed").columnName("managed_flag").dataType("boolean").immutable(true).build();
        var reference=new com.auraboot.framework.meta.dto.FieldDefinition.RefTarget();reference.setTargetEntity("parent");reference.setValueField("pid");
        var link=com.auraboot.framework.meta.dto.FieldDefinition.builder().code("order_link").columnName("order_pid").refTarget(reference).build();
        var policy=Map.of("field","managed","commands",Map.of("create",List.of(),"update",List.of("app:save"),"delete",List.of()));
        var model=com.auraboot.framework.meta.dto.ModelDefinition.builder().code("line").tableName("mt_line")
            .fields(List.of(marker,link,com.auraboot.framework.meta.dto.FieldDefinition.builder().code("cr_cj_status").dataType("string").build()))
            .extension(Map.of("recordCommandWriters",policy,"parentModel","parent","parentField","order_link")).build();
        var parent=com.auraboot.framework.meta.dto.ModelDefinition.builder().code("parent").tableName("mt_parent")
            .fields(List.of(marker)).extension(Map.of("recordCommandWriters",policy)).build();
        when(metaModelService.getModelDefinition("line")).thenReturn(Optional.of(model));
        when(metaModelService.getModelDefinition("parent")).thenReturn(Optional.of(parent));
        when(metaModelService.getTableName("line")).thenReturn("mt_line");
        when(dynamicDataMapper.selectByQuery(any(),any())).thenReturn(List.of(Map.of("id",42L)));
        assertThatThrownBy(() -> phase.execute(buildContext(BUSINESS_COMMAND_CODE,"line",Map.of("type","custom"))))
            .isInstanceOf(com.auraboot.framework.exception.ConflictException.class);
        var sql=ArgumentCaptor.forClass(String.class);verify(dynamicDataMapper).updateByQuery(sql.capture(),any());
        assertThat(sql.getValue()).contains("managed_flag IS DISTINCT FROM TRUE","NOT EXISTS",
            "record_writer_parent.pid = mt_line.order_pid","record_writer_parent.tenant_id = mt_line.tenant_id");
        verify(dynamicDataMapper,never()).update(any(),any(),any());
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(strings = {"sync-ai", "async-ai", "sync-knowledge", "async-knowledge"})
    void requiredOptionalAccessorsRejectBeforeAnyHandlerOrAsyncSubmission(String variant) {
        boolean ai = variant.endsWith("ai");
        RecordingPluginHandler handler = new RecordingPluginHandler(PLUGIN_HANDLER_CODE) {
            @Override public boolean requiresAiProvider(String code) { return ai; }
            @Override public boolean requiresKnowledgeBase(String code) { return !ai; }
        };
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(handler));
        var context = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order", Map.of(
                "type", "custom", "handler", PLUGIN_HANDLER_CODE,
                "handlerParams", Map.of("async", variant.startsWith("async"))));
        assertThatThrownBy(() -> phase.execute(context)).isInstanceOf(BusinessException.class)
                .hasMessageContaining("not installed");
        assertThat(handler.capturedContext.get()).isNull();
        verify(asyncTaskService, never()).submitTask(any(), any(), any());
        org.mockito.Mockito.verifyNoInteractions(dynamicDataService, dynamicDataMapper);
    }

    @Test
    void aSecondaryRequirementRejectsBeforeThePrimaryHandlerRuns() {
        var primary = new RecordingPluginHandler(PLUGIN_HANDLER_CODE);
        RecordingPluginHandler secondary = new RecordingPluginHandler(PLUGIN_HANDLER_CODE) {
            @Override public boolean requiresAiProvider(String code) { return true; }
        };
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(primary));
        when(extensionRegistry.getSecondaryCommandHandlers(PLUGIN_HANDLER_CODE)).thenReturn(List.of(secondary));
        var context = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order", Map.of(
                "type", "custom", "handler", PLUGIN_HANDLER_CODE));
        assertThatThrownBy(() -> phase.execute(context)).isInstanceOf(BusinessException.class)
                .hasMessageContaining("not installed");
        assertThat(primary.capturedContext.get()).isNull();
        assertThat(secondary.capturedContext.get()).isNull();
        verify(asyncTaskService, never()).submitTask(any(), any(), any());
    }

    @Test void declaredOwnerIsolationIsEnforcedBeforeAnyHandlerOrAsyncSubmission() {
        RecordingPluginHandler handler = new RecordingPluginHandler(PLUGIN_HANDLER_CODE) {
            @Override public com.auraboot.framework.plugin.extension.BusinessResourceAuthorization.ReadIsolation commandReadIsolation() {
                return com.auraboot.framework.plugin.extension.BusinessResourceAuthorization.ReadIsolation.READ_COMMITTED;
            }
        };
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(handler));
        var guard = mock(com.auraboot.framework.plugin.pf4j.CommandHandlerTransactionGuard.class);
        ReflectionTestUtils.setField(phase, "handlerTransactions", guard);
        doThrow(new org.springframework.security.access.AccessDeniedException("Owner isolation rejected"))
                .when(guard).require(com.auraboot.framework.plugin.extension.BusinessResourceAuthorization.ReadIsolation.READ_COMMITTED);
        var ctx = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order", Map.of("type", "custom", "handler", PLUGIN_HANDLER_CODE));
        assertThatThrownBy(() -> phase.execute(ctx)).isInstanceOf(org.springframework.security.access.AccessDeniedException.class);
        assertThat(handler.capturedContext.get()).isNull();
        verify(asyncTaskService, never()).submitTask(any(), any(), any());
        org.mockito.Mockito.verifyNoInteractions(dynamicDataService, dynamicDataMapper);
    }

    private static final class RecordingBusinessHandler extends RecordingPluginHandler
            implements com.auraboot.framework.plugin.extension.BusinessResourceAuthorization {
        final AtomicReference<CommandContext> seen=new AtomicReference<>();
        java.util.Set<TenantSecretReference> secrets=java.util.Set.of();
        public java.util.Set<TenantSecretReference> businessTenantSecrets(){return secrets;}
        RecordingBusinessHandler(){super(PLUGIN_HANDLER_CODE);}
        public Boundary businessBoundary(){return new Boundary(BUSINESS_COMMAND_CODE,"pr_purchase_order","update",java.util.Set.of("inventory.receipt.confirm"));}
        public java.util.Set<String> businessResourceModels(){return java.util.Set.of("pr_purchase_order");}
        public java.util.Set<String> businessResultFields(){return java.util.Set.of("status");}
        public Grant authorizeResource(TargetAuthorizationContext root,Request request){throw new AssertionError("Factory boundary is mocked by wiring tests");}
        @Override public Object execute(CommandContext context){seen.set(context);return Map.of("status","confirmed","secret_cost",7);}
    }

    @Test void businessHandlersReceiveOnlyTheBoundedAccessorAndProjectTheResult() {
        var handler=new RecordingBusinessHandler();
        var factory=mock(com.auraboot.framework.plugin.pf4j.BusinessCommandDataAccessorFactory.class);
        var scope=mock(com.auraboot.framework.plugin.pf4j.BusinessCommandDataAccessorFactory.Scope.class);
        var accessor=mock(com.auraboot.framework.plugin.extension.DataAccessor.class);
        ReflectionTestUtils.setField(phase,"businessResources",factory);
        var ctx=buildContext(BUSINESS_COMMAND_CODE,"pr_purchase_order",Map.of("type","custom","handler",PLUGIN_HANDLER_CODE,
                "handlerParams",Map.of("targetRecordAuthorization","business","targetRecordAction","update","dslPersistence",false,"tenantProjectionRead",true,
                    "tenantSecretRead",true,"tenantSecretServiceTypes",List.of("integration"),"tenantSecretFields",List.of("definition"))));
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(handler));
        when(factory.open(ctx,handler)).thenReturn(scope);when(scope.accessor()).thenReturn(accessor);
        when(scope.projectResult(any())).thenReturn(Map.of("status","confirmed"));
        phase.execute(ctx);
        assertThat(handler.seen.get().settings().get(CommandHandlerExtension.DATA_ACCESSOR_KEY)).isSameAs(accessor);
        assertThat(handler.seen.get().settings()).doesNotContainKeys(CommandHandlerExtension.TENANT_PROJECTION_ACCESSOR_KEY,
                CommandHandlerExtension.FILE_ACCESSOR_KEY,CommandHandlerExtension.INDEPENDENT_TRANSACTION_ACCESSOR_KEY,
                CommandHandlerExtension.ASYNC_TASK_ACCESSOR_KEY,com.auraboot.framework.plugin.extension.TenantRoleAssignmentAccessor.SETTINGS_KEY,
                com.auraboot.framework.plugin.extension.TenantSecretAccessor.SETTINGS_KEY);
        assertThat(ctx.getHandlerResults()).containsEntry("status","confirmed").doesNotContainKey("secret_cost");
        verify(scope).projectResult(Map.of("status","confirmed","secret_cost",7));verify(scope).close();
    }

    @Test void businessHandlersReceiveTheScopeConstrainedSecretInsteadOfTheUnboundedHostReader() {
        var handler=new RecordingBusinessHandler();
        handler.secrets=java.util.Set.of(new com.auraboot.framework.plugin.extension.BusinessResourceAuthorization.TenantSecretReference("integration","contract","definition"));
        var factory=mock(com.auraboot.framework.plugin.pf4j.BusinessCommandDataAccessorFactory.class);
        var scope=mock(com.auraboot.framework.plugin.pf4j.BusinessCommandDataAccessorFactory.Scope.class);
        var accessor=mock(com.auraboot.framework.plugin.extension.DataAccessor.class);
        var secret=mock(com.auraboot.framework.plugin.extension.TenantSecretAccessor.class);
        ReflectionTestUtils.setField(phase,"businessResources",factory);
        var ctx=buildContext(BUSINESS_COMMAND_CODE,"pr_purchase_order",Map.of("type","custom","handler",PLUGIN_HANDLER_CODE,
            "handlerParams",Map.of("targetRecordAuthorization","business","targetRecordAction","update","dslPersistence",false,
                "tenantSecretRead",true,"tenantSecretServiceTypes",List.of("integration"),"tenantSecretFields",List.of("definition"))));
        ctx.setBusinessTenantSecrets(handler.secrets);
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(handler));
        when(factory.open(ctx,handler)).thenReturn(scope);when(scope.accessor()).thenReturn(accessor);
        when(scope.tenantSecretAccessor(anyMap())).thenAnswer(call->{
            Map<String,Object> settings=call.getArgument(0);
            assertThat(settings.get(com.auraboot.framework.plugin.extension.TenantSecretAccessor.SETTINGS_KEY))
                .isInstanceOf(com.auraboot.framework.plugin.pf4j.TenantSecretAccessorImpl.class).isNotSameAs(secret);return secret;
        });
        when(scope.projectResult(any())).thenReturn(Map.of("status","confirmed"));
        phase.execute(ctx);assertThat(handler.seen.get().tenantSecretAccessor()).isSameAs(secret);
        verify(scope).tenantSecretAccessor(anyMap());verifyNoInteractions(cloudConfigService);
    }

    @Test void businessModeCannotDispatchAnUnconstrainedAsyncTask() {
        var handler=new RecordingBusinessHandler();
        var factory=mock(com.auraboot.framework.plugin.pf4j.BusinessCommandDataAccessorFactory.class);
        ReflectionTestUtils.setField(phase,"businessResources",factory);
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(handler));
        var ctx=buildContext(BUSINESS_COMMAND_CODE,"pr_purchase_order",Map.of("type","custom","handler",PLUGIN_HANDLER_CODE,
                "handlerParams",Map.of("targetRecordAuthorization","business","targetRecordAction","update","dslPersistence",false,"async",true)));
        assertThatThrownBy(()->phase.execute(ctx)).isInstanceOf(AccessDeniedException.class);
        org.mockito.Mockito.verifyNoInteractions(asyncTaskService,factory);assertThat(handler.seen.get()).isNull();
    }

    @Test void businessModeRejectsAHandlerWithoutAResourceOwnerBeforeExecution() {
        var handler=new RecordingPluginHandler(PLUGIN_HANDLER_CODE);
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(handler));
        var ctx=buildContext(BUSINESS_COMMAND_CODE,"pr_purchase_order",Map.of("type","custom","handler",PLUGIN_HANDLER_CODE,
                "handlerParams",Map.of("targetRecordAuthorization","business","targetRecordAction","update","dslPersistence",false)));
        assertThatThrownBy(()->phase.execute(ctx)).isInstanceOf(AccessDeniedException.class);assertThat(handler.capturedContext.get()).isNull();
    }

    private CommandPipelineContext buildContext(String commandCode, String modelCode, Map<String, Object> execConfig) {
        CommandDefinition command = new CommandDefinition();
        command.setCode(commandCode);
        command.setModelCode(modelCode);

        CommandExecuteRequest request = new CommandExecuteRequest();
        request.setPayload(Collections.emptyMap());
        request.setClientRequestId("client-request-1");
        request.setDryRun(false);
        request.setTargetRecordId("po-1");

        return CommandPipelineContext.builder()
                .commandCode(command.getCode())
                .request(request)
                .tenantId(1L)
                .userId(2L)
                .startTime(System.currentTimeMillis())
                .command(command)
                .payload(new HashMap<>())
                .execConfig(new HashMap<>(execConfig))
                .rulesByType(new HashMap<>())
                .fieldMapResults(new HashMap<>())
                .handlerResults(new HashMap<>())
                .build();
    }

    /**
     * Returns a full record map including a jsonb host column, mirroring what
     * lifecycle status-transition handlers return (the whole updated row).
     */
    private static class RecordingFullRowHandler implements CommandHandlerExtension {

        private final String commandType;

        private RecordingFullRowHandler(String commandType) {
            this.commandType = commandType;
        }

        @Override
        public String getCommandType() {
            return commandType;
        }

        @Override
        public Object execute(CommandContext context) {
            Map<String, Object> fullRow = new HashMap<>();
            fullRow.put("cr_cj_status", "PAUSED");
            // A handler may return a structured value instead of a JDBC-ready
            // string. The final scoped SQL binding must serialize it explicitly.
            fullRow.put("cr_cj_seed_urls", java.util.List.of("https://example.com/"));
            return fullRow;
        }
    }

    private static class RecordingPluginHandler implements CommandHandlerExtension {

        private final String commandType;
        private final AtomicReference<CommandContext> capturedContext = new AtomicReference<>();

        private RecordingPluginHandler(String commandType) {
            this.commandType = commandType;
        }

        @Override
        public String getCommandType() {
            return commandType;
        }

        @Override
        public Object execute(CommandContext context) {
            capturedContext.set(context);
            Map<String, Object> result = new HashMap<>();
            if (context.settings().containsKey("processKey")) {
                result.put("observedProcessKey", context.settings().get("processKey"));
            }
            result.put("observedCommandType", context.commandType());
            return result;
        }
    }

    /** A chained secondary that records its context and returns a distinct result key. */
    private static class RecordingSecondaryHandler implements CommandHandlerExtension {

        private final AtomicReference<CommandContext> capturedContext = new AtomicReference<>();

        @Override
        public String getCommandType() {
            return PLUGIN_HANDLER_CODE;
        }

        @Override
        public boolean chainsAfterPrimary() {
            return true;
        }

        @Override
        public Object execute(CommandContext context) {
            capturedContext.set(context);
            Map<String, Object> result = new HashMap<>();
            result.put("secondaryRan", true);
            // attempt to clobber a primary key — the merge is putIfAbsent, so the primary wins
            result.put("observedCommandType", "SECONDARY_SHOULD_NOT_WIN");
            return result;
        }
    }

    private static class ScopeRecordingHandler implements CommandHandlerExtension {

        private final String commandType;
        private final AtomicReference<Boolean> scopeActiveDuringExecute = new AtomicReference<>(false);

        private ScopeRecordingHandler(String commandType) {
            this.commandType = commandType;
        }

        @Override
        public String getCommandType() {
            return commandType;
        }

        @Override
        public Object execute(CommandContext context) {
            scopeActiveDuringExecute.set(
                    com.auraboot.framework.meta.service.impl.DynamicDataQueryScope.isActive());
            return Map.of("scopeObserved", true);
        }
    }
    @Test
    void execute_keepsPersistenceFailureOnTheSanitizedPublicBoundary() throws Exception {
        var failure = new org.springframework.dao.DataAccessResourceFailureException(
                "SELECT * FROM private_pricing_table; tenant_id=private_tenant");
        CommandHandlerExtension rejected = new CommandHandlerExtension() {
            @Override public String getCommandType() { return PLUGIN_HANDLER_CODE; }
            @Override public Object execute(CommandContext context) { throw failure; }
        };
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(rejected));
        CommandPipelineContext ctx = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order", Map.of(
                "type", "state_transition", "handler", PLUGIN_HANDLER_CODE));
        var observed = org.junit.jupiter.api.Assertions.assertThrows(
                org.springframework.dao.DataAccessException.class, () -> phase.execute(ctx));
        assertThat(observed).isSameAs(failure);
        for (String profile : java.util.List.of("dev", "prod")) {
            var handler = new com.auraboot.framework.application.web.handler.GlobalExceptionHandler();
            org.springframework.test.util.ReflectionTestUtils.setField(handler, "activeProfile", profile);
            var response = handler.handleDataAccessException(observed);
            assertThat(response.getStatusCode().value()).isEqualTo(500);
            String body = new com.fasterxml.jackson.databind.ObjectMapper().findAndRegisterModules().writeValueAsString(response.getBody());
            assertThat(body).doesNotContain("SELECT", "private_pricing_table", "private_tenant", "DataAccessResourceFailureException");
        }
        assertThat(com.auraboot.framework.meta.service.impl.DynamicDataQueryScope.isActive()).isFalse();
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(booleans = {false, true})
    void targetFileFactoryFailureDoesNotLeakOrCloseTheCallerQueryScope(boolean outerScope) {
        var factory = org.mockito.Mockito.mock(com.auraboot.framework.plugin.pf4j.CommandTargetFileAccessorFactory.class);
        ReflectionTestUtils.setField(phase, "commandTargetFiles", factory);
        when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE))
                .thenReturn(Optional.of(new RecordingPluginHandler(PLUGIN_HANDLER_CODE)));
        var ctx = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order",
                Map.of("type", "custom", "handler", PLUGIN_HANDLER_CODE));
        var failure = new IllegalStateException("attachment transaction initialization failed");
        when(factory.forCommand(ctx)).thenThrow(failure);
        var callerScope = outerScope ? com.auraboot.framework.meta.service.impl.DynamicDataQueryScope.open() : null;
        try {
            assertThatThrownBy(() -> phase.execute(ctx)).isSameAs(failure);
            assertThat(com.auraboot.framework.meta.service.impl.DynamicDataQueryScope.isActive()).isEqualTo(outerScope);
            if (callerScope != null) callerScope.close();
            assertThat(com.auraboot.framework.meta.service.impl.DynamicDataQueryScope.isActive()).isFalse();
        } finally {
            if (callerScope != null) callerScope.close();
            // Release a deliberately exposed old-implementation leak after the assertions.
            ((ThreadLocal<?>) ReflectionTestUtils.getField(
                    com.auraboot.framework.meta.service.impl.DynamicDataQueryScope.class, "CURRENT")).remove();
        }
    }

    @Test
    void targetFileCapabilityReceivesTrustedPipelineContextAndClosesOnSuccessAndFailure() {
        for (boolean reject : List.of(false, true)) {
            var factory = org.mockito.Mockito.mock(com.auraboot.framework.plugin.pf4j.CommandTargetFileAccessorFactory.class);
            ReflectionTestUtils.setField(phase, "commandTargetFiles", factory);
            var scope = org.mockito.Mockito.mock(com.auraboot.framework.plugin.pf4j.CommandTargetFileAccessorFactory.Scope.class);
            var accessor = org.mockito.Mockito.mock(FileAccessor.class);
            var ctx = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order", Map.of("type","custom","handler",PLUGIN_HANDLER_CODE));
            when(factory.forCommand(ctx)).thenReturn(scope);
            when(scope.accessor()).thenReturn(accessor);
            var handler = new CommandHandlerExtension() {
                @Override public String getCommandType() { return PLUGIN_HANDLER_CODE; }
                @Override public Object execute(CommandContext context) {
                    assertThat(context.fileAccessor()).isSameAs(accessor);
                    context.fileAccessor().appendAndRetainExistingToTarget("upload-pid", "photos");
                    if (reject) throw new IllegalStateException("domain evidence failed");
                    return Map.of();
                }
            };
            when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(handler));
            if (reject) assertThatThrownBy(()->phase.execute(ctx)).hasMessageContaining("domain evidence failed");
            else phase.execute(ctx);
            verify(factory).forCommand(ctx);
            verify(accessor).appendAndRetainExistingToTarget("upload-pid", "photos");
            verify(scope).close();
        }
    }

    @Test
    void sealedContentCapabilityReceivesTheOriginalContextAndClosesBothCapabilities() {
        var factory = mock(com.auraboot.framework.plugin.pf4j.AnnouncementSealedContentAccessorFactory.class);
        ReflectionTestUtils.setField(phase, "sealedContentFactory", factory);
        var files = mock(com.auraboot.framework.plugin.pf4j.CommandTargetFileAccessorFactory.class);
        ReflectionTestUtils.setField(phase, "commandTargetFiles", files);
        for (boolean fail : List.of(false, true)) {
            var ctx = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order",
                    Map.of("type", "custom", "handler", PLUGIN_HANDLER_CODE));
            var scope = mock(com.auraboot.framework.plugin.pf4j.AnnouncementSealedContentAccessorFactory.Scope.class);
            var fileScope = mock(com.auraboot.framework.plugin.pf4j.CommandTargetFileAccessorFactory.Scope.class);
            var accessor = mock(com.auraboot.framework.plugin.extension.AnnouncementSealedContentAccessor.class);
            when(factory.forCommand(ctx)).thenReturn(scope);
            when(files.forCommand(ctx)).thenReturn(fileScope);
            when(scope.accessor()).thenReturn(accessor);
            when(fileScope.accessor()).thenReturn(mock(FileAccessor.class));
            var handler = new CommandHandlerExtension() {
                @Override public String getCommandType() { return PLUGIN_HANDLER_CODE; }
                @Override public Object execute(CommandContext context) {
                    assertThat(context.announcementSealedContentAccessor()).isSameAs(accessor);
                    assertThat(com.auraboot.framework.meta.service.impl.DynamicDataQueryScope.isActive()).isTrue();
                    if (fail) throw new IllegalStateException("sealed consumer failed");
                    return Map.of();
                }
            };
            when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE)).thenReturn(Optional.of(handler));
            if (fail) assertThatThrownBy(() -> phase.execute(ctx)).hasMessageContaining("sealed consumer failed");
            else phase.execute(ctx);
            verify(factory).forCommand(ctx); verify(scope).close(); verify(fileScope).close();
            assertThat(com.auraboot.framework.meta.service.impl.DynamicDataQueryScope.isActive()).isFalse();
        }
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(booleans = {false, true})
    void sealedContentInitializationFailureClosesOwnedScopesAndPreservesTheCaller(boolean outerScope) {
        var factory = mock(com.auraboot.framework.plugin.pf4j.AnnouncementSealedContentAccessorFactory.class);
        ReflectionTestUtils.setField(phase, "sealedContentFactory", factory);
        var files = mock(com.auraboot.framework.plugin.pf4j.CommandTargetFileAccessorFactory.class);
        ReflectionTestUtils.setField(phase, "commandTargetFiles", files);
        for (RuntimeException failure : List.of(new IllegalStateException("sealed initialization failed"),
                new AccessDeniedException("publisher permission revoked"),
                new com.auraboot.framework.exception.ConflictException("CAS_VERSION_CONFLICT", "changed", Map.of()))) {
            var fileScope = mock(com.auraboot.framework.plugin.pf4j.CommandTargetFileAccessorFactory.Scope.class);
            var ctx = buildContext(BUSINESS_COMMAND_CODE, "pr_purchase_order",
                    Map.of("type", "custom", "handler", PLUGIN_HANDLER_CODE));
            when(extensionRegistry.getCommandHandler(PLUGIN_HANDLER_CODE))
                    .thenReturn(Optional.of(new RecordingPluginHandler(PLUGIN_HANDLER_CODE)));
            when(files.forCommand(ctx)).thenReturn(fileScope);
            doThrow(failure).when(factory).forCommand(ctx);
            var callerScope = outerScope
                    ? com.auraboot.framework.meta.service.impl.DynamicDataQueryScope.open() : null;
            try {
                if (failure instanceof IllegalStateException) {
                    assertThatThrownBy(() -> phase.execute(ctx)).isInstanceOf(BusinessException.class)
                            .hasMessageContaining("sealed initialization failed");
                } else {
                    assertThatThrownBy(() -> phase.execute(ctx)).isSameAs(failure);
                }
                verify(fileScope).close();
                assertThat(com.auraboot.framework.meta.service.impl.DynamicDataQueryScope.isActive()).isEqualTo(outerScope);
                if (callerScope != null) callerScope.close();
                assertThat(com.auraboot.framework.meta.service.impl.DynamicDataQueryScope.isActive()).isFalse();
            } finally {
                if (callerScope != null) callerScope.close();
                ((ThreadLocal<?>) ReflectionTestUtils.getField(
                        com.auraboot.framework.meta.service.impl.DynamicDataQueryScope.class, "CURRENT")).remove();
            }
        }
    }

    @Test
    void precedingSpringHandlerCannotGiveANestedCommandItsOwnFileTargetCapability() {
        var source = org.mockito.Mockito.mock(javax.sql.DataSource.class);
        var connection = org.mockito.Mockito.mock(java.sql.Connection.class);
        var sessions = org.mockito.Mockito.mock(org.apache.ibatis.session.SqlSessionFactory.class);
        var config = new org.apache.ibatis.session.Configuration(new org.apache.ibatis.mapping.Environment(
                "test", new org.apache.ibatis.transaction.jdbc.JdbcTransactionFactory(), source));
        lenient().when(sessions.getConfiguration()).thenReturn(config);
        var holder = new org.springframework.jdbc.datasource.ConnectionHolder(connection);
        holder.setSynchronizedWithTransaction(true);
        org.springframework.transaction.support.TransactionSynchronizationManager.initSynchronization();
        org.springframework.transaction.support.TransactionSynchronizationManager.setActualTransactionActive(true);
        org.springframework.transaction.support.TransactionSynchronizationManager.bindResource(source, holder);
        var realFactory = new com.auraboot.framework.plugin.pf4j.CommandTargetFileAccessorFactory(
                fileService, storageProvider, null, null, sessions, metaModelService, dynamicDataService, dynamicDataMapper);
        var nested = buildContext("other:attach", "other", Map.of("type","update"));
        nested.setAuthorizationVerdict(com.auraboot.framework.meta.service.impl.pipeline.CommandAuthorizationVerdict.authorized("other.attach"));
        nested.setPermitPlan(new com.auraboot.framework.meta.service.impl.pipeline.CommandPermitPlan(
                com.auraboot.framework.meta.service.impl.pipeline.CommandPermitPlan.Decision.PERMIT, null, null, null,
                com.auraboot.framework.meta.service.impl.pipeline.CommandPermitPlan.ScopeGrade.TARGET, 1L));
        nested.setTargetRecordReadable(true);
        var seen = new java.util.concurrent.atomic.AtomicBoolean();
        CommandHandler prelude = new CommandHandler() {
            @Override public String getHandlerName() { return "prelude"; }
            @Override public Map<String,Object> execute(com.auraboot.framework.meta.service.CommandHandlerContext ignored) {
                assertThat(MetaContext.isRootAuthorizedCommand()).isTrue();
                MetaContext.runWithCommandPermitPlan("TARGET",1L,"other","other-pid",()->
                        MetaContext.runWithAuthorizedCommandCode("other:attach",()->{
                            try(var scope = realFactory.forCommand(nested)) { assertThat(scope).isNull(); }
                            seen.set(true);
                        }));
                return Map.of();
            }
        };
        when(applicationContext.getBean("prelude",CommandHandler.class)).thenReturn(prelude);
        var root = buildContext(BUSINESS_COMMAND_CODE,"pr_purchase_order",Map.of("type","update"));
        BindingRule rule = new BindingRule(); rule.setHandlerClass("prelude");
        root.setRulesByType(Map.of("handler",List.of(rule))); root.setHandlerOwnedMutation(true);
        MetaContext.setContext(1L,2L,"actor","actor"); MetaContext.setMemberId(3L);
        try {
            MetaContext.runWithCommandPermitPlan("TARGET",1L,"pr_purchase_order","po-1",()->
                    MetaContext.runWithAuthorizedCommandCode(BUSINESS_COMMAND_CODE,()->phase.execute(root)));
            assertThat(seen).isTrue();
        } finally {
            org.springframework.transaction.support.TransactionSynchronizationManager.unbindResourceIfPossible(source);
            org.springframework.transaction.support.TransactionSynchronizationManager.clear();
        }
    }

}
