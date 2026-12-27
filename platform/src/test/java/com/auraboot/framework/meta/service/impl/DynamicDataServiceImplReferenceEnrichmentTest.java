package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.file.service.FileService;
import com.auraboot.framework.common.constant.ResponseCode;
import com.auraboot.framework.exception.BusinessException;
import com.auraboot.framework.meta.ddl.TableMetadataService;
import com.auraboot.framework.meta.dto.FieldDefinition;
import com.auraboot.framework.meta.dto.FieldOption;
import com.auraboot.framework.meta.dto.FieldOptionRequest;
import com.auraboot.framework.meta.dto.ModelDefinition;
import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import com.auraboot.framework.meta.mapper.MetaModelMapper;
import com.auraboot.framework.meta.service.*;
import com.auraboot.framework.meta.service.executor.ExecutorRegistry;
import com.auraboot.framework.permission.service.FieldPermissionService;
import com.auraboot.framework.permission.service.PermissionFacade;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.user.mapper.UserMapper;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.context.ApplicationContext;
import org.springframework.test.util.ReflectionTestUtils;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.assertArrayEquals;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.ArgumentMatchers.argThat;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * Unit tests for {@link DynamicDataServiceImpl#resolveEnrichmentTarget} — the decision that
 * drives which list columns get a resolved {@code <field>_display} name. Covers both classic
 * {@code reference} fields and renderComponent-driven picker fields (userselect →
 * {@code sys_user}, organizationselect → {@code org_department}), and confirms the multi-value
 * {@code memberpicker} and plain fields are intentionally NOT enriched.
 *
 * <p>Pure decision logic — no Spring/DB. All constructor deps are Mockito mocks; the private
 * method is invoked via {@link ReflectionTestUtils}.
 */
@ExtendWith(MockitoExtension.class)
class DynamicDataServiceImplReferenceEnrichmentTest {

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
    @Mock private PermissionFacade permissionFacade;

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

    @BeforeEach
    void setContext() {
        MetaContext.setContext(1L, 2L, "user-pid", "tester");
        // PermissionFacade is member-scoped, while DataPermissionEngine is user-scoped. Keep the
        // ids deliberately different so a regression cannot silently interchange them.
        MetaContext.setMemberId(99L);
    }

    @AfterEach
    void clearContext() {
        MetaContext.clear();
    }

    private String[] target(FieldDefinition field) {
        return (String[]) ReflectionTestUtils.invokeMethod(service, "resolveEnrichmentTarget", field);
    }

    private FieldDefinition field(String code, String dataType, Map<String, Object> extraProps) {
        FieldDefinition f = new FieldDefinition();
        f.setCode(code);
        f.setDataType(dataType);
        f.setExtraProps(extraProps);
        return f;
    }

    @Test
    @DisplayName("userselect (string) resolves to the sys_user target")
    void userselectResolvesToSysUser() {
        FieldDefinition f = field("sc_assignee", "string", Map.of("renderComponent", "userselect"));
        assertArrayEquals(new String[] {"sys_user", null}, target(f));
    }

    @Test
    @DisplayName("organizationselect (string) resolves to the org_department target")
    void organizationSelectResolvesToOrgDepartment() {
        FieldDefinition f = field("sc_department", "string", Map.of("renderComponent", "organizationselect"));
        assertArrayEquals(new String[] {"org_department", "org_dept_name"}, target(f));
    }

    @Test
    @DisplayName("reference field with a refTarget resolves via the canonical ref target")
    void referenceResolvesViaCanonicalRefTarget() {
        FieldDefinition f = field("sc_owner_user", "reference",
                Map.of("refTarget", Map.of("targetEntity", "sys_user")));
        assertArrayEquals(new String[] {"sys_user", null}, target(f));
    }

    @Test
    @DisplayName("memberpicker (multi-value) is NOT enriched")
    void memberPickerIsNotEnriched() {
        FieldDefinition f = field("sc_team_members", "string", Map.of("renderComponent", "memberpicker"));
        assertNull(target(f));
    }

    @Test
    @DisplayName("a plain string field with no renderComponent/refTarget is NOT enriched")
    void plainFieldIsNotEnriched() {
        assertNull(target(field("sc_name", "string", Map.of())));
        assertNull(target(field("sc_name", "string", null)));
    }

    private String[] displayExpr(String targetModelCode, String displayField) {
        return (String[]) ReflectionTestUtils.invokeMethod(
                service, "resolveDisplayColumnExpression", Optional.empty(), targetModelCode, displayField);
    }

    @Test
    @DisplayName("system-table reference always uses the safe COALESCE display expression, ignoring any configured displayField")
    void systemTableAlwaysUsesCoalesceRegardlessOfDisplayField() {
        // A configured displayField that is not a real ab_user column (username, displayName) must
        // NOT be spliced into the SQL as a raw column — it would fail the enrichment query. All
        // values, including null and real columns, resolve to the COALESCE expression aliased as
        // display_value. Deleting the system-table branch in resolveDisplayColumnExpression fails
        // this test (the bogus values would come back as raw columns).
        for (String df : new String[] {null, "username", "displayName", "nick_name", "email"}) {
            String[] r = displayExpr("sys_user", df);
            assertEquals("display_value", r[1], "alias for displayField=" + df);
            assertTrue(r[0].startsWith("COALESCE("), "expression for displayField=" + df + " was " + r[0]);
            assertFalse(r[0].contains("username"), "must not leak a raw username column for displayField=" + df);
        }
    }

    @Test
    void aliasesShareOneBoundLookupOnlyAfterCheckingEachDisplayMask() {
        var fields = List.of("owner", "reviewer", "sensitive").stream().map(code -> {
            var f = field(code, "reference", Map.of("refTarget", Map.of(
                    "targetEntity", code.equals("owner") ? "sys_user" : "ns_user",
                    "displayField", code.equals("sensitive") ? "email" : "name")));
            f.setColumnName(code);
            return f;
        }).toList();
        when(metadataService.getModelDefinition("ledger")).thenReturn(Optional.of(
                ModelDefinition.builder().code("ledger").fields(fields).build()));
        when(dataPermissionEngine.getFieldMaskRules(1L, "sys_user", 2L)).thenReturn(List.of());
        when(dataPermissionEngine.getFieldMaskRules(1L, "ns_user", 2L)).thenReturn(List.of(
                com.auraboot.framework.meta.dto.FieldMaskRule.builder().fieldCode("email").build()));
        when(dynamicDataMapper.selectByQuery(org.mockito.ArgumentMatchers.anyString(), anyMap()))
                .thenReturn(List.of(Map.of("pid","a","display_value","Alice"),
                        Map.of("pid","b","display_value","Bob")));
        var row = new HashMap<String, Object>(Map.of("owner","a","reviewer","b","sensitive","a"));
        ReflectionTestUtils.invokeMethod(service, "enrichReferenceDisplayFields", "ledger", List.of(row));
        assertEquals("Alice", row.get("owner_display"));
        assertEquals("Bob", row.get("reviewer_display"));
        assertFalse(row.containsKey("sensitive_display"));
        verify(dynamicDataMapper).selectByQuery(argThat(sql -> sql.contains("FROM ab_user")),
                argThat(args -> args.size() == 2));
    }

    @Test
    void repeatedSystemTargetUsesOneUnionForOneHundredRows() {
        var fields = List.of("owner", "reviewer").stream().map(code -> {
            var f = field(code, "reference", Map.of("refTarget", Map.of(
                    "targetEntity", "sys_user", "displayField", "displayName")));
            f.setColumnName(code);
            return f;
        }).toList();
        when(metadataService.getModelDefinition("ledger")).thenReturn(Optional.of(
                ModelDefinition.builder().code("ledger").fields(fields).build()));
        when(dataPermissionEngine.getFieldMaskRules(1L, "sys_user", 2L)).thenReturn(List.of());
        when(dynamicDataMapper.selectByQuery(org.mockito.ArgumentMatchers.anyString(), anyMap())).thenReturn(List.of(
                Map.of("pid", "a", "display_value", "Alice"), Map.of("pid", "b", "display_value", "Bob")));
        List<Map<String, Object>> rows = new ArrayList<>();
        for (int i = 0; i < 100; i++) rows.add(new java.util.HashMap<>(Map.of("owner", "a", "reviewer", "b")));
        ReflectionTestUtils.invokeMethod(service, "enrichReferenceDisplayFields", "ledger", rows);
        verify(dynamicDataMapper).selectByQuery(argThat(sql -> sql.contains("#{params.ref0},#{params.ref1}")),
                argThat(args -> args.size() == 2 && args.containsValue("a") && args.containsValue("b")));
        assertEquals("Alice", rows.getFirst().get("owner_display"));
        assertEquals("Bob", rows.getLast().get("reviewer_display"));
    }

    @Test
    @DisplayName("configured displayName on sys_user uses the canonical physical display expression")
    void systemUserLogicalDisplayNameNeverBecomesAnUnvalidatedColumn() {
        FieldDefinition owner = field("crm_acc_owner", "reference", Map.of(
                "refTarget", Map.of("targetEntity", "sys_user", "displayField", "displayName")));
        owner.setColumnName("crm_acc_owner");
        ModelDefinition source = ModelDefinition.builder()
                .code("crm_account_common")
                .tableName("mt_crm_account_common")
                .fields(List.of(owner))
                .build();
        when(metadataService.getModelDefinition("crm_account_common")).thenReturn(Optional.of(source));
        when(dataPermissionEngine.getFieldMaskRules(1L, "sys_user", 2L)).thenReturn(List.of());
        when(dynamicDataMapper.selectByQuery(argThat(sql ->
                        sql.contains("COALESCE(NULLIF(nick_name, ''), NULLIF(user_name, ''), email) AS display_value")
                                && !sql.contains(" displayName ")), anyMap()))
                .thenReturn(List.of(Map.of("pid", "owner-1", "display_value", "Alice")));

        Map<String, Object> record = new HashMap<>();
        record.put("crm_acc_owner", "owner-1");
        List<Map<String, Object>> records = new ArrayList<>(List.of(record));
        ReflectionTestUtils.invokeMethod(service, "enrichReferenceDisplayFields",
                "crm_account_common", records);

        assertEquals("Alice", record.get("crm_acc_owner_display"));
        verify(dynamicDataMapper).selectByQuery(argThat(sql -> sql.contains(" AS display_value")), anyMap());
        verify(metadataService, never()).getModelDefinition("sys_user");
    }

    @Test
    @DisplayName("business reference display is suppressed when the caller cannot read the target model")
    void targetModelReadDenialSuppressesReferenceDisplay() {
        String targetModelCode = "crm_customer_request";
        FieldDefinition requestRef = field("crm_qdp_request_id", "reference", Map.of(
                "refTarget", Map.of(
                        "targetEntity", targetModelCode,
                        "valueField", "pid",
                        "displayField", "crm_cr_title")));
        requestRef.setColumnName("crm_qdp_request_id");
        ModelDefinition source = ModelDefinition.builder()
                .code("pcba_qdp_release")
                .tableName("mt_pcba_qdp_release")
                .fields(List.of(requestRef))
                .build();
        when(metadataService.getModelDefinition("pcba_qdp_release")).thenReturn(Optional.of(source));
        when(applicationContext.getBean(PermissionFacade.class)).thenReturn(permissionFacade);
        when(permissionFacade.canAction(99L, targetModelCode, "read")).thenReturn(false);

        Map<String, Object> record = new HashMap<>();
        record.put("crm_qdp_request_id", "request-1");
        ReflectionTestUtils.invokeMethod(service, "enrichReferenceDisplayFields",
                "pcba_qdp_release", new ArrayList<>(List.of(record)));

        assertFalse(record.containsKey("crm_qdp_request_id_display"));
        verify(dynamicDataMapper, never()).selectByQuery(argThat(sql -> true), anyMap());
    }

    @Test
    @DisplayName("empty business references skip target authorization and metadata lookup")
    void emptyBusinessReferenceSkipsTargetLookup() {
        String targetModelCode = "crm_customer_request";
        FieldDefinition requestRef = field("crm_qdp_request_id", "reference", Map.of(
                "refTarget", Map.of(
                        "targetEntity", targetModelCode,
                        "valueField", "pid",
                        "displayField", "crm_cr_title")));
        requestRef.setColumnName("crm_qdp_request_id");
        ModelDefinition source = ModelDefinition.builder()
                .code("pcba_qdp_release")
                .tableName("mt_pcba_qdp_release")
                .fields(List.of(requestRef))
                .build();
        when(metadataService.getModelDefinition("pcba_qdp_release")).thenReturn(Optional.of(source));

        ReflectionTestUtils.invokeMethod(service, "enrichReferenceDisplayFields",
                "pcba_qdp_release", new ArrayList<>(List.of(new HashMap<>())));

        verify(applicationContext, never()).getBean(PermissionFacade.class);
        verify(metadataService, never()).getModelDefinition(targetModelCode);
        verify(dataPermissionEngine, never()).buildRowFilter(1L, targetModelCode, 2L);
        verify(dataPermissionEngine, never()).getFieldMaskRules(1L, targetModelCode, 2L);
        verify(dynamicDataMapper, never()).selectByQuery(argThat(sql -> true), anyMap());
    }

    @Test
    @DisplayName("business reference display query applies the target model row filter")
    void targetModelRowScopeRestrictsReferenceDisplay() {
        String targetModelCode = "crm_customer_request";
        FieldDefinition requestRef = field("crm_qdp_request_id", "reference", Map.of(
                "refTarget", Map.of(
                        "targetEntity", targetModelCode,
                        "valueField", "pid",
                        "displayField", "crm_cr_title")));
        requestRef.setColumnName("crm_qdp_request_id");
        ModelDefinition source = ModelDefinition.builder()
                .code("pcba_qdp_release")
                .tableName("mt_pcba_qdp_release")
                .fields(List.of(requestRef))
                .build();
        ModelDefinition target = targetModel(targetModelCode, "crm_cr_title", "mt_crm_customer_request");
        when(metadataService.getModelDefinition("pcba_qdp_release")).thenReturn(Optional.of(source));
        when(metadataService.getModelDefinition(targetModelCode)).thenReturn(Optional.of(target));
        when(applicationContext.getBean(PermissionFacade.class)).thenReturn(permissionFacade);
        when(permissionFacade.canAction(99L, targetModelCode, "read")).thenReturn(true);
        when(dataPermissionEngine.buildRowFilter(1L, targetModelCode, 2L))
                .thenReturn("AND created_by = 2");
        when(dataPermissionEngine.getFieldMaskRules(1L, targetModelCode, 2L)).thenReturn(List.of());
        when(dynamicDataMapper.selectByQuery(argThat(sql -> sql.contains("AND created_by = 2")), anyMap()))
                .thenReturn(List.of(Map.of("pid", "request-1", "crm_cr_title", "Authorized request")));

        Map<String, Object> record = new HashMap<>();
        record.put("crm_qdp_request_id", "request-1");
        ReflectionTestUtils.invokeMethod(service, "enrichReferenceDisplayFields",
                "pcba_qdp_release", new ArrayList<>(List.of(record)));

        assertEquals("Authorized request", record.get("crm_qdp_request_id_display"));
        verify(dynamicDataMapper).selectByQuery(
                argThat(sql -> sql.contains("AND created_by = 2")), anyMap());
    }

    @Test void requiredReferenceDisplayUsesEachExactSetAndNeverTheGlobalPredicate() {
        String sourceCode="fixture_display_source",targetCode="fixture_bundle";
        String a=RequiredReadReferencesTest.id(9),b=RequiredReadReferencesTest.id(10);
        var ref=field("target_ref","reference",Map.of("refTarget",Map.of("targetEntity",targetCode,"valueField","pid","displayField","title")));
        ref.setColumnName("target_ref");
        var source=ModelDefinition.builder().code(sourceCode).tableName("mt_fixture_display_source").fields(List.of(ref)).build();
        var target=RequiredReadReferencesTest.model(10);var targetFields=new ArrayList<>(target.getFields());
        targetFields.add(FieldDefinition.builder().code("title").columnName("title").dataType("string").build());target.setFields(targetFields);
        when(metadataService.getModelDefinition(sourceCode)).thenReturn(Optional.of(source));
        when(metadataService.getModelDefinition(targetCode)).thenReturn(Optional.of(target));
        when(applicationContext.getBean(PermissionFacade.class)).thenReturn(permissionFacade);
        when(permissionFacade.canAction(99L,targetCode,"read")).thenReturn(true);
        when(dataPermissionEngine.buildRowFilterForRecords(1L,targetCode,2L,java.util.Set.of(a))).thenReturn("AND pid IN ('"+a+"')");
        when(dataPermissionEngine.buildRowFilterForRecords(1L,targetCode,2L,java.util.Set.of(b))).thenReturn("AND 1 = 0");
        when(dataPermissionEngine.getFieldMaskRules(1L,targetCode,2L)).thenReturn(List.of());
        when(dynamicDataMapper.selectByQuery(argThat(sql -> sql.contains("FROM mt_fixture_bundle")),anyMap()))
                .thenAnswer(call -> ((String)call.getArgument(0)).contains("AND 1 = 0") ? List.of() : List.of(Map.of("pid",a,"title","Authorized target")));
        var first=new HashMap<String,Object>();first.put("target_ref",a);var second=new HashMap<String,Object>();second.put("target_ref",b);
        try(var ignored=DynamicDataQueryScope.open()) {
            ReflectionTestUtils.invokeMethod(service,"enrichReferenceDisplayFields",sourceCode,new ArrayList<>(List.of(first)));
            ReflectionTestUtils.invokeMethod(service,"enrichReferenceDisplayFields",sourceCode,new ArrayList<>(List.of(second)));
        }
        assertEquals("Authorized target",first.get("target_ref_display"));assertNull(second.get("target_ref_display"));
        verify(dataPermissionEngine).buildRowFilterForRecords(1L,targetCode,2L,java.util.Set.of(a));
        verify(dataPermissionEngine).buildRowFilterForRecords(1L,targetCode,2L,java.util.Set.of(b));
        verify(dataPermissionEngine,never()).buildRowFilter(1L,targetCode,2L);
    }

    @Test
    @DisplayName("field options fail with 403 before SQL when target model read is denied")
    void fieldOptionsDenyBeforeQueryWithoutTargetModelRead() {
        ReferenceModels models = referenceModels();
        when(metadataService.getModelDefinition(models.source().getCode()))
                .thenReturn(Optional.of(models.source()));
        when(metadataService.getModelDefinition(models.target().getCode()))
                .thenReturn(Optional.of(models.target()));
        when(applicationContext.getBean(PermissionFacade.class)).thenReturn(permissionFacade);
        when(permissionFacade.canAction(99L, models.target().getCode(), "read")).thenReturn(false);

        BusinessException denied = org.junit.jupiter.api.Assertions.assertThrows(
                BusinessException.class,
                () -> service.getFieldOptions(
                        models.source().getCode(), "customer_request_id", FieldOptionRequest.builder().build()));

        assertEquals(ResponseCode.FORBIDDEN, denied.getResponseCode());
        verify(dynamicDataMapper, never()).selectByQuery(argThat(sql -> true), anyMap());
    }

    @Test
    @DisplayName("field options fail closed before SQL when target authorization cannot be evaluated")
    void fieldOptionsFailClosedWhenTargetAuthorizationErrors() {
        ReferenceModels models = referenceModels();
        when(metadataService.getModelDefinition(models.source().getCode()))
                .thenReturn(Optional.of(models.source()));
        when(metadataService.getModelDefinition(models.target().getCode()))
                .thenReturn(Optional.of(models.target()));
        when(applicationContext.getBean(PermissionFacade.class)).thenReturn(permissionFacade);
        when(permissionFacade.canAction(99L, models.target().getCode(), "read"))
                .thenThrow(new IllegalStateException("permission backend unavailable"));

        BusinessException denied = org.junit.jupiter.api.Assertions.assertThrows(
                BusinessException.class,
                () -> service.getFieldOptions(
                        models.source().getCode(), "customer_request_id", FieldOptionRequest.builder().build()));

        assertEquals(ResponseCode.FORBIDDEN, denied.getResponseCode());
        verify(dynamicDataMapper, never()).selectByQuery(argThat(sql -> true), anyMap());
    }

    @Test
    @DisplayName("field options apply target model read permission and row scope")
    void fieldOptionsApplyTargetModelReadAndRowScope() {
        ReferenceModels models = referenceModels();
        when(metadataService.getModelDefinition(models.source().getCode()))
                .thenReturn(Optional.of(models.source()));
        when(metadataService.getModelDefinition(models.target().getCode()))
                .thenReturn(Optional.of(models.target()));
        when(applicationContext.getBean(PermissionFacade.class)).thenReturn(permissionFacade);
        when(permissionFacade.canAction(99L, models.target().getCode(), "read")).thenReturn(true);
        when(dataPermissionEngine.buildRowFilter(1L, models.target().getCode(), 2L))
                .thenReturn("AND created_by = 2");
        when(dynamicDataMapper.selectByQuery(
                argThat(sql -> sql.contains("AND created_by = 2")), anyMap()))
                .thenReturn(List.of(Map.of("pid", "request-1", "crm_cr_title", "Authorized request")));

        List<FieldOption> options = service.getFieldOptions(
                models.source().getCode(), "customer_request_id", FieldOptionRequest.builder().build());

        assertEquals(1, options.size());
        assertEquals("request-1", options.getFirst().getValue());
        assertEquals("Authorized request", options.getFirst().getLabel());
        verify(dynamicDataMapper).selectByQuery(
                argThat(sql -> sql.contains("AND created_by = 2")), anyMap());
    }

    private ReferenceModels referenceModels() {
        String targetModelCode = "crm_customer_request";
        FieldDefinition requestRef = field("customer_request_id", "reference", Map.of(
                "refTarget", Map.of(
                        "targetEntity", targetModelCode,
                        "valueField", "pid",
                        "displayField", "crm_cr_title")));
        requestRef.setColumnName("customer_request_id");
        ModelDefinition source = ModelDefinition.builder()
                .code("pcba_qdp_release")
                .tableName("mt_pcba_qdp_release")
                .fields(List.of(requestRef))
                .build();
        return new ReferenceModels(
                source,
                targetModel(targetModelCode, "crm_cr_title", "mt_crm_customer_request"));
    }

    private ModelDefinition targetModel(String code, String displayField, String tableName) {
        FieldDefinition pid = field("pid", "string", Map.of());
        pid.setColumnName("pid");
        FieldDefinition title = field(displayField, "string", Map.of());
        title.setColumnName(displayField);
        return ModelDefinition.builder()
                .code(code)
                .tableName(tableName)
                .fields(List.of(pid, title))
                .build();
    }

    private record ReferenceModels(ModelDefinition source, ModelDefinition target) {
    }
}
