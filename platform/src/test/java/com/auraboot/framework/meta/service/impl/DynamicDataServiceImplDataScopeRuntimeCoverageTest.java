package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.event.context.ThreadContextScopes;
import com.auraboot.framework.file.service.FileService;
import com.auraboot.framework.meta.ddl.TableMetadataService;
import com.auraboot.framework.meta.dto.ActionExecutionResult;
import com.auraboot.framework.meta.dto.DynamicQueryRequest;
import com.auraboot.framework.meta.dto.DynamicBatchResponse;
import com.auraboot.framework.meta.dto.FieldDefinition;
import com.auraboot.framework.meta.dto.ModelDefinition;
import com.auraboot.framework.meta.dto.QueryValidationResult;
import com.auraboot.framework.meta.dto.RelationDefinition;
import com.auraboot.framework.meta.exception.MetaServiceException;
import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import com.auraboot.framework.meta.mapper.MetaModelMapper;
import com.auraboot.framework.meta.service.ChangeTracker;
import com.auraboot.framework.meta.service.DataDomainService;
import com.auraboot.framework.meta.service.DataPermissionEngine;
import com.auraboot.framework.meta.service.FieldMaskService;
import com.auraboot.framework.meta.service.MetaModelService;
import com.auraboot.framework.meta.service.NamedQueryService;
import com.auraboot.framework.meta.service.QueryBuilderService;
import com.auraboot.framework.meta.service.SchemaManagementService;
import com.auraboot.framework.meta.service.SecureSqlRewriter;
import com.auraboot.framework.meta.service.TypeSystemManager;
import com.auraboot.framework.meta.service.ValidationService;
import com.auraboot.framework.meta.service.VirtualFieldEngine;
import com.auraboot.framework.meta.service.executor.ExecutorRegistry;
import com.auraboot.framework.permission.engine.model.EvaluationStep;
import com.auraboot.framework.permission.engine.model.EvaluationVerdict;
import com.auraboot.framework.permission.engine.model.FieldPermissionSet;
import com.auraboot.framework.permission.engine.model.PermissionResult;
import com.auraboot.framework.permission.service.FieldPermissionService;
import com.auraboot.framework.permission.service.PermissionFacade;
import com.auraboot.framework.user.mapper.UserMapper;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.Spy;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.context.ApplicationContext;
import org.springframework.security.access.AccessDeniedException;

import java.util.List;
import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyList;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.ArgumentMatchers.anySet;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.atLeastOnce;
import static org.mockito.Mockito.lenient;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class DynamicDataServiceImplDataScopeRuntimeCoverageTest {

    private static final Long TENANT_ID = 10L;
    private static final Long USER_ID = 20L;
    private static final Long MEMBER_ID = 30L;
    private static final String MODEL_CODE = "phase_one_model";
    private static final String RECORD_ID = "record-1";

    @Mock private MetaModelService metadataService;
    @Mock private QueryBuilderService queryBuilderService;
    @Mock private ValidationService validationService;
    @Mock private NamedQueryService namedQueryService;
    @Mock private SecureSqlRewriter secureSqlRewriter;
    @Mock private TypeSystemManager typeSystemManager;
    @Mock private DynamicDataMapper dynamicDataMapper;
    @Mock private SchemaManagementService schemaManagementService;
    @Mock private TableMetadataService tableMetadataService;
    @Mock private ObjectMapper objectMapper;
    @Mock private VirtualFieldEngine virtualFieldEngine;
    @Mock private ChangeTracker changeTracker;
    @Mock private UserMapper userMapper;
    @Mock private FileService fileService;
    @Mock private DataPermissionEngine dataPermissionEngine;
    @Mock private FieldMaskService fieldMaskService;
    @Mock private DataDomainService dataDomainService;
    @Mock private MetaModelMapper metaModelMapper;
    @Mock private ApplicationContext applicationContext;
    @Mock private PayloadTemporalNormalizer payloadTemporalNormalizer;
    @Mock private FieldPermissionService fieldPermissionService;
    @Mock private ExecutorRegistry executorRegistry;
    @Mock private QueryBuilderService.QueryBuilder queryBuilder;

    @Spy private ThreadContextScopes threadContexts = new ThreadContextScopes(List.of());

    @org.mockito.Mock private NativeReadFieldProjection nativeReadFields;
    @org.junit.jupiter.api.BeforeEach
    void stubIndependentNativeFieldBoundary() {
        org.mockito.Mockito.lenient().when(applicationContext.getBean(NativeRecordFieldAuthorization.class))
                .thenReturn(org.mockito.Mockito.mock(NativeRecordFieldAuthorization.class));
        org.mockito.Mockito.lenient().when(nativeReadFields.readWithinSnapshot(org.mockito.ArgumentMatchers.anyString(),
                org.mockito.ArgumentMatchers.any())).thenAnswer(call -> ((java.util.function.Supplier<?>) call.getArgument(1)).get());
        org.mockito.Mockito.lenient().when(nativeReadFields.project(org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.anyList())).thenAnswer(call -> call.getArgument(1));
        org.mockito.Mockito.lenient().when(nativeReadFields.publicWriteResult(org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.anyMap(), org.mockito.ArgumentMatchers.any()))
                .thenAnswer(call -> call.getArgument(1));
    }

    @InjectMocks
    private DynamicDataServiceImpl service;

    @Mock private PermissionFacade permissionFacade;

    @BeforeEach
    void setUp() {
        MetaContext.setContext(TENANT_ID, USER_ID, "user-pid", "tester");
        MetaContext.setMemberId(MEMBER_ID);
        // getById runs the Rule Center record gate before the legacy DataScope gate.
        // These tests are about the DataScope gate, so let the Rule Center one pass —
        // without this the facade is an unstubbed bean lookup (null) and every case
        // dies with "Permission facade unavailable" before reaching what it asserts.
        lenient().when(applicationContext.getBean(PermissionFacade.class)).thenReturn(permissionFacade);
        lenient().when(permissionFacade.canOperate(anyLong(), anyString(), eq("read"), anyMap()))
                .thenReturn(PermissionResult.allow(List.of(
                        new EvaluationStep("RolePermission", EvaluationVerdict.ALLOW, "rbac ok"))));
    }

    @AfterEach
    void tearDown() {
        MetaContext.clear();
    }

    @Test
    @DisplayName("list reuses scoped filters for data and count queries within one request")
    void list_reusesScopedFiltersForDataAndCount() {
        ModelDefinition model = physicalModel(MODEL_CODE, "mt_phase_one_model");
        wireModel(model);
        QueryBuilderService.QueryBuilder dataBuilder = mock(QueryBuilderService.QueryBuilder.class);
        QueryBuilderService.QueryBuilder countBuilder = mock(QueryBuilderService.QueryBuilder.class);
        wireListBuilder(dataBuilder, "SELECT * FROM mt_phase_one_model");
        wireListBuilder(countBuilder, "SELECT * FROM mt_phase_one_model");
        when(queryBuilderService.buildConditionQuery(eq(model), anyList()))
                .thenReturn(dataBuilder, countBuilder);
        when(queryBuilderService.buildPaginationQuery(eq(dataBuilder), any())).thenReturn(dataBuilder);
        when(queryBuilderService.validateQuery(dataBuilder)).thenReturn(QueryValidationResult.valid());
        when(secureSqlRewriter.rewriteForCount("SELECT * FROM mt_phase_one_model"))
                .thenReturn("SELECT count(*) FROM mt_phase_one_model");
        when(dynamicDataMapper.selectByQuery(eq("SELECT * FROM mt_phase_one_model"), anyMap()))
                .thenReturn(List.of(Map.of("pid", RECORD_ID, "created_by", USER_ID)));
        when(dynamicDataMapper.countByQuery(eq("SELECT count(*) FROM mt_phase_one_model"), anyMap()))
                .thenReturn(1L);
        when(dataPermissionEngine.buildRowFilter(TENANT_ID, MODEL_CODE, USER_ID))
                .thenReturn("AND created_by = 20");
        when(dataDomainService.buildDomainFilter(MODEL_CODE, USER_ID)).thenReturn("AND domain_id = 7");
        when(dataPermissionEngine.getFieldMaskRules(TENANT_ID, MODEL_CODE, USER_ID)).thenReturn(List.of());
        when(fieldMaskService.applyMaskingForList(eq(MODEL_CODE), anyList(), eq(USER_ID)))
                .thenAnswer(invocation -> invocation.getArgument(1));
        when(fieldPermissionService.getFieldPermissions(MEMBER_ID, MODEL_CODE))
                .thenReturn(FieldPermissionSet.allAllowed(java.util.Set.of("pid")));

        service.list(MODEL_CODE, DynamicQueryRequest.builder().countMode(DynamicQueryRequest.CountMode.exact)
                .pageNum(1)
                .pageSize(1) // A full page must still execute the scoped count.
                .conditions(List.of())
                .build());

        verify(dataPermissionEngine, times(1)).buildRowFilter(TENANT_ID, MODEL_CODE, USER_ID);
        verify(dataDomainService, times(1)).buildDomainFilter(MODEL_CODE, USER_ID);
        verify(dataBuilder).addRawCondition("AND created_by = 20");
        verify(countBuilder).addRawCondition("AND created_by = 20");
        verify(dataBuilder).addRawCondition("AND domain_id = 7");
        verify(countBuilder).addRawCondition("AND domain_id = 7");
    }

    @Test
    @DisplayName("list reuses permission and domain filters across one command query scope")
    void list_reusesScopedFiltersAcrossCommandQueryScope() {
        ModelDefinition model = physicalModel(MODEL_CODE, "mt_phase_one_model");
        wireModel(model);
        QueryBuilderService.QueryBuilder firstDataBuilder = mock(QueryBuilderService.QueryBuilder.class);
        QueryBuilderService.QueryBuilder firstCountBuilder = mock(QueryBuilderService.QueryBuilder.class);
        QueryBuilderService.QueryBuilder secondDataBuilder = mock(QueryBuilderService.QueryBuilder.class);
        QueryBuilderService.QueryBuilder secondCountBuilder = mock(QueryBuilderService.QueryBuilder.class);
        wireListBuilder(firstDataBuilder, "SELECT * FROM mt_phase_one_model");
        wireListBuilder(firstCountBuilder, "SELECT * FROM mt_phase_one_model");
        wireListBuilder(secondDataBuilder, "SELECT * FROM mt_phase_one_model");
        wireListBuilder(secondCountBuilder, "SELECT * FROM mt_phase_one_model");
        when(queryBuilderService.buildConditionQuery(eq(model), anyList()))
                .thenReturn(firstDataBuilder, firstCountBuilder, secondDataBuilder, secondCountBuilder);
        when(queryBuilderService.buildPaginationQuery(eq(firstDataBuilder), any())).thenReturn(firstDataBuilder);
        when(queryBuilderService.buildPaginationQuery(eq(secondDataBuilder), any())).thenReturn(secondDataBuilder);
        when(queryBuilderService.validateQuery(firstDataBuilder)).thenReturn(QueryValidationResult.valid());
        when(queryBuilderService.validateQuery(secondDataBuilder)).thenReturn(QueryValidationResult.valid());
        when(secureSqlRewriter.rewriteForCount("SELECT * FROM mt_phase_one_model"))
                .thenReturn("SELECT count(*) FROM mt_phase_one_model");
        when(dynamicDataMapper.selectByQuery(eq("SELECT * FROM mt_phase_one_model"), anyMap()))
                .thenReturn(List.of(Map.of("pid", RECORD_ID, "created_by", USER_ID)));
        when(dynamicDataMapper.countByQuery(eq("SELECT count(*) FROM mt_phase_one_model"), anyMap()))
                .thenReturn(1L);
        when(dataPermissionEngine.buildRowFilter(TENANT_ID, MODEL_CODE, USER_ID))
                .thenReturn("AND created_by = 20");
        when(dataDomainService.buildDomainFilter(MODEL_CODE, USER_ID)).thenReturn("AND domain_id = 7");
        when(dataPermissionEngine.getFieldMaskRules(TENANT_ID, MODEL_CODE, USER_ID)).thenReturn(List.of());
        when(fieldMaskService.applyMaskingForList(eq(MODEL_CODE), anyList(), eq(USER_ID)))
                .thenAnswer(invocation -> invocation.getArgument(1));
        when(fieldPermissionService.getFieldPermissions(MEMBER_ID, MODEL_CODE))
                .thenReturn(FieldPermissionSet.allAllowed(java.util.Set.of("pid")));

        try (DynamicDataQueryScope ignored = DynamicDataQueryScope.open()) {
            DynamicQueryRequest request = DynamicQueryRequest.builder().countMode(DynamicQueryRequest.CountMode.exact)
                    .pageNum(1)
                    .pageSize(1) // A full page must still execute the scoped count.
                    .conditions(List.of())
                    .build();
            service.list(MODEL_CODE, request);
            service.list(MODEL_CODE, request);
        }

        verify(dataPermissionEngine, times(1)).buildRowFilter(TENANT_ID, MODEL_CODE, USER_ID);
        verify(dataDomainService, times(1)).buildDomainFilter(MODEL_CODE, USER_ID);
        verify(firstDataBuilder).addRawCondition("AND created_by = 20");
        verify(firstCountBuilder).addRawCondition("AND created_by = 20");
        verify(secondDataBuilder).addRawCondition("AND created_by = 20");
        verify(secondCountBuilder).addRawCondition("AND created_by = 20");
        verify(firstDataBuilder).addRawCondition("AND domain_id = 7");
        verify(firstCountBuilder).addRawCondition("AND domain_id = 7");
        verify(secondDataBuilder).addRawCondition("AND domain_id = 7");
        verify(secondCountBuilder).addRawCondition("AND domain_id = 7");
    }

    @Test
    @DisplayName("batchDelete uses scoped bulk SQL with tenant and DataScope guards")
    void batchDelete_usesScopedBulkSqlWithTenantAndDataScope() {
        ModelDefinition model = physicalModel(MODEL_CODE, "mt_phase_one_model");
        wireModel(model);
        when(dataPermissionEngine.buildRowFilter(TENANT_ID, MODEL_CODE, "delete", USER_ID))
                .thenReturn("AND created_by = 20");
        when(dataDomainService.buildDomainFilter(MODEL_CODE, USER_ID)).thenReturn("");
        when(dynamicDataMapper.deleteByQuery(anyString(), anyMap())).thenReturn(1);

        service.batchDelete(MODEL_CODE, List.of(RECORD_ID));

        ArgumentCaptor<String> sqlCaptor = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<Map<String, Object>> paramsCaptor = ArgumentCaptor.forClass(Map.class);
        verify(dynamicDataMapper).deleteByQuery(sqlCaptor.capture(), paramsCaptor.capture());
        assertThat(sqlCaptor.getValue())
                .contains("DELETE FROM mt_phase_one_model")
                .contains("tenant_id = #{params.tenantId}")
                .contains("pid IN (#{params.id0})")
                .contains("created_by = 20");
        assertThat(paramsCaptor.getValue())
                .containsEntry("tenantId", TENANT_ID)
                .containsEntry("id0", RECORD_ID);
        verify(dataPermissionEngine, never()).canAccessRecord(any(), anyString(), any(), anyMap());
        verify(dynamicDataMapper, never()).delete(anyString(), anyMap());
    }

    @Test
    @DisplayName("batchCreate must not treat access-denied existing record as missing")
    void batchCreate_doesNotCreateWhenExistingPrimaryKeyIsOutsideDataScope() {
        ModelDefinition model = physicalModelWithName(MODEL_CODE, "mt_phase_one_model");
        wireModel(model);
        wireSingleRecordRead(model, Map.of("pid", RECORD_ID, "name", "hidden", "created_by", 999L));
        when(dataPermissionEngine.canAccessRecord(eq(TENANT_ID), eq(MODEL_CODE), eq(USER_ID), anyMap()))
                .thenReturn(false);

        DynamicBatchResponse response = service.batchCreate(MODEL_CODE, List.of(
                new java.util.HashMap<>(Map.of("pid", RECORD_ID, "name", "should-not-write"))));

        assertThat(response.getSuccess()).isZero();
        assertThat(response.getFailed()).isEqualTo(1);
        assertThat(response.getErrors()).singleElement()
                .asString()
                .contains("Access denied");
        verify(dynamicDataMapper, never()).insert(anyString(), anyMap());
        verify(dynamicDataMapper, never()).insertWithJsonb(anyString(), anyMap(), any());
    }

    @Test
    @DisplayName("update write SQL keeps tenant and DataScope guards")
    void update_appliesScopedSqlGuardsToWrite() {
        ModelDefinition model = physicalModelWithName(MODEL_CODE, "mt_phase_one_model");
        wireModel(model);
        wireSingleRecordRead(model, Map.of("pid", RECORD_ID, "name", "before", "created_by", USER_ID));
        when(dataPermissionEngine.canAccessRecord(eq(TENANT_ID), eq(MODEL_CODE), eq(USER_ID), anyMap()))
                .thenReturn(true);
        when(dataPermissionEngine.buildRowFilter(TENANT_ID, MODEL_CODE, "update", USER_ID))
                .thenReturn("AND created_by = 20");
        when(dataDomainService.buildDomainFilter(MODEL_CODE, USER_ID)).thenReturn("AND domain_id = 7");
        when(dynamicDataMapper.updateByQuery(anyString(), anyMap())).thenReturn(1);

        service.update(MODEL_CODE, RECORD_ID, new java.util.HashMap<>(Map.of("name", "after")));

        ArgumentCaptor<String> sqlCaptor = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<Map<String, Object>> paramsCaptor = ArgumentCaptor.forClass(Map.class);
        verify(dynamicDataMapper).updateByQuery(sqlCaptor.capture(), paramsCaptor.capture());
        assertThat(sqlCaptor.getValue())
                .contains("UPDATE mt_phase_one_model SET")
                .containsPattern("name = #\\{params\\.set\\d+}")
                .contains("row_version = row_version + 1")
                .contains("WHERE pid = #{params.recordId}")
                .contains("tenant_id = #{params.tenantId}")
                .contains("created_by = 20")
                .contains("domain_id = 7");
        assertThat(paramsCaptor.getValue())
                .containsEntry("recordId", RECORD_ID)
                .containsEntry("tenantId", TENANT_ID)
                .containsValue("after");
        verify(dynamicDataMapper, never()).update(anyString(), anyMap(), anyMap());
        verify(dynamicDataMapper, never()).updateWithJsonb(anyString(), anyMap(), anyMap(), anySet());
    }

    @Test
    @DisplayName("compareAndSet keeps tenant, DataScope, and expected-value guards in one write")
    void compareAndSet_appliesScopedExpectedValueGuard() {
        ModelDefinition model = ModelDefinition.builder()
                .code(MODEL_CODE)
                .tableName("mt_phase_one_model")
                .sourceType("physical")
                .fields(List.of(
                        primaryKey(),
                        FieldDefinition.builder().code("status").columnName("status")
                                .dataType("string").build(),
                        FieldDefinition.builder().code("name").columnName("name")
                                .dataType("string").build()))
                .build();
        wireModel(model);
        when(dataPermissionEngine.buildRowFilter(TENANT_ID, MODEL_CODE, "update", USER_ID))
                .thenReturn("AND created_by = 20");
        when(dataDomainService.buildDomainFilter(MODEL_CODE, USER_ID)).thenReturn("AND domain_id = 7");
        when(dynamicDataMapper.updateByQuery(anyString(), anyMap())).thenReturn(1);

        assertThat(service.compareAndSet(
                MODEL_CODE, RECORD_ID, "status", "accepted", "superseded"))
                .isTrue();

        ArgumentCaptor<String> sqlCaptor = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<Map<String, Object>> paramsCaptor = ArgumentCaptor.forClass(Map.class);
        verify(dynamicDataMapper).updateByQuery(sqlCaptor.capture(), paramsCaptor.capture());
        assertThat(sqlCaptor.getValue())
                .contains("UPDATE mt_phase_one_model SET")
                .containsPattern("status = #\\{params\\.set\\d+}")
                .contains("row_version = row_version + 1")
                .contains("WHERE pid = #{params.recordId}")
                .contains("tenant_id = #{params.tenantId}")
                .contains("status IS NOT DISTINCT FROM #{params.compareValue}")
                .contains("created_by = 20")
                .contains("domain_id = 7");
        assertThat(paramsCaptor.getValue())
                .containsEntry("recordId", RECORD_ID)
                .containsEntry("tenantId", TENANT_ID)
                .containsEntry("compareValue", "accepted")
                .containsValue("superseded");
        verify(dynamicDataMapper, never()).selectByQuery(anyString(), anyMap());
        verify(virtualFieldEngine, never()).materialize(anyString(), anyString(), anyList());
    }

    @Test
    @DisplayName("compareAndSet applies multiple next values in the same guarded write")
    void compareAndSet_appliesMultipleValuesAtomically() {
        ModelDefinition model = ModelDefinition.builder()
                .code(MODEL_CODE)
                .tableName("mt_phase_one_model")
                .sourceType("physical")
                .fields(List.of(
                        primaryKey(),
                        FieldDefinition.builder().code("status").columnName("status")
                                .dataType("string").build(),
                        FieldDefinition.builder().code("name").columnName("name")
                                .dataType("string").build()))
                .build();
        wireModel(model);
        when(dataPermissionEngine.buildRowFilter(TENANT_ID, MODEL_CODE, "update", USER_ID)).thenReturn("");
        when(dataDomainService.buildDomainFilter(MODEL_CODE, USER_ID)).thenReturn("");
        when(dynamicDataMapper.updateByQuery(anyString(), anyMap())).thenReturn(1);
        Map<String, Object> nextValues = new java.util.HashMap<>();
        nextValues.put("status", "available");
        nextValues.put("name", "cleared lease");

        assertThat(service.compareAndSet(
                MODEL_CODE, RECORD_ID, "status", "recycling", nextValues)).isTrue();

        ArgumentCaptor<String> sqlCaptor = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<Map<String, Object>> paramsCaptor = ArgumentCaptor.forClass(Map.class);
        verify(dynamicDataMapper).updateByQuery(sqlCaptor.capture(), paramsCaptor.capture());
        assertThat(sqlCaptor.getValue())
                .containsPattern("status = #\\{params\\.set\\d+}")
                .containsPattern("name = #\\{params\\.set\\d+}")
                .contains("status IS NOT DISTINCT FROM #{params.compareValue}");
        assertThat(paramsCaptor.getValue())
                .containsEntry("compareValue", "recycling")
                .containsValue("available")
                .containsValue("cleared lease");
    }

    @Test
    void compareAndSet_implicitVersionUsesOneScopedWriteWithoutVersionMetadata() {
        wireModel(versionCasModel("mt_phase_one_model", "physical"));
        lenient().when(dataPermissionEngine.buildRowFilter(TENANT_ID, MODEL_CODE, "update", USER_ID))
                .thenReturn("AND created_by = 20");
        lenient().when(dataDomainService.buildDomainFilter(MODEL_CODE, USER_ID)).thenReturn("AND domain_id = 7");
        lenient().when(dynamicDataMapper.updateByQuery(anyString(), anyMap())).thenReturn(1);

        assertThat(service.compareAndSet(MODEL_CODE, RECORD_ID, "row_version", 7L,
                Map.of("quantity", new java.math.BigDecimal("25.000001")))).isTrue();

        ArgumentCaptor<String> sql = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<Map<String,Object>> params = ArgumentCaptor.forClass(Map.class);
        verify(dynamicDataMapper).updateByQuery(sql.capture(), params.capture());
        assertThat(sql.getValue()).contains("row_version = row_version + 1", "tenant_id = #{params.tenantId}",
                "row_version IS NOT DISTINCT FROM #{params.compareValue}", "created_by = 20", "domain_id = 7")
                .containsPattern("quantity = #\\{params\\.set\\d+}");
        assertThat(sql.getValue().split("row_version = row_version \\+ 1", -1)).hasSize(2);
        assertThat(params.getValue()).containsEntry("compareValue", 7L).containsEntry("tenantId", TENANT_ID)
                .containsEntry("recordId", RECORD_ID).containsValue(new java.math.BigDecimal("25.000001"));
        verify(dynamicDataMapper, never()).selectByQuery(anyString(), anyMap());
    }

    @Test
    void compareAndSet_implicitVersionStaleComparisonReturnsFalseWithoutRetry() {
        wireModel(versionCasModel("mt_phase_one_model", "physical"));
        assertThat(service.compareAndSet(MODEL_CODE, RECORD_ID, "row_version", 7L, Map.of("quantity", 25)))
                .isFalse();
        verify(dynamicDataMapper).updateByQuery(anyString(), anyMap());
        verify(dynamicDataMapper, never()).selectByQuery(anyString(), anyMap());
    }

    @Test
    void compareAndSet_implicitVersionRetainsCommandExpectedVersionFence() {
        wireModel(versionCasModel("mt_phase_one_model", "physical"));
        lenient().when(dynamicDataMapper.updateByQuery(anyString(), anyMap())).thenReturn(1);
        MetaContext.runWithCommandPermitPlan("ALL", 7L, MODEL_CODE, RECORD_ID, () -> {
            assertThat(service.compareAndSet(MODEL_CODE, RECORD_ID, "row_version", 7L, Map.of("quantity", 25)))
                    .isTrue();
            assertThat(MetaContext.getCommandExpectedVersion(MODEL_CODE, RECORD_ID)).isEqualTo(8L);
            return null;
        });
        ArgumentCaptor<String> sql = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<Map<String,Object>> params = ArgumentCaptor.forClass(Map.class);
        verify(dynamicDataMapper).updateByQuery(sql.capture(), params.capture());
        assertThat(sql.getValue()).contains("AND row_version = #{params.expectedVersion}",
                "row_version IS NOT DISTINCT FROM #{params.compareValue}");
        assertThat(params.getValue()).containsEntry("expectedVersion", 7L).containsEntry("compareValue", 7L);
    }

    @Test
    void compareAndSet_implicitVersionRejectsInvalidExpectedTypesAndBoundsBeforeSql() {
        wireModel(versionCasModel("mt_phase_one_model", "physical"));
        for (Object invalid : java.util.Arrays.asList(null, -1L, new java.math.BigDecimal("7.5"),
                new java.math.BigInteger("9223372036854775808"), "7", true, Double.NaN, Double.POSITIVE_INFINITY)) {
            assertThatThrownBy(() -> service.compareAndSet(MODEL_CODE, RECORD_ID, "row_version", invalid,
                    Map.of("quantity", 25))).isInstanceOf(MetaServiceException.class).hasMessageContaining("version");
        }
        verify(dynamicDataMapper, never()).updateByQuery(anyString(), anyMap());
    }

    @Test
    void compareAndSet_implicitVersionRejectsNonDynamicPhysicalAndVirtualModels() {
        wireModel(versionCasModel("ab_external_model", "physical"));
        assertThatThrownBy(() -> service.compareAndSet(MODEL_CODE, RECORD_ID, "row_version", 7L,
                Map.of("quantity", 25))).isInstanceOf(MetaServiceException.class);
        wireModel(versionCasModel("mt_phase_one_model", "namedQuery"));
        assertThatThrownBy(() -> service.compareAndSet(MODEL_CODE, RECORD_ID, "row_version", 7L,
                Map.of("quantity", 25))).isInstanceOf(MetaServiceException.class).hasMessageContaining("read-only");
        verify(dynamicDataMapper, never()).updateByQuery(anyString(), anyMap());
    }

    @Test
    void compareAndSet_implicitVersionRejectsExplicitVersionEvenWhenDeclared() {
        ModelDefinition model = versionCasModel("mt_phase_one_model", "physical");
        model.setFields(List.of(primaryKey(), quantityField(), FieldDefinition.builder()
                .code("row_version").columnName("row_version").dataType("long").build()));
        wireModel(model);
        assertThatThrownBy(() -> service.compareAndSet(MODEL_CODE, RECORD_ID, "row_version", 7L,
                Map.of("quantity", 25, "row_version", 8L))).isInstanceOf(MetaServiceException.class)
                .hasMessageContaining("row_version");
        verify(dynamicDataMapper, never()).updateByQuery(anyString(), anyMap());
    }

    @Test
    void compareAndSet_implicitVersionCannotBypassNextFieldMetadataOrWriter() {
        ModelDefinition model = versionCasModel("mt_phase_one_model", "physical");
        wireModel(model);
        assertThatThrownBy(() -> service.compareAndSet(MODEL_CODE, RECORD_ID, "row_version", 7L,
                Map.of("unknown", 25))).isInstanceOf(MetaServiceException.class);
        model.getFields().get(1).setAllowedWriterCommands(List.of("sample:receive"));
        assertThatThrownBy(() -> service.compareAndSet(MODEL_CODE, RECORD_ID, "row_version", 7L,
                Map.of("quantity", 25))).isInstanceOf(MetaServiceException.class).hasMessageContaining("FIELD_WRITER_DENIED");
        verify(dynamicDataMapper, never()).updateByQuery(anyString(), anyMap());
    }

    @Test
    void compareAndSet_implicitVersionCannotBypassFieldWritePermission() {
        wireModel(versionCasModel("mt_phase_one_model", "physical"));
        lenient().when(dataPermissionEngine.getNonWritableFields(TENANT_ID, MODEL_CODE, USER_ID))
                .thenReturn(java.util.Set.of("quantity"));
        assertThatThrownBy(() -> service.compareAndSet(MODEL_CODE, RECORD_ID, "row_version", 7L,
                Map.of("quantity", 25))).isInstanceOf(org.springframework.security.access.AccessDeniedException.class).hasMessageContaining("non-writable");
        verify(dynamicDataMapper, never()).updateByQuery(anyString(), anyMap());
    }

    private ModelDefinition versionCasModel(String tableName, String sourceType) {
        return ModelDefinition.builder().code(MODEL_CODE).tableName(tableName).sourceType(sourceType)
                .fields(List.of(primaryKey(), quantityField())).build();
    }

    private FieldDefinition quantityField() {
        return FieldDefinition.builder().code("quantity").columnName("quantity").dataType("decimal").build();
    }

    @Test
    void compareAndSetBatch_bindsMachineTargetAndVersionInsteadOfRejectingThePolicy() {
        wireModel(batchCasModel());
        MetaContext.setContext(TENANT_ID,0L,"installation:inst","Integration");
        var principal=new com.auraboot.framework.application.security.ExternalMachineAuthenticator.MachinePrincipal(
                TENANT_ID,"inst","Integration",java.util.Set.of(),"app","inst",null,null);
        var grant=new com.auraboot.framework.application.security.MachineDataAccessContext.Decision(TENANT_ID,"inst",MODEL_CODE,
                java.util.Set.of("update"),java.util.Set.of("pid","status"),java.util.Set.of("status"),
                List.of(new com.auraboot.framework.application.security.MachineDataAccessContext.Constraint("pid","pid",List.of("row-a"))));
        when(dynamicDataMapper.updateByQuery(anyString(),anyMap())).thenReturn(1);
        try(var machine=com.auraboot.framework.application.security.MachineDataAccessContext.begin(principal);
            var authority=com.auraboot.framework.application.security.MachineDataAccessContext.authorize(Map.of(MODEL_CODE,grant))) {
            MetaContext.runWithCommandPermitPlan("TARGET",7L,MODEL_CODE,"row-a",()->{
                service.compareAndSetBatch(MODEL_CODE,"status",List.of(batchCasUpdates().get(0)));return null;
            });
        }
        ArgumentCaptor<String> sql=ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<Map<String,Object>> params=ArgumentCaptor.forClass(Map.class);
        verify(dynamicDataMapper).updateByQuery(sql.capture(),params.capture());
        assertThat(sql.getValue()).contains("tenant_id = #{params.tenantId}","row_version = #{params.version0}",
                "pid IN (#{params.machine_scope_0_0})").doesNotContain("'row-a'");
        assertThat(params.getValue()).containsEntry("tenantId",TENANT_ID).containsEntry("id0","row-a")
                .containsEntry("version0",7L).containsEntry("machine_scope_0_0","row-a");
    }

    @Test
    void compareAndSetBatch_keepsEveryRowGuardAndUsesOneWrite() {
        ModelDefinition model = batchCasModel();
        wireModel(model);
        when(dataPermissionEngine.buildRowFilter(TENANT_ID, MODEL_CODE, "update", USER_ID)).thenReturn("AND created_by = 20");
        when(dataDomainService.buildDomainFilter(MODEL_CODE, USER_ID)).thenReturn("AND domain_id = 7");
        when(dynamicDataMapper.updateByQuery(anyString(), anyMap())).thenReturn(2);
        service.compareAndSetBatch(MODEL_CODE, "status", batchCasUpdates());
        ArgumentCaptor<String> sql = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<Map<String, Object>> params = ArgumentCaptor.forClass(Map.class);
        verify(dynamicDataMapper).updateByQuery(sql.capture(), params.capture());
        assertThat(sql.getValue()).contains("status = CASE pid", "tenant_id = #{params.tenantId}",
                "status IS NOT DISTINCT FROM #{params.expected0}", "status IS NOT DISTINCT FROM #{params.expected1}",
                "row_version = row_version + 1", "created_by = 20", "domain_id = 7")
                .containsPattern("updated_by = #\\{params\\.shared\\d+}")
                .doesNotContain("updated_by = CASE", "updated_at = CASE");
        assertThat(params.getValue()).containsEntry("id0", "row-a").containsEntry("id1", "row-b")
                .containsEntry("expected0", "accepted").containsEntry("expected1", "pending");
        verify(dynamicDataMapper, never()).selectByQuery(anyString(), anyMap());
    }

    @Test
    void compareAndSetBatch_partialMatchThrowsInsteadOfReturningSuccess() {
        wireModel(batchCasModel());
        when(dataPermissionEngine.buildRowFilter(TENANT_ID, MODEL_CODE, USER_ID)).thenReturn("");
        when(dataDomainService.buildDomainFilter(MODEL_CODE, USER_ID)).thenReturn("");
        when(dynamicDataMapper.updateByQuery(anyString(), anyMap())).thenReturn(1);
        org.junit.jupiter.api.Assertions.assertThrows(com.auraboot.framework.meta.exception.MetaServiceException.class,
                () -> service.compareAndSetBatch(MODEL_CODE, "status", batchCasUpdates()));
    }

    @Test
    void compareAndSetBatch_duplicateIdsNeverReachWrite() {
        wireModel(batchCasModel());
        var row = batchCasUpdates().get(0);
        org.junit.jupiter.api.Assertions.assertThrows(com.auraboot.framework.meta.exception.MetaServiceException.class,
                () -> service.compareAndSetBatch(MODEL_CODE, "status", List.of(row, row)));
        verify(dynamicDataMapper, never()).updateByQuery(anyString(), anyMap());
    }

    private ModelDefinition batchCasModel() {
        return ModelDefinition.builder().code(MODEL_CODE).tableName("mt_phase_one_model").sourceType("physical")
                .fields(List.of(primaryKey(), FieldDefinition.builder().code("status").columnName("status")
                        .dataType("string").build())).build();
    }

    @Test
    void identityCasBatchLocksWithoutAuditWritesAndRetainsEveryScopeAndExpectedVersion() {
        wireModel(batchCasModel());
        lenient().when(dynamicDataMapper.updateByQuery(anyString(),anyMap())).thenReturn(1);
        lenient().when(dynamicDataMapper.selectCompareAndSetLocks(anyString(),anyMap())).thenReturn(List.of(Map.of("pid","row-a")));
        org.springframework.transaction.support.TransactionSynchronizationManager.setActualTransactionActive(true);
        try {
            MetaContext.runWithCommandPermitPlan("TARGET",7L,MODEL_CODE,"row-a",()->{
                service.compareAndSetBatch(MODEL_CODE,"status",List.of(
                        new com.auraboot.framework.plugin.extension.CompareAndSetUpdate("row-a","accepted",Map.of("status","accepted"))));
                assertThat(MetaContext.getCommandExpectedVersion(MODEL_CODE,"row-a")).isEqualTo(7L);
                return null;
            });
        } finally {org.springframework.transaction.support.TransactionSynchronizationManager.setActualTransactionActive(false);}
        ArgumentCaptor<String> sql=ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<Map<String,Object>> params=ArgumentCaptor.forClass(Map.class);
        verify(dynamicDataMapper).selectCompareAndSetLocks(sql.capture(),params.capture());
        assertThat(sql.getValue()).startsWith("SELECT pid FROM mt_phase_one_model WHERE tenant_id = #{params.tenantId}")
                .contains("status IS NOT DISTINCT FROM #{params.expected0}","row_version = #{params.version0}","pid = 'row-a'")
                .endsWith("ORDER BY pid FOR UPDATE").doesNotContain("updated_at","updated_by","row_version + 1");
        assertThat(params.getValue()).containsEntry("tenantId",TENANT_ID).containsEntry("id0","row-a").containsEntry("version0",7L);
        verify(dynamicDataMapper,never()).updateByQuery(anyString(),anyMap());
    }

    @Test
    void identityCasBatchCannotPretendToHoldLocksWithoutAnActiveTransaction() {
        wireModel(batchCasModel());
        lenient().when(dynamicDataMapper.updateByQuery(anyString(),anyMap())).thenReturn(1);
        assertThatThrownBy(()->service.compareAndSetBatch(MODEL_CODE,"status",List.of(
                new com.auraboot.framework.plugin.extension.CompareAndSetUpdate("row-a","accepted",Map.of("status","accepted")))))
                .isInstanceOf(MetaServiceException.class).hasMessageContaining("active transaction");
        verify(dynamicDataMapper,never()).updateByQuery(anyString(),anyMap());
        verify(dynamicDataMapper,never()).selectCompareAndSetLocks(anyString(),anyMap());
    }

    @Test
    void identityCasBatchRetainsOrdinaryRowAndDomainRestrictions() {
        wireModel(batchCasModel());
        when(dataPermissionEngine.buildRowFilter(TENANT_ID,MODEL_CODE,"update",USER_ID)).thenReturn("AND created_by = 20");
        when(dataDomainService.buildDomainFilter(MODEL_CODE,USER_ID)).thenReturn("AND domain_id = 7");
        when(dynamicDataMapper.selectCompareAndSetLocks(anyString(),anyMap())).thenReturn(List.of(Map.of("pid","row-a")));
        org.springframework.transaction.support.TransactionSynchronizationManager.setActualTransactionActive(true);
        try {service.compareAndSetBatch(MODEL_CODE,"status",List.of(
                new com.auraboot.framework.plugin.extension.CompareAndSetUpdate("row-a","accepted",Map.of("status","accepted"))));}
        finally {org.springframework.transaction.support.TransactionSynchronizationManager.setActualTransactionActive(false);}
        ArgumentCaptor<String> sql=ArgumentCaptor.forClass(String.class);
        verify(dynamicDataMapper).selectCompareAndSetLocks(sql.capture(),anyMap());
        assertThat(sql.getValue()).contains("created_by = 20","domain_id = 7");
        verify(dynamicDataMapper,never()).updateByQuery(anyString(),anyMap());
    }

    @Test
    void identityCasBatchMissingOrForeignTargetConflictsWithoutAnyWrite() {
        wireModel(batchCasModel());
        org.springframework.transaction.support.TransactionSynchronizationManager.setActualTransactionActive(true);
        try {
            for(var result:List.<List<Map<String,Object>>>of(List.of(),List.of(Map.of("pid","foreign")))) {
                when(dynamicDataMapper.selectCompareAndSetLocks(anyString(),anyMap())).thenReturn(result);
                assertThatThrownBy(()->service.compareAndSetBatch(MODEL_CODE,"status",List.of(
                        new com.auraboot.framework.plugin.extension.CompareAndSetUpdate("row-a","accepted",Map.of("status","accepted")))))
                        .isInstanceOf(MetaServiceException.class).hasMessageContaining("CAS batch conflict");
            }
        } finally {org.springframework.transaction.support.TransactionSynchronizationManager.setActualTransactionActive(false);}
        verify(dynamicDataMapper,never()).updateByQuery(anyString(),anyMap());
    }

    @Test
    void mixedIdentityAndChangingCasBatchRetainsTheAtomicWriteContract() {
        wireModel(batchCasModel());
        when(dynamicDataMapper.updateByQuery(anyString(),anyMap())).thenReturn(2);
        service.compareAndSetBatch(MODEL_CODE,"status",List.of(
                new com.auraboot.framework.plugin.extension.CompareAndSetUpdate("row-a","accepted",Map.of("status","accepted")),
                new com.auraboot.framework.plugin.extension.CompareAndSetUpdate("row-b","pending",Map.of("status","done"))));
        verify(dynamicDataMapper).updateByQuery(anyString(),anyMap());
        verify(dynamicDataMapper,never()).selectCompareAndSetLocks(anyString(),anyMap());
    }

    @Test
    void identityCasBatchRetainsTheInstallationMachinePolicyAndBoundVersion() {
        wireModel(batchCasModel());MetaContext.setContext(TENANT_ID,0L,"installation:inst","Integration");
        var principal=new com.auraboot.framework.application.security.ExternalMachineAuthenticator.MachinePrincipal(
                TENANT_ID,"inst","Integration",java.util.Set.of(),"app","inst",null,null);
        var grant=new com.auraboot.framework.application.security.MachineDataAccessContext.Decision(TENANT_ID,"inst",MODEL_CODE,
                java.util.Set.of("update"),java.util.Set.of("pid","status"),java.util.Set.of("status"),
                List.of(new com.auraboot.framework.application.security.MachineDataAccessContext.Constraint("pid","pid",List.of("row-a"))));
        when(dynamicDataMapper.selectCompareAndSetLocks(anyString(),anyMap())).thenReturn(List.of(Map.of("pid","row-a")));
        org.springframework.transaction.support.TransactionSynchronizationManager.setActualTransactionActive(true);
        try(var machine=com.auraboot.framework.application.security.MachineDataAccessContext.begin(principal);
            var authority=com.auraboot.framework.application.security.MachineDataAccessContext.authorize(Map.of(MODEL_CODE,grant))) {
            MetaContext.runWithCommandPermitPlan("TARGET",7L,MODEL_CODE,"row-a",()->{
                service.compareAndSetBatch(MODEL_CODE,"status",List.of(
                        new com.auraboot.framework.plugin.extension.CompareAndSetUpdate("row-a","accepted",Map.of("status","accepted"))));return null;
            });
        } finally {org.springframework.transaction.support.TransactionSynchronizationManager.setActualTransactionActive(false);}
        ArgumentCaptor<String> sql=ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<Map<String,Object>> params=ArgumentCaptor.forClass(Map.class);
        verify(dynamicDataMapper).selectCompareAndSetLocks(sql.capture(),params.capture());
        assertThat(sql.getValue()).contains("pid IN (#{params.machine_scope_0_0})","row_version = #{params.version0}");
        assertThat(params.getValue()).containsEntry("tenantId",TENANT_ID).containsEntry("version0",7L).containsEntry("machine_scope_0_0","row-a");
        verify(dynamicDataMapper,never()).updateByQuery(anyString(),anyMap());
    }

    @Test
    void identityCasUsesExactNumericEqualityAndKeepsChangingNullableValuesAsWrites() {
        wireModel(versionCasModel("mt_phase_one_model","physical"));
        when(dynamicDataMapper.selectCompareAndSetLocks(anyString(),anyMap())).thenReturn(List.of(Map.of("pid","row-a")));
        when(dynamicDataMapper.updateByQuery(anyString(),anyMap())).thenReturn(1);
        org.springframework.transaction.support.TransactionSynchronizationManager.setActualTransactionActive(true);
        try {
            service.compareAndSetBatch(MODEL_CODE,"quantity",List.of(new com.auraboot.framework.plugin.extension.CompareAndSetUpdate(
                    "row-a",new java.math.BigDecimal("1.0"),Map.of("quantity",new java.math.BigDecimal("1.00")))));
            service.compareAndSetBatch(MODEL_CODE,"quantity",List.of(new com.auraboot.framework.plugin.extension.CompareAndSetUpdate(
                    "row-a",null,Map.of("quantity",new java.math.BigDecimal("2")))));
        } finally {org.springframework.transaction.support.TransactionSynchronizationManager.setActualTransactionActive(false);}
        verify(dynamicDataMapper).selectCompareAndSetLocks(anyString(),anyMap());
        verify(dynamicDataMapper).updateByQuery(anyString(),anyMap());
    }

    @Test
    void identityCasPreservesNullComparisonWithoutDroppingTheExpectedParameter() {
        wireModel(batchCasModel());
        when(dynamicDataMapper.selectCompareAndSetLocks(anyString(),anyMap())).thenReturn(List.of(Map.of("pid","row-a")));
        org.springframework.transaction.support.TransactionSynchronizationManager.setActualTransactionActive(true);
        try {service.compareAndSetBatch(MODEL_CODE,"status",List.of(new com.auraboot.framework.plugin.extension.CompareAndSetUpdate(
                "row-a",null,java.util.Collections.singletonMap("status",null))));}
        finally {org.springframework.transaction.support.TransactionSynchronizationManager.setActualTransactionActive(false);}
        ArgumentCaptor<Map<String,Object>> params=ArgumentCaptor.forClass(Map.class);
        verify(dynamicDataMapper).selectCompareAndSetLocks(anyString(),params.capture());
        assertThat(params.getValue()).containsKey("expected0").containsEntry("expected0",null);
        verify(dynamicDataMapper,never()).updateByQuery(anyString(),anyMap());
    }

    private List<com.auraboot.framework.plugin.extension.CompareAndSetUpdate> batchCasUpdates() {
        return List.of(new com.auraboot.framework.plugin.extension.CompareAndSetUpdate("row-a", "accepted", Map.of("status", "done")),
                new com.auraboot.framework.plugin.extension.CompareAndSetUpdate("row-b", "pending", Map.of("status", "done")));
    }

    @Test
    @DisplayName("delete write SQL keeps tenant and DataScope guards")
    void delete_appliesScopedSqlGuardsToWrite() {
        ModelDefinition model = physicalModel(MODEL_CODE, "mt_phase_one_model");
        wireModel(model);
        wireSingleRecordRead(model, Map.of("pid", RECORD_ID, "created_by", USER_ID));
        when(dataPermissionEngine.canAccessRecord(eq(TENANT_ID), eq(MODEL_CODE), eq(USER_ID), anyMap()))
                .thenReturn(true);
        when(dataPermissionEngine.buildRowFilter(TENANT_ID, MODEL_CODE, "delete", USER_ID))
                .thenReturn("AND created_by = 20");
        when(dataDomainService.buildDomainFilter(MODEL_CODE, USER_ID)).thenReturn("AND domain_id = 7");
        when(dynamicDataMapper.deleteByQuery(anyString(), anyMap())).thenReturn(1);

        service.delete(MODEL_CODE, RECORD_ID);

        ArgumentCaptor<String> sqlCaptor = ArgumentCaptor.forClass(String.class);
        ArgumentCaptor<Map<String, Object>> paramsCaptor = ArgumentCaptor.forClass(Map.class);
        verify(dynamicDataMapper).deleteByQuery(sqlCaptor.capture(), paramsCaptor.capture());
        assertThat(sqlCaptor.getValue())
                .contains("DELETE FROM mt_phase_one_model")
                .contains("WHERE pid = #{params.recordId}")
                .contains("tenant_id = #{params.tenantId}")
                .contains("created_by = 20")
                .contains("domain_id = 7");
        assertThat(paramsCaptor.getValue())
                .containsEntry("recordId", RECORD_ID)
                .containsEntry("tenantId", TENANT_ID);
        verify(dynamicDataMapper, never()).delete(anyString(), anyMap());
    }

    @Test
    @DisplayName("batchDelete fails when scoped bulk delete does not affect every requested ID")
    void batchDelete_failsOnPartialScopedBulkDelete() {
        ModelDefinition model = physicalModel(MODEL_CODE, "mt_phase_one_model");
        wireModel(model);
        when(dataPermissionEngine.buildRowFilter(TENANT_ID, MODEL_CODE, "delete", USER_ID))
                .thenReturn("AND created_by = 20");
        when(dataDomainService.buildDomainFilter(MODEL_CODE, USER_ID)).thenReturn("");
        when(dynamicDataMapper.deleteByQuery(anyString(), anyMap())).thenReturn(1);

        assertThatThrownBy(() -> service.batchDelete(MODEL_CODE, List.of("own", "other")))
                .isInstanceOf(MetaServiceException.class)
                .hasMessageContaining("Batch delete denied");
    }

    @Test
    @DisplayName("relation reads must deny when the source record is outside DataScope")
    void getRelationData_deniesWhenSourceRecordIsOutsideDataScope() {
        RelationDefinition relation = RelationDefinition.builder()
                .name("items")
                .relationType(RelationDefinition.RelationType.ONE_TO_MANY)
                .targetModel("child_model")
                .targetTable("mt_child_model")
                .targetField("parent_pid")
                .sourceField("pid")
                .build();
        ModelDefinition parent = physicalModel(MODEL_CODE, "mt_phase_one_model");
        parent.setRelations(List.of(relation));
        wireModel(parent);
        wireSingleRecordRead(parent, Map.of("pid", RECORD_ID, "created_by", 999L));
        when(dataPermissionEngine.canAccessRecord(eq(TENANT_ID), eq(MODEL_CODE), eq(USER_ID), anyMap()))
                .thenReturn(false);
        lenient().when(dataPermissionEngine.buildRowFilter(eq(TENANT_ID), eq("child_model"), eq(USER_ID)))
                .thenReturn("");
        lenient().when(dataDomainService.buildDomainFilter(eq("child_model"), eq(USER_ID))).thenReturn("");
        lenient().when(dynamicDataMapper.selectByQuery(anyString(), anyMap()))
                .thenReturn(List.of(Map.of("pid", RECORD_ID, "created_by", 999L)));

        assertThatThrownBy(() -> service.getRelationData(MODEL_CODE, RECORD_ID, "items", Map.of()))
                .isInstanceOf(AccessDeniedException.class)
                .hasMessageContaining("Access denied");
    }

    @Test
    @DisplayName("custom count action must apply row-level DataScope before counting")
    void executeCustomAction_countAppliesRowScope() {
        ModelDefinition model = physicalModel(MODEL_CODE, "mt_phase_one_model");
        wireModel(model);
        when(dataPermissionEngine.buildRowFilter(TENANT_ID, MODEL_CODE, USER_ID))
                .thenReturn("AND created_by = 20");
        when(dataDomainService.buildDomainFilter(MODEL_CODE, USER_ID)).thenReturn("");
        when(dynamicDataMapper.selectByQuery(anyString(), anyMap()))
                .thenReturn(List.of(Map.of("cnt", 1L)));

        ActionExecutionResult result = service.executeCustomAction(MODEL_CODE, "count", Map.of());

        assertThat(result.getSuccess()).isTrue();
        ArgumentCaptor<String> sqlCaptor = ArgumentCaptor.forClass(String.class);
        verify(dynamicDataMapper).selectByQuery(sqlCaptor.capture(), anyMap());
        assertThat(sqlCaptor.getValue()).contains("created_by = 20");
    }

    @Test
    @DisplayName("custom truncate action is not a DataScope-safe Dynamic operation")
    void executeCustomAction_truncateRejected() {
        wireModel(physicalModel(MODEL_CODE, "mt_phase_one_model"));

        ActionExecutionResult result = service.executeCustomAction(MODEL_CODE, "truncate", Map.of());

        assertThat(result.getSuccess()).isFalse();
        assertThat(result.getErrorMessage()).contains("Unsupported action");
        verify(dynamicDataMapper, never()).delete(anyString(), anyMap());
    }

    private void wireModel(ModelDefinition model) {
        lenient().when(fieldPermissionService.getFieldPermissions(MEMBER_ID,model.getCode()))
                .thenAnswer(invocation -> FieldPermissionSet.allAllowed(model.getFields().stream()
                        .map(FieldDefinition::getCode).collect(java.util.stream.Collectors.toSet())));
        lenient().when(metadataService.getDefinitionByCode(model.getCode())).thenReturn(model);
        lenient().when(metadataService.getModelDefinition(model.getCode())).thenReturn(Optional.of(model));
        lenient().when(metadataService.getPrimaryKeyField(model.getCode())).thenReturn(primaryKey());
        lenient().when(executorRegistry.resolve(any())).thenReturn(Optional.empty());
    }

    private void wireSingleRecordRead(ModelDefinition model, Map<String, Object> record) {
        lenient().when(queryBuilderService.buildConditionQuery(eq(model), anyList())).thenReturn(queryBuilder);
        lenient().when(queryBuilder.getSql()).thenReturn("SELECT * FROM " + model.getTableName() + " WHERE pid = ?");
        lenient().when(queryBuilder.getParameterMap()).thenReturn(Map.of("pid", RECORD_ID, "tenant_id", TENANT_ID));
        lenient().when(dynamicDataMapper.selectByQuery(anyString(), anyMap())).thenReturn(List.of(record));
        lenient().when(dataPermissionEngine.getFieldMaskRules(TENANT_ID, model.getCode(), USER_ID)).thenReturn(List.of());
        lenient().when(fieldMaskService.applyMaskingForDetail(eq(model.getCode()), anyMap(), eq(USER_ID)))
                .thenAnswer(invocation -> invocation.getArgument(1));
        lenient().when(fieldPermissionService.getFieldPermissions(MEMBER_ID, model.getCode()))
                .thenReturn(FieldPermissionSet.allAllowed(
                        java.util.Set.of("pid", "name", "status", "created_by")));
        lenient().when(changeTracker.diff(any(), any(), eq(model.getCode()))).thenReturn(List.of());
    }

    private void wireListBuilder(QueryBuilderService.QueryBuilder builder, String sql) {
        lenient().when(builder.addCondition(anyString(), anyString(), any())).thenReturn(builder);
        lenient().when(builder.addRawCondition(anyString())).thenReturn(builder);
        lenient().when(builder.addOrderBy(anyString(), anyString())).thenReturn(builder);
        lenient().when(builder.getSql()).thenReturn(sql);
        lenient().when(builder.getParameterMap()).thenReturn(Map.of());
    }

    private ModelDefinition physicalModel(String code, String tableName) {
        return ModelDefinition.builder()
                .code(code)
                .tableName(tableName)
                .sourceType("physical")
                .fields(List.of(primaryKey()))
                .build();
    }

    private ModelDefinition physicalModelWithName(String code, String tableName) {
        return ModelDefinition.builder()
                .code(code)
                .tableName(tableName)
                .sourceType("physical")
                .fields(List.of(
                        primaryKey(),
                        FieldDefinition.builder()
                                .code("name")
                                .columnName("name")
                                .dataType("string")
                                .build()))
                .build();
    }

    private ModelDefinition physicalModelWithStatus(String code, String tableName) {
        return ModelDefinition.builder()
                .code(code)
                .tableName(tableName)
                .sourceType("physical")
                .fields(List.of(
                        primaryKey(),
                        FieldDefinition.builder()
                                .code("status")
                                .columnName("status")
                                .dataType("string")
                                .build()))
                .build();
    }

    private FieldDefinition primaryKey() {
        return FieldDefinition.builder()
                .code("pid")
                .columnName("pid")
                .primaryKey(true)
                .build();
    }
}
