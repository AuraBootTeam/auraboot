package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.dto.AggregateQueryRequest;
import com.auraboot.framework.meta.dto.AggregateQueryResponse;
import com.auraboot.framework.meta.dto.MetricConfig;
import com.auraboot.framework.meta.entity.NamedQuery;
import com.auraboot.framework.meta.entity.NamedQueryPolicy;
import com.auraboot.framework.meta.entity.NamedQueryField;
import com.auraboot.framework.meta.exception.MetaServiceException;
import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import com.auraboot.framework.meta.mapper.NamedQueryFieldMapper;
import com.auraboot.framework.meta.mapper.NamedQueryMapper;
import com.auraboot.framework.meta.service.DataDomainService;
import com.auraboot.framework.meta.service.DataPermissionEngine;
import com.auraboot.framework.meta.service.MetaModelService;
import com.auraboot.framework.permission.engine.PermissionEvaluator;
import org.junit.jupiter.api.AfterEach;
import com.auraboot.framework.semantic.service.SemanticQueryService;
import com.auraboot.framework.userattribute.service.UserAttributeService;
import org.springframework.beans.factory.ObjectProvider;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.mockito.Mockito.never;

@ExtendWith(MockitoExtension.class)
class AggregateQueryServiceImplDataScopeTest {

    private static final Long TENANT_ID = 10L;
    private static final Long USER_ID = 20L;
    private static final Long MEMBER_ID = 30L;
    private static final String MODEL_CODE = "phase_one_model";

    @Mock private DynamicDataMapper dynamicDataMapper;
    @Mock private NamedQueryMapper namedQueryMapper;
    @Mock private NamedQueryFieldMapper namedQueryFieldMapper;
    @Mock private MetaModelService metaModelService;
    @Mock private DataPermissionEngine dataPermissionEngine;
    @Mock private DataDomainService dataDomainService;
    @Mock private PermissionEvaluator permissionEvaluator;
    @Mock private NamedQueryFieldProtection fieldProtection;
    @Mock private com.auraboot.framework.application.release.ApplicationRuntimeDefinitionCatalog releaseCatalog;

    @InjectMocks
    private AggregateQueryServiceImpl service;

    @BeforeEach
    void setUp() {
        org.mockito.Mockito.lenient().when(permissionEvaluator.canAction(
                org.mockito.ArgumentMatchers.anyLong(), org.mockito.ArgumentMatchers.anyString(),
                org.mockito.ArgumentMatchers.eq("read"))).thenReturn(true);
        org.mockito.Mockito.lenient().when(fieldProtection.rewrite(org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.anyString())).thenAnswer(invocation -> invocation.getArgument(1));
        org.springframework.test.util.ReflectionTestUtils.setField(service, "fieldProtection", fieldProtection);
        org.mockito.Mockito.lenient().when(fieldProtection.prepare(org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.anyList(), org.mockito.ArgumentMatchers.eq("list")))
                .thenReturn(new NamedQueryFieldProtection.Plan(com.fasterxml.jackson.databind.node.JsonNodeFactory.instance.objectNode(), List.of(), Map.of()));
        org.mockito.Mockito.lenient().when(fieldProtection.apply(org.mockito.ArgumentMatchers.any(), org.mockito.ArgumentMatchers.anyList()))
                .thenAnswer(invocation -> invocation.getArgument(1));
        MetaContext.setContext(TENANT_ID, USER_ID, "user-pid", "tester");
        MetaContext.setMemberId(MEMBER_ID);
    }

    @AfterEach
    void tearDown() {
        MetaContext.clear();
    }

    @Test
    void missingSourceReadIsDeniedBeforeMetadataOrSql() {
        when(permissionEvaluator.canAction(MEMBER_ID, MODEL_CODE, "read")).thenReturn(false);
        assertThatThrownBy(() -> service.execute(countRequest()))
                .isInstanceOf(org.springframework.security.access.AccessDeniedException.class)
                .hasMessageContaining("permissionCode: model." + MODEL_CODE + ".read");
        org.mockito.Mockito.verifyNoInteractions(metaModelService, dynamicDataMapper,
                dataPermissionEngine, dataDomainService);
    }

    @Test
    void anonymousAggregateIsDeniedWithoutPermissionLookupOrSql() {
        MetaContext.clear();
        assertThatThrownBy(() -> service.execute(countRequest()))
                .isInstanceOf(org.springframework.security.access.AccessDeniedException.class);
        org.mockito.Mockito.verifyNoInteractions(permissionEvaluator, metaModelService,
                dynamicDataMapper, dataPermissionEngine, dataDomainService);
    }

    @Test
    void sourcePermissionIsRecheckedAfterRevocation() {
        when(metaModelService.getTableName(MODEL_CODE)).thenReturn("mt_phase_one_model");
        when(dataPermissionEngine.buildRowFilter(TENANT_ID, MODEL_CODE, USER_ID)).thenReturn("AND created_by = 20");
        when(dataDomainService.buildDomainFilter(MODEL_CODE, USER_ID)).thenReturn("");
        when(dynamicDataMapper.selectByQuery(anyString(), anyMap())).thenReturn(List.of(Map.of("total", 1L)));
        service.execute(countRequest());
        when(permissionEvaluator.canAction(MEMBER_ID, MODEL_CODE, "read")).thenReturn(false);
        assertThatThrownBy(() -> service.execute(countRequest()))
                .isInstanceOf(org.springframework.security.access.AccessDeniedException.class);
        verify(dynamicDataMapper, org.mockito.Mockito.times(1)).selectByQuery(anyString(), anyMap());
    }

    @Test
    void currentUserIdentityIsUsedWhenMemberIdentityIsAbsent() {
        MetaContext.setMemberId(null);
        when(metaModelService.getTableName(MODEL_CODE)).thenReturn("mt_phase_one_model");
        when(dataPermissionEngine.buildRowFilter(TENANT_ID, MODEL_CODE, USER_ID)).thenReturn("");
        when(dataDomainService.buildDomainFilter(MODEL_CODE, USER_ID)).thenReturn("");
        when(dynamicDataMapper.selectByQuery(anyString(), anyMap())).thenReturn(List.of(Map.of("total", 1L)));
        service.execute(countRequest());
        verify(permissionEvaluator).canAction(USER_ID, MODEL_CODE, "read");
    }

    @ParameterizedTest
    @ValueSource(strings = {"phase_one_model:read", "phase_one_model.read", "model.phase_one_model.read"})
    void canonicalEvaluatorPreservesRegisteredReadPermissionAliases(String permissionCode) {
        var grants = org.mockito.Mockito.mock(com.auraboot.framework.permission.service.UserPermissionService.class);
        when(grants.hasPermission(org.mockito.ArgumentMatchers.eq(USER_ID), anyString()))
                .thenAnswer(invocation -> permissionCode.equals(invocation.getArgument(1, String.class)));
        var roles = new com.auraboot.framework.permission.engine.evaluator.RolePermissionEvaluator(grants);
        var evaluator = new com.auraboot.framework.permission.engine.impl.PermissionEvaluatorImpl(
                roles, null, null, null, null, null);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "permissionEvaluator", evaluator);
        when(metaModelService.getTableName(MODEL_CODE)).thenReturn("mt_phase_one_model");
        when(dataPermissionEngine.buildRowFilter(TENANT_ID, MODEL_CODE, USER_ID)).thenReturn("AND created_by = 20");
        when(dataDomainService.buildDomainFilter(MODEL_CODE, USER_ID)).thenReturn("");
        when(dynamicDataMapper.selectByQuery(anyString(), anyMap())).thenReturn(List.of(Map.of("total", 1L)));
        assertThat(service.execute(countRequest()).getRows()).hasSize(1);
        verify(grants).hasPermission(USER_ID, permissionCode);
        ArgumentCaptor<String> sql = ArgumentCaptor.forClass(String.class);
        verify(dynamicDataMapper).selectByQuery(sql.capture(), anyMap());
        assertThat(sql.getValue()).contains("created_by = 20");
    }

    @Test
    @DisplayName("dynamic chart aggregate must include DataScope row filter")
    void dynamicAggregate_appliesDataScopeRowFilter() {
        when(metaModelService.getTableName(MODEL_CODE)).thenReturn("mt_phase_one_model");
        when(dataPermissionEngine.buildRowFilter(TENANT_ID, MODEL_CODE, USER_ID))
                .thenReturn("AND created_by = 20");
        when(dataDomainService.buildDomainFilter(MODEL_CODE, USER_ID)).thenReturn("");
        when(dynamicDataMapper.selectByQuery(anyString(), anyMap()))
                .thenReturn(List.of(Map.of("total", 1L)));

        AggregateQueryResponse response = service.execute(countRequest());

        assertThat(response.getRows()).hasSize(1);
        ArgumentCaptor<String> sqlCaptor = ArgumentCaptor.forClass(String.class);
        verify(dynamicDataMapper).selectByQuery(sqlCaptor.capture(), anyMap());
        assertThat(sqlCaptor.getValue()).contains("created_by = 20");
        verify(dataPermissionEngine).buildRowFilter(TENANT_ID, MODEL_CODE, USER_ID);
        verify(permissionEvaluator).canAction(MEMBER_ID, MODEL_CODE, "read");
    }

    @Test
    @DisplayName("dynamic chart aggregate fails closed when DataScope evaluation fails")
    void dynamicAggregate_failsClosedWhenDataScopeFails() {
        when(metaModelService.getTableName(MODEL_CODE)).thenReturn("mt_phase_one_model");
        when(dataPermissionEngine.buildRowFilter(TENANT_ID, MODEL_CODE, USER_ID))
                .thenThrow(new RuntimeException("scope unavailable"));

        assertThatThrownBy(() -> service.execute(countRequest()))
                .isInstanceOf(MetaServiceException.class)
                .hasMessageContaining("Data permission evaluation failed");
    }

    @Test
    @DisplayName("all scope keeps dynamic aggregates tenant-aware instead of bypassing tenant isolation")
    void dynamicAggregate_allScopeUsesTenantAwareMapper() {
        when(metaModelService.getTableName(MODEL_CODE)).thenReturn("mt_phase_one_model");
        when(dataPermissionEngine.buildRowFilter(TENANT_ID, MODEL_CODE, USER_ID)).thenReturn("");
        when(dataDomainService.buildDomainFilter(MODEL_CODE, USER_ID)).thenReturn("");
        when(dynamicDataMapper.selectByQuery(anyString(), anyMap()))
                .thenReturn(List.of(Map.of("total", 2L)));

        AggregateQueryResponse response = service.execute(countRequest());

        assertThat(response.getRows()).hasSize(1);
        verify(dynamicDataMapper).selectByQuery(anyString(), anyMap());
        verify(dynamicDataMapper, never()).selectByQueryWithoutTenant(anyString(), anyMap());
    }

    @Test
    @DisplayName("named query chart aggregate must include declared DataScope row filter")
    void namedQueryAggregate_appliesDeclaredDataScopeRowFilter() {
        NamedQuery query = namedQuery();
        when(namedQueryMapper.findByCode("phase_one_summary")).thenReturn(query);
        when(namedQueryFieldMapper.selectList(any())).thenReturn(List.of(
                new NamedQueryField(TENANT_ID, "phase_one_summary", "pid", "pid", "string")
        ));
        when(dataPermissionEngine.buildRowFilter(TENANT_ID, MODEL_CODE, "read", USER_ID))
                .thenReturn("AND created_by = 20");
        when(dynamicDataMapper.selectByQueryWithoutTenant(anyString(), anyMap()))
                .thenReturn(List.of(Map.of("total", 1L)));

        AggregateQueryResponse response = service.execute(namedQueryCountRequest());

        assertThat(response.getRows()).hasSize(1);
        ArgumentCaptor<String> sqlCaptor = ArgumentCaptor.forClass(String.class);
        verify(dynamicDataMapper).selectByQueryWithoutTenant(sqlCaptor.capture(), anyMap());
        assertThat(sqlCaptor.getValue()).contains("created_by = 20");
        verify(dataPermissionEngine).buildRowFilter(TENANT_ID, MODEL_CODE, "read", USER_ID);
        org.mockito.Mockito.verifyNoInteractions(permissionEvaluator);
    }

    @Test
    @DisplayName("semantic-routed chart query fails closed when the semantic stack is absent")
    void semanticRouted_withoutAdapter_failsClosed() {
        AggregateQueryRequest request = countRequest();
        request.setSemanticModelCode("crm");
        // @InjectMocks leaves the optional semanticAggregateAdapter unset — the
        // request must be rejected, never silently downgraded to a raw aggregate.
        assertThatThrownBy(() -> service.execute(request))
                .isInstanceOf(MetaServiceException.class)
                .hasMessageContaining("SEMANTIC_ADAPTER_UNAVAILABLE");
        org.mockito.Mockito.verifyNoInteractions(permissionEvaluator);
        verify(dynamicDataMapper, never()).selectByQuery(anyString(), anyMap());
        verify(dynamicDataMapper, never()).selectByQueryWithoutTenant(anyString(), anyMap());
    }

    @Test
    @DisplayName("named query with rowScope=require_row_filter fails closed without an evaluated row filter")
    void namedQueryAggregate_requireRowFilterWithoutScope_failsClosed() {
        NamedQuery query = namedQuery();
        query.setResourceCode(null);
        query.setActionCode(null);
        NamedQueryPolicy policy = new NamedQueryPolicy();
        policy.setRowScope(NamedQueryPolicy.ROW_SCOPE_REQUIRE_ROW_FILTER);
        query.setPolicy(policy);
        when(namedQueryMapper.findByCode("phase_one_summary")).thenReturn(query);
        when(namedQueryFieldMapper.selectList(any())).thenReturn(List.of(
                new NamedQueryField(TENANT_ID, "phase_one_summary", "pid", "pid", "string")
        ));

        assertThatThrownBy(() -> service.execute(namedQueryCountRequest()))
                .isInstanceOf(MetaServiceException.class)
                .hasMessageContaining("NAMED_QUERY_ROW_SCOPE_REQUIRED");
        verify(dynamicDataMapper, never()).selectByQueryWithoutTenant(anyString(), anyMap());
        verify(dynamicDataMapper, never()).selectByQuery(anyString(), anyMap());
    }

    @Test
    @SuppressWarnings("unchecked")
    void semanticRouted_missingSemanticService_cannotFallBackToRaw() {
        ObjectProvider<SemanticQueryService> queries =
                org.mockito.Mockito.mock(ObjectProvider.class);
        ObjectProvider<UserAttributeService> attributes =
                org.mockito.Mockito.mock(ObjectProvider.class);
        SemanticAggregateAdapter missing = new SemanticAggregateAdapter(queries, attributes);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "semanticAggregateAdapter", missing);
        AggregateQueryRequest request = countRequest();
        request.setSemanticModelCode("crm");
        assertThatThrownBy(() -> service.execute(request))
                .isInstanceOf(IllegalStateException.class).hasMessageContaining("not on the classpath");
        verify(dynamicDataMapper, never()).selectByQuery(anyString(), anyMap());
        verify(dynamicDataMapper, never()).selectByQueryWithoutTenant(anyString(), anyMap());
    }

    private AggregateQueryRequest countRequest() {
        MetricConfig metric = new MetricConfig();
        metric.setField("pid");
        metric.setAggregation("count");
        metric.setAlias("total");

        AggregateQueryRequest request = new AggregateQueryRequest();
        request.setModelCode(MODEL_CODE);
        request.setMetrics(List.of(metric));
        return request;
    }

    @Test
    void transactionalAggregateKeepsRequiredReferenceAuthorizationInOneReadSnapshot() throws Exception {
        var snapshots = org.mockito.Mockito.mock(com.auraboot.framework.permission.service.impl.PermissionSnapshotCache.class);
        when(snapshots.withFreshReads(any())).thenAnswer(call -> ((java.util.function.Supplier<?>) call.getArgument(0)).get());
        var authorization = new com.auraboot.framework.permission.service.BusinessCommandRecordAuthorization(
                snapshots, null, null, null, null, null, new com.fasterxml.jackson.databind.ObjectMapper(), null);
        var fields = new NativeRecordFieldAuthorization(null, null, null, authorization);
        when(metaModelService.getTableName(MODEL_CODE)).thenReturn("mt_phase_one_model");
        when(dataPermissionEngine.buildRowFilter(TENANT_ID, MODEL_CODE, USER_ID)).thenAnswer(call ->
                fields.withConfigurationSnapshot(MODEL_CODE, () -> "AND created_by = 20"));
        when(dataDomainService.buildDomainFilter(MODEL_CODE, USER_ID)).thenReturn("");
        when(dynamicDataMapper.selectByQuery(anyString(), anyMap())).thenAnswer(call -> {
            assertThat(org.springframework.transaction.support.TransactionSynchronizationManager.isCurrentTransactionReadOnly()).isTrue();
            return authorization.withReadProjectionSnapshot(() -> List.of(Map.of("total", 5L)));
        });
        var connection = org.mockito.Mockito.mock(java.sql.Connection.class);
        when(connection.getAutoCommit()).thenReturn(true);
        when(connection.getTransactionIsolation()).thenReturn(java.sql.Connection.TRANSACTION_READ_COMMITTED);
        var source = org.mockito.Mockito.mock(javax.sql.DataSource.class);
        when(source.getConnection()).thenReturn(connection);
        var transactions = new org.springframework.jdbc.datasource.DataSourceTransactionManager(source);
        var interceptor = new org.springframework.transaction.interceptor.TransactionInterceptor(transactions,
                new org.springframework.transaction.annotation.AnnotationTransactionAttributeSource());
        var factory = new org.springframework.aop.framework.ProxyFactory(service);
        factory.addAdvice(interceptor);
        var proxy = (com.auraboot.framework.meta.service.AggregateQueryService) factory.getProxy();

        assertThat(proxy.execute(countRequest()).getRows()).containsExactly(Map.of("total", 5L));
        ArgumentCaptor<String> sql = ArgumentCaptor.forClass(String.class);
        verify(dynamicDataMapper).selectByQuery(sql.capture(), anyMap());
        assertThat(sql.getValue()).contains("created_by = 20");
        verify(connection).commit();
        assertThat(org.springframework.transaction.support.TransactionSynchronizationManager.isActualTransactionActive()).isFalse();
    }

    @Test
    void boundReleaseAggregateUsesItsWhitelistAndRetainsDataScope() {
        org.springframework.test.util.ReflectionTestUtils.setField(service, "applicationRuntimeDefinitionCatalog", releaseCatalog);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "applicationRuntimePrimaryEnabled", true);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "defaultApplicationCode", "aura-edu");
        when(releaseCatalog.findNamedQuery(TENANT_ID, "aura-edu", "phase_one_summary"))
                .thenReturn(java.util.Optional.of(new com.auraboot.framework.application.release.ApplicationRuntimeDefinitionCatalog.BoundNamedQuery(
                        namedQuery(), List.of(new NamedQueryField(TENANT_ID, "phase_one_summary", "pid", "pid", "string")))));
        when(dataPermissionEngine.buildRowFilter(TENANT_ID, MODEL_CODE, "read", USER_ID)).thenReturn("AND created_by = 20");
        when(dynamicDataMapper.selectByQueryWithoutTenant(anyString(), anyMap())).thenReturn(List.of(Map.of("total", 3L)));

        assertThat(service.execute(namedQueryCountRequest()).getRows()).containsExactly(Map.of("total", 3L));
        ArgumentCaptor<String> sql = ArgumentCaptor.forClass(String.class);
        verify(dynamicDataMapper).selectByQueryWithoutTenant(sql.capture(), anyMap());
        assertThat(sql.getValue()).contains("created_by = 20");
        org.mockito.Mockito.verifyNoInteractions(namedQueryMapper, namedQueryFieldMapper);
    }

    @Test
    void boundReleaseAggregateRejectsFieldsOutsideItsWhitelistBeforeSql() {
        org.springframework.test.util.ReflectionTestUtils.setField(service, "applicationRuntimeDefinitionCatalog", releaseCatalog);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "applicationRuntimePrimaryEnabled", true);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "defaultApplicationCode", "aura-edu");
        when(releaseCatalog.findNamedQuery(TENANT_ID, "aura-edu", "phase_one_summary"))
                .thenReturn(java.util.Optional.of(new com.auraboot.framework.application.release.ApplicationRuntimeDefinitionCatalog.BoundNamedQuery(
                        namedQuery(), List.of(new NamedQueryField(TENANT_ID, "phase_one_summary", "pid", "pid", "string")))));
        AggregateQueryRequest request = namedQueryCountRequest();
        request.setDimensions(List.of("private_phone"));
        assertThatThrownBy(() -> service.execute(request)).hasMessageContaining("Dimension field not in whitelist: private_phone");
        org.mockito.Mockito.verifyNoInteractions(namedQueryMapper, namedQueryFieldMapper, dynamicDataMapper);
    }

    private AggregateQueryRequest namedQueryCountRequest() {
        AggregateQueryRequest request = countRequest();
        request.setType("namedQuery");
        request.setModelCode(null);
        request.setQueryCode("phase_one_summary");
        return request;
    }

    @Test
    void namedQueryChartInjectsAuthenticatedPublicUserPid() {
        assertNamedQueryIdentityParameters(Map.of());
    }

    @Test
    void namedQueryChartOverridesCallerSuppliedIdentityParameters() {
        assertNamedQueryIdentityParameters(Map.of(
                "currentUserPid", "another-user", "currentUserId", "999", "tenantId", 999L));
    }

    private void assertNamedQueryIdentityParameters(Map<String, Object> callerParameters) {
        when(namedQueryMapper.findByCode("phase_one_summary")).thenReturn(namedQuery());
        when(namedQueryFieldMapper.selectList(any())).thenReturn(List.of(
                new NamedQueryField(TENANT_ID, "phase_one_summary", "pid", "pid", "string")));
        when(dataPermissionEngine.buildRowFilter(TENANT_ID, MODEL_CODE, "read", USER_ID))
                .thenReturn("");
        when(dynamicDataMapper.selectByQueryWithoutTenant(anyString(), anyMap()))
                .thenReturn(List.of(Map.of("total", 1L)));
        AggregateQueryRequest request = namedQueryCountRequest();
        request.setParameters(callerParameters);

        assertThat(service.execute(request).getRows()).hasSize(1);

        ArgumentCaptor<Map<String, Object>> parameters = ArgumentCaptor.forClass(Map.class);
        verify(dynamicDataMapper).selectByQueryWithoutTenant(anyString(), parameters.capture());
        assertThat(parameters.getValue()).containsEntry("currentUserPid", "user-pid")
                .containsEntry("currentUserId", USER_ID.toString())
                .containsEntry("tenantId", TENANT_ID);
    }

    private NamedQuery namedQuery() {
        NamedQuery query = new NamedQuery();
        query.setTenantId(TENANT_ID);
        query.setCode("phase_one_summary");
        query.setTitle("Phase One Summary");
        query.setFromSql("mt_phase_one_model WHERE tenant_id = #{params.tenantId}");
        query.setStatus("draft");
        query.setResourceCode(MODEL_CODE);
        query.setActionCode("read");
        return query;
    }
    @Test
    void semanticSourceDoesNotRequireAnUnrelatedDynamicModel() {
        AggregateQueryRequest request = new AggregateQueryRequest();
        request.setSemanticModelCode("revenue");
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> service.execute(request))
                .hasMessageContaining("Semantic query service is unavailable");
        org.mockito.Mockito.verifyNoInteractions(dynamicDataMapper, namedQueryMapper);
    }

    @Test
    void semanticMetricsReachGovernedAdapterWithoutRawAggregationValidation() {
        AggregateQueryRequest request = new AggregateQueryRequest();
        request.setSemanticModelCode("revenue");
        MetricConfig metric = new MetricConfig();
        metric.setField("revenue.order_count");
        metric.setAggregation("none");
        request.setMetrics(List.of(metric));
        request.setDimensions(List.of("revenue.order_day__month"));
        SemanticAggregateAdapter adapter = org.mockito.Mockito.mock(SemanticAggregateAdapter.class);
        org.springframework.test.util.ReflectionTestUtils.setField(service, "semanticAggregateAdapter", adapter);
        AggregateQueryResponse expected = new AggregateQueryResponse();
        when(adapter.execute(request)).thenReturn(expected);

        assertThat(service.execute(request)).isSameAs(expected);
        verify(adapter).execute(request);
        org.mockito.Mockito.verifyNoInteractions(dynamicDataMapper, namedQueryMapper, metaModelService);
    }

    @Test
    void semanticMetricWithoutAdapterStillFailsClosed() {
        AggregateQueryRequest request = new AggregateQueryRequest();
        request.setSemanticModelCode("revenue");
        MetricConfig metric = new MetricConfig();
        metric.setField("order_count");
        metric.setAggregation("none");
        request.setMetrics(List.of(metric));
        assertThatThrownBy(() -> service.execute(request))
                .hasMessageContaining("SEMANTIC_ADAPTER_UNAVAILABLE");
        org.mockito.Mockito.verifyNoInteractions(dynamicDataMapper, namedQueryMapper);
    }

    @Test
    void invalidSemanticSourceCannotReachAnExecutor() {
        AggregateQueryRequest request = new AggregateQueryRequest();
        request.setSemanticModelCode("invalid;source");
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> service.execute(request))
                .hasMessage("Invalid semantic model code format");
        org.mockito.Mockito.verifyNoInteractions(dynamicDataMapper, namedQueryMapper);
    }
    @Test void authoritativeRootAggregateStillRequiresTheAdditionalMemberPredicate() {
        when(metaModelService.getTableName(MODEL_CODE)).thenReturn("mt_phase_one_model");
        when(dataPermissionEngine.buildRequiredReadFilter(TENANT_ID,MODEL_CODE,USER_ID)).thenReturn("AND pid IN ('allowed-root')");
        when(dynamicDataMapper.selectByQuery(anyString(),anyMap())).thenAnswer(call->{
            assertThat((String)call.getArgument(0)).contains("pid IN ('allowed-root')");return List.of(Map.of("total",1L)); });
        MetaContext.runWithCommandPermitScope("ALL",()->assertThat(service.execute(countRequest()).getRows()).hasSize(1));
        verify(dataPermissionEngine,never()).buildRowFilter(TENANT_ID,MODEL_CODE,USER_ID);
        org.mockito.Mockito.verifyNoInteractions(dataDomainService);
    }
}
