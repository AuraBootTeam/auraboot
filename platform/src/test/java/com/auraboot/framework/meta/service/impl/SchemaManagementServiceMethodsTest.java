package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.meta.ddl.DdlDialect;
import com.auraboot.framework.meta.ddl.DdlDialectProvider;
import com.auraboot.framework.meta.ddl.PostgresDdlDialect;
import com.auraboot.framework.meta.ddl.TableMetadataService;
import com.auraboot.framework.meta.dto.*;
import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import com.auraboot.framework.meta.service.MetaModelService;
import com.auraboot.framework.meta.service.MultiTenantIndexManager;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.InjectMocks;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.mockito.junit.jupiter.MockitoSettings;
import org.mockito.quality.Strictness;
import org.springframework.test.util.ReflectionTestUtils;

import java.util.ArrayList;
import java.util.List;
import java.util.Optional;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;
import static org.mockito.Mockito.withSettings;

/**
 * SchemaManagementService方法实现测试
 * 
 * 测试Task 9实现的方法:
 * - addFieldToModel
 * - removeFieldFromModel
 * - updateModelField
 * - createFieldIndex
 * - dropFieldIndex
 * - compareModelWithTable
 * 
 * @author AuraBoot Team
 * @since 2.2.0
 */
@ExtendWith(MockitoExtension.class)
@MockitoSettings(strictness = Strictness.LENIENT)
@DisplayName("Task 9: Schema管理方法实现测试")
class SchemaManagementServiceMethodsTest {

    @Mock
    private MetaModelService metaModelService;

    @Mock
    private DynamicDataMapper dynamicDataMapper;

    @Mock
    private DdlDialectProvider ddlDialectProvider;

    @Mock
    private TableMetadataService tableMetadataService;

    @Mock
    private MultiTenantIndexManager multiTenantIndexManager;

    @Mock
    private DdlDialect ddlDialect;

    @Mock
    private FieldDeletionGuard fieldDeletionGuard;

    @InjectMocks
    private SchemaManagementServiceImpl schemaManagementService;

    private ModelDefinition testModel;
    private FieldDefinition testField;

    @BeforeEach
    void setUp() {
        // 准备测试数据
        testField = FieldDefinition.builder()
                .code("test_field")
                .columnName("test_column")
                .dataType("string")
                .required(false)
                .unique(false)
                .primaryKey(false)
                .defaultValue(null)
                .build();

        List<FieldDefinition> fields = new ArrayList<>();
        fields.add(testField);

        testModel = ModelDefinition.builder()
                .code("test_model")
                .tableName("tb_test")
                .fields(fields)
                .build();

        // 配置DDL方言
        when(ddlDialectProvider.getDialect()).thenReturn(ddlDialect);
        when(ddlDialect.mapDataType(any())).thenReturn("VARCHAR(255)");
        when(ddlDialect.formatDefaultValue(any(), any())).thenReturn("'default'");
        when(ddlDialect.getName()).thenReturn("MySQL");
        when(tableMetadataService.columnExists("tb_test", "row_version")).thenReturn(true);
        when(tableMetadataService.isColumnNullable("tb_test", "row_version")).thenReturn(false);
    }


    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(strings = {"skip", "view", "namedQuery", "endpoint", "sqlView", "inline"})
    void metadataOnlyModelsNeverExecuteCreateOrSyncDdl(String kind) {
        if ("skip".equals(kind)) {
            testModel.setExtension(java.util.Map.of("skipTableCreation", true));
        } else if ("view".equals(kind)) {
            testModel.setModelType("view");
        } else {
            testModel.setSourceType(kind);
        }
        when(metaModelService.getModelDefinitionFromDb("test_model"))
                .thenReturn(Optional.of(testModel));
        SchemaOperationResult created = schemaManagementService.createTableByModel("test_model");
        assertTrue(created.getSuccess(), "metadata-only creation must not request DDL");
        SchemaOperationResult synced = schemaManagementService.updateTableByModel("test_model");
        assertTrue(synced.getSuccess(), "metadata-only field reimport must not request DDL");
        assertEquals(SchemaOperationResult.SchemaOperationType.CREATE_TABLE, created.getOperationType());
        assertEquals(SchemaOperationResult.SchemaOperationType.SYNC_SCHEMA, synced.getOperationType());
        verifyNoInteractions(dynamicDataMapper);
        verify(tableMetadataService, never()).tableExists(anyString());
    }

    @Test
    @DisplayName("createTableByModel - skips DDL for externally managed platform tables")
    void testCreateTableByModel_ExternallyManagedTableSkipsDdl() {
        testModel.setTableName("ab_page_schema");
        when(metaModelService.getModelDefinitionFromDb("test_model"))
                .thenReturn(Optional.of(testModel));
        when(tableMetadataService.tableExists("ab_page_schema")).thenReturn(true);

        SchemaOperationResult result = schemaManagementService.createTableByModel("test_model");

        assertTrue(result.getSuccess());
        assertEquals(SchemaOperationResult.SchemaOperationType.CREATE_TABLE, result.getOperationType());
        assertEquals("Externally managed table; schema sync skipped", result.getMessage());
        verify(dynamicDataMapper, never()).createTable(anyString());
        verify(dynamicDataMapper, never()).alterTable(anyString());
    }

    @Test
    @DisplayName("syncModelToTable - skips DDL for externally managed platform tables")
    void testSyncModelToTable_ExternallyManagedTableSkipsDdl() {
        testModel.setTableName("ab_page_schema");
        when(metaModelService.getModelDefinitionFromDb("test_model"))
                .thenReturn(Optional.of(testModel));
        when(tableMetadataService.tableExists("ab_page_schema")).thenReturn(true);

        SchemaOperationResult result = schemaManagementService.syncModelToTable("test_model", null);

        assertTrue(result.getSuccess());
        assertEquals(SchemaOperationResult.SchemaOperationType.SYNC_SCHEMA, result.getOperationType());
        assertEquals("Externally managed table; schema sync skipped", result.getMessage());
        verify(dynamicDataMapper, never()).createTable(anyString());
        verify(dynamicDataMapper, never()).alterTable(anyString());
    }

    @Test
    @DisplayName("createTableByModel - dynamic tables include a mandatory row_version")
    void testCreateTableByModel_IncludesRowVersion() {
        when(metaModelService.getModelDefinitionFromDb("test_model"))
                .thenReturn(Optional.of(testModel));
        when(tableMetadataService.tableExists("tb_test")).thenReturn(false);
        when(ddlDialect.getTimestampType()).thenReturn("TIMESTAMP");
        when(ddlDialect.getVarcharType(anyInt())).thenReturn("VARCHAR(255)");
        when(ddlDialect.getTableSuffix()).thenReturn("");

        SchemaOperationResult result = schemaManagementService.createTableByModel("test_model");

        assertTrue(result.getSuccess());
        ArgumentCaptor<String> ddlCaptor = ArgumentCaptor.forClass(String.class);
        verify(dynamicDataMapper).createTable(ddlCaptor.capture());
        assertTrue(ddlCaptor.getValue().contains("row_version INTEGER NOT NULL DEFAULT 1"),
                ddlCaptor.getValue());
    }

    @Test
    @DisplayName("createTableByModel - explicit DSL row_version cannot weaken the platform invariant")
    void testCreateTableByModel_ExplicitRowVersionUsesSystemDefinition() {
        FieldDefinition explicitRowVersion = FieldDefinition.builder()
                .code("row_version")
                .columnName("row_version")
                .dataType("integer")
                .required(false)
                .defaultValue("0")
                .build();
        testModel.setFields(List.of(testField, explicitRowVersion));
        when(metaModelService.getModelDefinitionFromDb("test_model"))
                .thenReturn(Optional.of(testModel));
        when(tableMetadataService.tableExists("tb_test")).thenReturn(false);
        when(ddlDialect.getTimestampType()).thenReturn("TIMESTAMP");
        when(ddlDialect.getVarcharType(anyInt())).thenReturn("VARCHAR(255)");
        when(ddlDialect.getTableSuffix()).thenReturn("");

        SchemaOperationResult result = schemaManagementService.createTableByModel("test_model");

        assertTrue(result.getSuccess());
        ArgumentCaptor<String> ddlCaptor = ArgumentCaptor.forClass(String.class);
        verify(dynamicDataMapper).createTable(ddlCaptor.capture());
        String ddl = ddlCaptor.getValue();
        assertEquals(1, ddl.split("row_version", -1).length - 1, ddl);
        assertTrue(ddl.contains("row_version INTEGER NOT NULL DEFAULT 1"), ddl);
        assertFalse(ddl.contains("row_version VARCHAR"), ddl);
        assertFalse(ddl.contains("row_version INTEGER DEFAULT 0"), ddl);
    }

    @Test
    @DisplayName("syncModelToTable - existing dynamic tables receive row_version")
    void testSyncModelToTable_AddsMissingRowVersion() {
        when(metaModelService.getModelDefinitionFromDb("test_model"))
                .thenReturn(Optional.of(testModel));
        when(tableMetadataService.tableExists("tb_test")).thenReturn(true);
        when(tableMetadataService.columnExists("tb_test", "row_version")).thenReturn(false);
        when(tableMetadataService.columnExists("tb_test", "test_column")).thenReturn(true);
        when(tableMetadataService.getColumnTypeDefinition("tb_test", "test_column"))
                .thenReturn("VARCHAR(255)");
        when(tableMetadataService.isColumnNullable("tb_test", "test_column")).thenReturn(true);

        SchemaOperationResult result = schemaManagementService.syncModelToTable("test_model", null);

        assertTrue(result.getSuccess());
        assertNotNull(result.getExecutedDDL());
        assertTrue(result.getExecutedDDL().contains(
                "ALTER TABLE tb_test ADD COLUMN IF NOT EXISTS row_version INTEGER NOT NULL DEFAULT 1"));
    }

    @Test
    @DisplayName("syncModelToTable - repairs nullable row_version and its default before CAS traffic")
    void testSyncModelToTable_RepairsExistingRowVersionInvariant() {
        when(metaModelService.getModelDefinitionFromDb("test_model"))
                .thenReturn(Optional.of(testModel));
        when(tableMetadataService.tableExists("tb_test")).thenReturn(true);
        when(tableMetadataService.columnExists("tb_test", "row_version")).thenReturn(true);
        when(tableMetadataService.isColumnNullable("tb_test", "row_version")).thenReturn(true);
        when(tableMetadataService.columnExists("tb_test", "test_column")).thenReturn(true);
        when(tableMetadataService.getColumnTypeDefinition("tb_test", "test_column"))
                .thenReturn("VARCHAR(255)");
        when(tableMetadataService.isColumnNullable("tb_test", "test_column")).thenReturn(true);
        when(ddlDialect.getName()).thenReturn("PostgreSQL");

        SchemaSyncOptions dryRun = SchemaSyncOptions.builder()
                .syncMode(SchemaSyncOptions.SyncMode.DRY_RUN)
                .build();
        SchemaOperationResult result = schemaManagementService.syncModelToTable("test_model", dryRun);

        assertTrue(result.getSuccess());
        assertNotNull(result.getExecutedDDL());
        assertTrue(result.getExecutedDDL().contains(
                "UPDATE tb_test SET row_version = 1 WHERE row_version IS NULL"));
        assertTrue(result.getExecutedDDL().contains(
                "ALTER TABLE tb_test ALTER COLUMN row_version SET NOT NULL"));
        assertTrue(result.getExecutedDDL().contains(
                "ALTER TABLE tb_test ALTER COLUMN row_version SET DEFAULT 1"));
    }

    @Test
    void syncLeavesAnAlreadyCorrectRowVersionDefaultUnchanged() {
        when(metaModelService.getModelDefinitionFromDb("test_model")).thenReturn(Optional.of(testModel));
        when(tableMetadataService.tableExists("tb_test")).thenReturn(true);
        when(tableMetadataService.columnExists("tb_test", "test_column")).thenReturn(true);
        when(tableMetadataService.getColumnTypeDefinition("tb_test", "test_column")).thenReturn("VARCHAR(255)");
        when(tableMetadataService.isColumnNullable("tb_test", "test_column")).thenReturn(true);
        when(ddlDialect.getName()).thenReturn("PostgreSQL");
        when(tableMetadataService.hasPostgresIntegerDefaultOne("tb_test", "row_version")).thenReturn(true);
        SchemaOperationResult result = schemaManagementService.syncModelToTable("test_model", SchemaSyncOptions.builder()
                .syncMode(SchemaSyncOptions.SyncMode.DRY_RUN).build());
        assertTrue(result.getSuccess());
        assertEquals("No schema changes required", result.getMessage());
        verifyNoInteractions(dynamicDataMapper);
    }

    @Test
    void syncStillRepairsAWrongDefaultOnANonNullableRowVersion() {
        when(metaModelService.getModelDefinitionFromDb("test_model")).thenReturn(Optional.of(testModel));
        when(tableMetadataService.tableExists("tb_test")).thenReturn(true);
        when(tableMetadataService.columnExists("tb_test", "test_column")).thenReturn(true);
        when(tableMetadataService.getColumnTypeDefinition("tb_test", "test_column")).thenReturn("VARCHAR(255)");
        when(tableMetadataService.isColumnNullable("tb_test", "test_column")).thenReturn(true);
        when(ddlDialect.getName()).thenReturn("PostgreSQL");
        SchemaOperationResult result = schemaManagementService.syncModelToTable("test_model", SchemaSyncOptions.builder()
                .syncMode(SchemaSyncOptions.SyncMode.DRY_RUN).build());
        assertTrue(result.getSuccess());
        assertEquals(List.of("ALTER TABLE tb_test ALTER COLUMN row_version SET DEFAULT 1"), result.getExecutedDDL());
        verifyNoInteractions(dynamicDataMapper);
    }

    // ==================== addFieldToModel 测试 ====================

    @Test
    void syncRemovesOnlyGeneratedSingleColumnUniquenessWhenModelDisablesIt() {
        when(metaModelService.getModelDefinitionFromDb("test_model")).thenReturn(Optional.of(testModel));
        when(tableMetadataService.tableExists("tb_test")).thenReturn(true);
        when(tableMetadataService.columnExists(anyString(), anyString())).thenReturn(true);
        when(tableMetadataService.getColumnTypeDefinition("tb_test", "test_column")).thenReturn("VARCHAR(255)");
        when(tableMetadataService.isColumnNullable(anyString(), anyString())).thenReturn(true);
        when(ddlDialect.getName()).thenReturn("PostgreSQL");
        when(tableMetadataService.hasGeneratedSingleColumnUniqueConstraint("tb_test", "test_column"))
                .thenReturn(true);
        when(tableMetadataService.hasGeneratedTenantUniqueIndex("tb_test", "test_column")).thenReturn(true);
        SchemaSyncOptions dryRun = SchemaSyncOptions.builder().syncMode(SchemaSyncOptions.SyncMode.DRY_RUN).build();

        var relaxed = schemaManagementService.syncModelToTable("test_model", dryRun);
        assertTrue(relaxed.getSuccess());
        assertTrue(relaxed.getExecutedDDL().contains(
                "ALTER TABLE tb_test DROP CONSTRAINT IF EXISTS tb_test_test_column_key"));
        assertTrue(relaxed.getExecutedDDL().contains(
                "DROP INDEX IF EXISTS idx_tb_test_test_column_tenant_unique"));
        verify(dynamicDataMapper, never()).alterTable(anyString());

        testField.setUnique(true);
        var retained = schemaManagementService.syncModelToTable("test_model", dryRun);
        assertTrue(retained.getExecutedDDL().stream().noneMatch(sql -> sql.contains("DROP ")));

        testField.setUnique(false);
        when(tableMetadataService.hasGeneratedSingleColumnUniqueConstraint("tb_test", "test_column"))
                .thenReturn(false);
        when(tableMetadataService.hasGeneratedTenantUniqueIndex("tb_test", "test_column")).thenReturn(false);
        var unmanaged = schemaManagementService.syncModelToTable("test_model", dryRun);
        assertTrue(unmanaged.getExecutedDDL().stream().noneMatch(sql -> sql.contains("DROP ")));
    }

    @Test
    @DisplayName("addFieldToModel - 成功添加字段")
    void testAddFieldToModel_Success() {
        // Given — addFieldToModel uses getModelDefinitionFromDb (bypasses cache)
        // and reads fields from the model's field list directly
        when(metaModelService.getModelDefinitionFromDb("test_model"))
                .thenReturn(Optional.of(testModel));
        when(tableMetadataService.tableExists("tb_test")).thenReturn(true);
        when(tableMetadataService.columnExists("tb_test", "test_column")).thenReturn(false);
        when(dynamicDataMapper.alterTable(anyString())).thenReturn(0);

        // When
        SchemaOperationResult result = schemaManagementService.addFieldToModel("test_model", "test_field");

        // Then
        assertTrue(result.getSuccess());
        assertEquals(SchemaOperationResult.SchemaOperationType.ADD_FIELD, result.getOperationType());
        assertEquals("test_model", result.getModelCode());
        assertEquals("tb_test", result.getTableName());
        assertNotNull(result.getExecutedDDL());
        assertEquals(1, result.getExecutedDDL().size());
        assertTrue(result.getExecutedDDL().get(0).contains("ALTER TABLE"));
        assertTrue(result.getExecutedDDL().get(0).contains("ADD COLUMN"));

        verify(dynamicDataMapper, times(1)).alterTable(anyString());
    }

    @Test
    @DisplayName("addFieldToModel - 列已存在")
    void testAddFieldToModel_ColumnAlreadyExists() {
        // Given — addFieldToModel uses getModelDefinitionFromDb (bypasses cache)
        when(metaModelService.getModelDefinitionFromDb("test_model"))
                .thenReturn(Optional.of(testModel));
        when(tableMetadataService.tableExists("tb_test")).thenReturn(true);
        when(tableMetadataService.columnExists("tb_test", "test_column")).thenReturn(true);

        // When
        SchemaOperationResult result = schemaManagementService.addFieldToModel("test_model", "test_field");

        // Then
        assertTrue(result.getSuccess());
        assertEquals("Column already exists", result.getMessage());

        verify(dynamicDataMapper, never()).alterTable(anyString());
    }

    @Test
    @DisplayName("addFieldToModel - 模型不存在")
    void testAddFieldToModel_ModelNotFound() {
        // Given — addFieldToModel uses getModelDefinitionFromDb (bypasses cache)
        when(metaModelService.getModelDefinitionFromDb("test_model"))
                .thenReturn(Optional.empty());

        // When
        SchemaOperationResult result = schemaManagementService.addFieldToModel("test_model", "test_field");

        // Then
        assertFalse(result.getSuccess());
        assertNotNull(result.getErrorMessage());
        assertTrue(result.getErrorMessage().contains("Model not found"));
    }

    @Test
    @DisplayName("addFieldToModel - 表不存在")
    void testAddFieldToModel_TableNotExists() {
        // Given — addFieldToModel uses getModelDefinitionFromDb (bypasses cache)
        when(metaModelService.getModelDefinitionFromDb("test_model"))
                .thenReturn(Optional.of(testModel));
        when(tableMetadataService.tableExists("tb_test")).thenReturn(false);

        // When
        SchemaOperationResult result = schemaManagementService.addFieldToModel("test_model", "test_field");

        // Then
        assertFalse(result.getSuccess());
        assertNotNull(result.getErrorMessage());
        assertTrue(result.getErrorMessage().contains("Table does not exist"));
    }

    @Test
    @DisplayName("syncModelToTable - 已存在列类型漂移时应生成 ALTER COLUMN TYPE")
    void testSyncModelToTable_TypeDriftGeneratesAlterColumnType() {
        testField = FieldDefinition.builder()
                .code("test_field")
                .columnName("test_column")
                .dataType("decimal")
                .precision(19)
                .scale(2)
                .required(false)
                .build();
        testModel.setFields(List.of(testField));

        when(metaModelService.getModelDefinitionFromDb("test_model"))
                .thenReturn(Optional.of(testModel));
        when(tableMetadataService.tableExists("tb_test")).thenReturn(true);
        when(tableMetadataService.columnExists("tb_test", "test_column")).thenReturn(true);
        when(tableMetadataService.getColumnTypeDefinition("tb_test", "test_column"))
                .thenReturn("DECIMAL(2,2)");
        when(tableMetadataService.isColumnNullable("tb_test", "test_column")).thenReturn(true);
        when(ddlDialect.mapDataType(testField)).thenReturn("DECIMAL(19,2)");
        when(dynamicDataMapper.alterTable(anyString())).thenReturn(0);

        SchemaOperationResult result = schemaManagementService.syncModelToTable("test_model", null);

        assertTrue(result.getSuccess());
        assertNotNull(result.getExecutedDDL());
        assertTrue(result.getExecutedDDL().stream().anyMatch(ddl ->
                ddl.contains("ALTER TABLE tb_test ALTER COLUMN test_column TYPE DECIMAL(19,2)")));
        verify(dynamicDataMapper, atLeastOnce()).alterTable(anyString());
    }

    @Test
    @DisplayName("syncModelToTable - 字符列改为 jsonb 时带上方言给出的 USING 子句")
    void testSyncModelToTable_CharacterToUtfJsonbCarriesUsingClause() {
        // A multiple-file field maps to jsonb; a column created before that is a character type,
        // and PostgreSQL refuses the change without a USING clause.
        testField = FieldDefinition.builder()
                .code("test_field")
                .columnName("test_column")
                .dataType("file")
                .extraProps(java.util.Map.of("multiple", true))
                .required(false)
                .build();
        testModel.setFields(List.of(testField));
        // The clause itself is the dialect's rule (pinned in PostgresDdlDialectTest); what is
        // checked here is that the service appends it. A dialect named PostgreSQL would take the
        // sync into index handling that needs a DataSource, which this test does not have.
        when(ddlDialect.mapDataType(testField)).thenReturn("jsonb");
        when(ddlDialect.getAlterColumnTypeUsing("test_column", "character varying(255)", "jsonb"))
                .thenReturn(" USING NULLIF(test_column, '')::jsonb");

        when(metaModelService.getModelDefinitionFromDb("test_model"))
                .thenReturn(Optional.of(testModel));
        when(tableMetadataService.tableExists("tb_test")).thenReturn(true);
        when(tableMetadataService.columnExists("tb_test", "test_column")).thenReturn(true);
        when(tableMetadataService.getColumnTypeDefinition("tb_test", "test_column"))
                .thenReturn("character varying(255)");
        when(tableMetadataService.isColumnNullable("tb_test", "test_column")).thenReturn(true);
        when(dynamicDataMapper.alterTable(anyString())).thenReturn(0);

        SchemaOperationResult result = schemaManagementService.syncModelToTable("test_model", null);

        assertTrue(result.getSuccess(), "sync failed: " + result.getErrorMessage());
        assertTrue(result.getExecutedDDL().stream().anyMatch(ddl -> ddl.equals(
                "ALTER TABLE tb_test ALTER COLUMN test_column TYPE jsonb USING NULLIF(test_column, '')::jsonb")),
                "executed DDL: " + result.getExecutedDDL());
    }

    // ==================== removeFieldFromModel 测试 ====================

    @Test
    @DisplayName("removeFieldFromModel - 成功移除字段")
    void testRemoveFieldFromModel_Success() {
        // Given
        when(metaModelService.getModelDefinition("test_model"))
                .thenReturn(Optional.of(testModel));
        when(metaModelService.getFieldDefinition("test_model", "test_field"))
                .thenReturn(testField);
        when(tableMetadataService.tableExists("tb_test")).thenReturn(true);
        when(tableMetadataService.columnExists("tb_test", "test_column")).thenReturn(true);
        when(dynamicDataMapper.alterTable(anyString())).thenReturn(0);

        // When
        SchemaOperationResult result = schemaManagementService.removeFieldFromModel("test_model", "test_field");

        // Then
        assertTrue(result.getSuccess());
        assertEquals(SchemaOperationResult.SchemaOperationType.REMOVE_FIELD, result.getOperationType());
        assertNotNull(result.getExecutedDDL());
        assertEquals(1, result.getExecutedDDL().size());
        assertTrue(result.getExecutedDDL().get(0).contains("DROP COLUMN"));
        
        verify(dynamicDataMapper, times(1)).alterTable(anyString());
    }

    @Test
    @DisplayName("removeFieldFromModel - 列不存在")
    void testRemoveFieldFromModel_ColumnNotExists() {
        // Given
        when(metaModelService.getModelDefinition("test_model"))
                .thenReturn(Optional.of(testModel));
        when(metaModelService.getFieldDefinition("test_model", "test_field"))
                .thenReturn(testField);
        when(tableMetadataService.tableExists("tb_test")).thenReturn(true);
        when(tableMetadataService.columnExists("tb_test", "test_column")).thenReturn(false);

        // When
        SchemaOperationResult result = schemaManagementService.removeFieldFromModel("test_model", "test_field");

        // Then
        assertTrue(result.getSuccess());
        assertEquals("Column does not exist", result.getMessage());
        
        verify(dynamicDataMapper, never()).alterTable(anyString());
    }

    @Test
    @DisplayName("removeFieldFromModel - 不能删除主键字段")
    void testRemoveFieldFromModel_CannotRemovePrimaryKey() {
        // Given
        FieldDefinition pkField = FieldDefinition.builder()
                .code("id")
                .columnName("id")
                .dataType("long")
                .primaryKey(true)
                .build();
        
        when(metaModelService.getModelDefinition("test_model"))
                .thenReturn(Optional.of(testModel));
        when(metaModelService.getFieldDefinition("test_model", "id"))
                .thenReturn(pkField);
        when(tableMetadataService.tableExists("tb_test")).thenReturn(true);
        when(tableMetadataService.columnExists("tb_test", "id")).thenReturn(true);

        // When
        SchemaOperationResult result = schemaManagementService.removeFieldFromModel("test_model", "id");

        // Then
        assertFalse(result.getSuccess());
        assertNotNull(result.getErrorMessage());
        assertTrue(result.getErrorMessage().contains("Cannot remove primary key"));
    }

    // ==================== generateColumnDefinition transient NOT NULL 测试 ====================

    @Test
    @DisplayName("generateColumnDefinition - transient required 字段保持可空(不加 NOT NULL)")
    void testGenerateColumnDefinition_TransientRequiredFieldStaysNullable() {
        when(ddlDialect.mapDataType(any())).thenReturn("VARCHAR(255)");

        // transient + required:true (e.g. corrected_bom_file) — excluded from INSERT, so the
        // column must stay nullable even though the binding is required.
        FieldDefinition transientRequired = FieldDefinition.builder()
                .code("corrected_bom_file").columnName("corrected_bom_file")
                .dataType("string").required(true).virtualType("transient").build();
        String ddl = ReflectionTestUtils.invokeMethod(
                schemaManagementService, "generateColumnDefinition", "tb_test", transientRequired);
        assertFalse(ddl.contains("NOT NULL"),
                "transient required field must not be NOT NULL: " + ddl);

        // a normal required field is still NOT NULL
        FieldDefinition normalRequired = FieldDefinition.builder()
                .code("name").columnName("name").dataType("string").required(true).build();
        String ddl2 = ReflectionTestUtils.invokeMethod(
                schemaManagementService, "generateColumnDefinition", "tb_test", normalRequired);
        assertTrue(ddl2.contains("NOT NULL"),
                "normal required field must be NOT NULL: " + ddl2);
    }

    // ==================== updateModelField 测试 ====================

    @Test
    @DisplayName("updateModelField - PostgreSQL ALTER COLUMN contract")
    void testUpdateModelField_Success_PostgresAlterColumn() {
        // Given
        // PostgreSQL is the only supported platform database.
        DdlDialect mysqlDialect = mock(DdlDialect.class, withSettings().name("PostgreSQLDialect"));
        when(ddlDialectProvider.getDialect()).thenReturn(mysqlDialect);
        when(mysqlDialect.mapDataType(any())).thenReturn("VARCHAR(255)");
        
        when(metaModelService.getModelDefinition("test_model"))
                .thenReturn(Optional.of(testModel));
        when(metaModelService.getFieldDefinition("test_model", "test_field"))
                .thenReturn(testField);
        when(tableMetadataService.tableExists("tb_test")).thenReturn(true);
        when(tableMetadataService.columnExists("tb_test", "test_column")).thenReturn(true);
        when(dynamicDataMapper.alterTable(anyString())).thenReturn(0);

        // When
        SchemaOperationResult result = schemaManagementService.updateModelField("test_model", "test_field");

        // Then
        assertTrue(result.getSuccess());
        assertEquals(SchemaOperationResult.SchemaOperationType.UPDATE_FIELD, result.getOperationType());
        assertNotNull(result.getExecutedDDL());
        assertEquals("ALTER TABLE tb_test ALTER COLUMN test_column TYPE VARCHAR(255)", result.getExecutedDDL().get(0));
    }

    @Test
    @DisplayName("updateModelField - 字符列改为 jsonb 时带上方言给出的 USING 子句")
    void testUpdateModelField_CharacterToUtfJsonbCarriesUsingClause() {
        testField = FieldDefinition.builder()
                .code("test_field")
                .columnName("test_column")
                .dataType("file")
                .extraProps(java.util.Map.of("multiple", true))
                .required(false)
                .build();
        testModel.setFields(List.of(testField));
        when(ddlDialectProvider.getDialect()).thenReturn(new PostgresDdlDialect());

        when(metaModelService.getModelDefinition("test_model"))
                .thenReturn(Optional.of(testModel));
        when(metaModelService.getFieldDefinition("test_model", "test_field"))
                .thenReturn(testField);
        when(tableMetadataService.tableExists("tb_test")).thenReturn(true);
        when(tableMetadataService.columnExists("tb_test", "test_column")).thenReturn(true);
        when(tableMetadataService.getColumnTypeDefinition("tb_test", "test_column"))
                .thenReturn("character varying(255)");
        when(tableMetadataService.isColumnNullable("tb_test", "test_column")).thenReturn(true);
        when(dynamicDataMapper.alterTable(anyString())).thenReturn(0);

        SchemaOperationResult result = schemaManagementService.updateModelField("test_model", "test_field");

        assertTrue(result.getSuccess());
        assertEquals("ALTER TABLE tb_test ALTER COLUMN test_column TYPE jsonb USING NULLIF(test_column, '')::jsonb",
                result.getExecutedDDL().get(0));
    }

    @Test
    @DisplayName("updateModelField - 列不存在")
    void testUpdateModelField_ColumnNotExists() {
        // Given
        when(metaModelService.getModelDefinition("test_model"))
                .thenReturn(Optional.of(testModel));
        when(metaModelService.getFieldDefinition("test_model", "test_field"))
                .thenReturn(testField);
        when(tableMetadataService.tableExists("tb_test")).thenReturn(true);
        when(tableMetadataService.columnExists("tb_test", "test_column")).thenReturn(false);

        // When
        SchemaOperationResult result = schemaManagementService.updateModelField("test_model", "test_field");

        // Then
        assertFalse(result.getSuccess());
        assertNotNull(result.getErrorMessage());
        assertTrue(result.getErrorMessage().contains("Column does not exist"));
    }

    // ==================== createFieldIndex 测试 ====================

    @Test
    @DisplayName("createFieldIndex - 成功创建索引")
    void testCreateFieldIndex_Success() {
        // Given
        when(metaModelService.getModelDefinition("test_model"))
                .thenReturn(Optional.of(testModel));
        when(metaModelService.getFieldDefinition("test_model", "test_field"))
                .thenReturn(testField);
        when(tableMetadataService.tableExists("tb_test")).thenReturn(true);
        when(tableMetadataService.columnExists("tb_test", "test_column")).thenReturn(true);
        when(tableMetadataService.indexExists(eq("tb_test"), anyString())).thenReturn(false);
        when(dynamicDataMapper.alterTable(anyString())).thenReturn(0);

        // When
        SchemaOperationResult result = schemaManagementService.createFieldIndex(
                "test_model", "test_field", IndexType.NORMAL);

        // Then
        assertTrue(result.getSuccess());
        assertEquals(SchemaOperationResult.SchemaOperationType.CREATE_INDEX, result.getOperationType());
        assertNotNull(result.getExecutedDDL());
        assertTrue(result.getExecutedDDL().get(0).contains("CREATE INDEX"));
        
        verify(dynamicDataMapper, times(1)).alterTable(anyString());
    }

    @Test
    @DisplayName("createFieldIndex - 创建唯一索引")
    void testCreateFieldIndex_UniqueIndex() {
        // Given
        when(metaModelService.getModelDefinition("test_model"))
                .thenReturn(Optional.of(testModel));
        when(metaModelService.getFieldDefinition("test_model", "test_field"))
                .thenReturn(testField);
        when(tableMetadataService.tableExists("tb_test")).thenReturn(true);
        when(tableMetadataService.columnExists("tb_test", "test_column")).thenReturn(true);
        when(tableMetadataService.indexExists(eq("tb_test"), anyString())).thenReturn(false);
        when(dynamicDataMapper.alterTable(anyString())).thenReturn(0);

        // When
        SchemaOperationResult result = schemaManagementService.createFieldIndex(
                "test_model", "test_field", IndexType.UNIQUE);

        // Then
        assertTrue(result.getSuccess());
        assertNotNull(result.getExecutedDDL());
        assertTrue(result.getExecutedDDL().get(0).contains("CREATE UNIQUE INDEX"));
    }

    @Test
    @DisplayName("createFieldIndex - 索引已存在")
    void testCreateFieldIndex_IndexAlreadyExists() {
        // Given
        when(metaModelService.getModelDefinition("test_model"))
                .thenReturn(Optional.of(testModel));
        when(metaModelService.getFieldDefinition("test_model", "test_field"))
                .thenReturn(testField);
        when(tableMetadataService.tableExists("tb_test")).thenReturn(true);
        when(tableMetadataService.columnExists("tb_test", "test_column")).thenReturn(true);
        when(tableMetadataService.indexExists(eq("tb_test"), anyString())).thenReturn(true);

        // When
        SchemaOperationResult result = schemaManagementService.createFieldIndex(
                "test_model", "test_field", IndexType.NORMAL);

        // Then
        assertTrue(result.getSuccess());
        assertEquals("Index already exists", result.getMessage());
        
        verify(dynamicDataMapper, never()).alterTable(anyString());
    }

    // ==================== dropFieldIndex 测试 ====================

    @Test
    @DisplayName("dropFieldIndex - 成功删除索引")
    void testDropFieldIndex_Success() {
        // Given
        IndexInfo indexInfo = IndexInfo.builder()
                .indexName("idx_test_column")
                .indexType("normal")
                .unique(false)
                .build();
        
        List<IndexInfo> indexes = List.of(indexInfo);
        
        when(metaModelService.getModelDefinition("test_model"))
                .thenReturn(Optional.of(testModel));
        when(metaModelService.getFieldDefinition("test_model", "test_field"))
                .thenReturn(testField);
        when(tableMetadataService.tableExists("tb_test")).thenReturn(true);
        when(metaModelService.getFieldIndexes("test_model", "test_field"))
                .thenReturn(indexes);
        when(dynamicDataMapper.alterTable(anyString())).thenReturn(0);

        // When
        SchemaOperationResult result = schemaManagementService.dropFieldIndex("test_model", "test_field");

        // Then
        assertTrue(result.getSuccess());
        assertEquals(SchemaOperationResult.SchemaOperationType.DROP_INDEX, result.getOperationType());
        assertNotNull(result.getExecutedDDL());
        assertEquals(1, result.getExecutedDDL().size());
        assertTrue(result.getExecutedDDL().get(0).contains("DROP INDEX"));
        
        verify(dynamicDataMapper, times(1)).alterTable(anyString());
    }

    @Test
    @DisplayName("dropFieldIndex - 没有索引")
    void testDropFieldIndex_NoIndexes() {
        // Given
        when(metaModelService.getModelDefinition("test_model"))
                .thenReturn(Optional.of(testModel));
        when(metaModelService.getFieldDefinition("test_model", "test_field"))
                .thenReturn(testField);
        when(tableMetadataService.tableExists("tb_test")).thenReturn(true);
        when(metaModelService.getFieldIndexes("test_model", "test_field"))
                .thenReturn(new ArrayList<>());

        // When
        SchemaOperationResult result = schemaManagementService.dropFieldIndex("test_model", "test_field");

        // Then
        assertTrue(result.getSuccess());
        assertEquals("No indexes to drop", result.getMessage());
        
        verify(dynamicDataMapper, never()).alterTable(anyString());
    }

    @Test
    @DisplayName("dropFieldIndex - 跳过主键索引")
    void testDropFieldIndex_SkipPrimaryKey() {
        // Given
        IndexInfo pkIndex = IndexInfo.builder()
                .indexName("primary")
                .indexType("primary")
                .unique(true)
                .build();
        
        List<IndexInfo> indexes = List.of(pkIndex);
        
        when(metaModelService.getModelDefinition("test_model"))
                .thenReturn(Optional.of(testModel));
        when(metaModelService.getFieldDefinition("test_model", "test_field"))
                .thenReturn(testField);
        when(tableMetadataService.tableExists("tb_test")).thenReturn(true);
        when(metaModelService.getFieldIndexes("test_model", "test_field"))
                .thenReturn(indexes);

        // When
        SchemaOperationResult result = schemaManagementService.dropFieldIndex("test_model", "test_field");

        // Then
        assertTrue(result.getSuccess());
        assertTrue(result.getMessage().contains("No indexes dropped"));
        
        verify(dynamicDataMapper, never()).alterTable(anyString());
    }

    // ==================== compareModelWithTable 测试 ====================

    @Test
    @DisplayName("compareModelWithTable - 表不存在")
    void testCompareModelWithTable_TableNotExists() {
        // Given
        when(metaModelService.getModelDefinition("test_model"))
                .thenReturn(Optional.of(testModel));
        when(tableMetadataService.tableExists("tb_test")).thenReturn(false);

        // When
        SchemaDiffResult result = schemaManagementService.compareModelWithTable("test_model");

        // Then
        assertTrue(result.getHasDifferences());
        assertEquals("test_model", result.getModelCode());
        assertNotNull(result.getTableDiff());
        assertEquals(SchemaDiffResult.DiffType.REMOVED, result.getTableDiff().getType());
        assertEquals("Table does not exist", result.getTableDiff().getMessage());
    }

    @Test
    @DisplayName("compareModelWithTable - 无差异")
    void testCompareModelWithTable_NoDifferences() {
        // Given
        when(metaModelService.getModelDefinition("test_model"))
                .thenReturn(Optional.of(testModel));
        when(tableMetadataService.tableExists("tb_test")).thenReturn(true);
        when(tableMetadataService.columnExists("tb_test", "test_column")).thenReturn(true);
        when(metaModelService.getModelIndexes("test_model")).thenReturn(new ArrayList<>());

        // When
        SchemaDiffResult result = schemaManagementService.compareModelWithTable("test_model");

        // Then
        assertFalse(result.getHasDifferences());
        assertEquals("test_model", result.getModelCode());
        assertNotNull(result.getTableDiff());
        assertEquals(SchemaDiffResult.DiffType.UNCHANGED, result.getTableDiff().getType());
    }

    @Test
    @DisplayName("compareModelWithTable - 有缺失列")
    void testCompareModelWithTable_MissingColumns() {
        // Given
        when(metaModelService.getModelDefinition("test_model"))
                .thenReturn(Optional.of(testModel));
        when(tableMetadataService.tableExists("tb_test")).thenReturn(true);
        when(tableMetadataService.columnExists("tb_test", "test_column")).thenReturn(false);
        when(metaModelService.getModelIndexes("test_model")).thenReturn(new ArrayList<>());

        // When
        SchemaDiffResult result = schemaManagementService.compareModelWithTable("test_model");

        // Then
        assertTrue(result.getHasDifferences());
        assertNotNull(result.getFieldDiffs());
        assertEquals(1, result.getFieldDiffs().size());
        assertEquals(SchemaDiffResult.DiffType.REMOVED, result.getFieldDiffs().get(0).getType());
        assertEquals("test_column", result.getFieldDiffs().get(0).getColumnName());
    }

    @Test
    @DisplayName("compareModelWithTable - 有缺失索引")
    void testCompareModelWithTable_MissingIndexes() {
        // Given
        IndexDefinition indexDef = IndexDefinition.builder()
                .name("idx_test_column")
                .type(IndexDefinition.IndexType.NORMAL)
                .fields(List.of("test_column"))
                .build();
        
        when(metaModelService.getModelDefinition("test_model"))
                .thenReturn(Optional.of(testModel));
        when(tableMetadataService.tableExists("tb_test")).thenReturn(true);
        when(tableMetadataService.columnExists("tb_test", "test_column")).thenReturn(true);
        when(metaModelService.getModelIndexes("test_model")).thenReturn(List.of(indexDef));
        when(tableMetadataService.indexExists("tb_test", "idx_test_column")).thenReturn(false);

        // When
        SchemaDiffResult result = schemaManagementService.compareModelWithTable("test_model");

        // Then
        assertTrue(result.getHasDifferences());
        assertNotNull(result.getIndexDiffs());
        assertEquals(1, result.getIndexDiffs().size());
        assertEquals(SchemaDiffResult.DiffType.REMOVED, result.getIndexDiffs().get(0).getType());
        assertEquals("idx_test_column", result.getIndexDiffs().get(0).getIndexName());
    }

    @Test
    @DisplayName("compareModelWithTable - 模型不存在")
    void testCompareModelWithTable_ModelNotFound() {
        // Given
        when(metaModelService.getModelDefinition("test_model"))
                .thenReturn(Optional.empty());

        // When
        SchemaDiffResult result = schemaManagementService.compareModelWithTable("test_model");

        // Then
        assertFalse(result.getHasDifferences());
        assertEquals("test_model", result.getModelCode());
    }
    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(strings={"ab_user","se_task"})
    void ordinaryFieldRemovalNeverAltersFrameworkOwnedTables(String table) {
        testModel.setTableName(table);
        when(metaModelService.getModelDefinition("test_model")).thenReturn(Optional.of(testModel));
        when(metaModelService.getFieldDefinition("test_model","test_field")).thenReturn(testField);
        assertFalse(schemaManagementService.removeFieldFromModel("test_model","test_field").getSuccess());
        verify(dynamicDataMapper,never()).alterTable(anyString());
    }


    @Test
    void repeatedImportSkipsGuardedIndexesBeforeTakingTableLocks() {
        when(tableMetadataService.tableExists("tb_test")).thenReturn(true);
        when(tableMetadataService.indexExists("tb_test", "idx_present")).thenReturn(true);
        when(tableMetadataService.indexExists("tb_test", "unique_present")).thenReturn(true);
        String missing = "CREATE INDEX IF NOT EXISTS idx_missing ON tb_test (tenant_id, code)";
        String unknown = "CREATE INDEX CONCURRENTLY unknown ON tb_test (tenant_id)";
        List<String> pending = ReflectionTestUtils.invokeMethod(schemaManagementService,
                "filterExistingIndexes", "tb_test", List.of(
                        "CREATE INDEX IF NOT EXISTS idx_present ON tb_test (tenant_id)",
                        "create unique index if not exists unique_present on tb_test (tenant_id, code)",
                        missing, unknown));
        assertEquals(List.of(missing, unknown), pending);
    }

    @Test
    void uniqueBusinessKeyIsTenantScopedEvenWithoutOptionalIndexes() {
        testField.setUnique(true);
        when(metaModelService.getModelDefinitionFromDb("test_model")).thenReturn(Optional.of(testModel));
        when(multiTenantIndexManager.generateMultiTenantIndexDDLs(testModel)).thenCallRealMethod();
        SchemaSyncOptions options = SchemaSyncOptions.builder()
                .syncMode(SchemaSyncOptions.SyncMode.DRY_RUN).createIndexes(false).build();
        String expected = "CREATE UNIQUE INDEX IF NOT EXISTS idx_tb_test_test_column_tenant_unique"
                + " ON tb_test (tenant_id, test_column)";
        List<String> create = schemaManagementService.syncModelToTable("test_model", options).getExecutedDDL();
        assertFalse(create.get(0).contains("test_column VARCHAR(255) UNIQUE"));
        assertTrue(create.get(0).contains("pid VARCHAR(32) NOT NULL UNIQUE"));
        assertEquals(expected, create.get(1));
        when(tableMetadataService.tableExists("tb_test")).thenReturn(true);
        List<String> add = schemaManagementService.addFieldToModel("test_model", "test_field").getExecutedDDL();
        assertFalse(add.get(0).contains(" UNIQUE"));
        assertEquals(expected, add.get(1));
    }
}
