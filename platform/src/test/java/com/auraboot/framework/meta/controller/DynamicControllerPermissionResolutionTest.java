package com.auraboot.framework.meta.controller;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.meta.dto.ModelDefinition;
import com.auraboot.framework.meta.dto.PageMetaResponse;
import com.auraboot.framework.meta.dto.PageSchemaDTO;
import com.auraboot.framework.meta.service.MetaModelService;
import com.auraboot.framework.meta.service.ModelFieldBindingService;
import com.auraboot.framework.meta.service.PageSchemaService;
import com.auraboot.framework.permission.service.UserPermissionService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.lang.reflect.Field;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class DynamicControllerPermissionResolutionTest {

    @Mock
    private UserPermissionService userPermissionService;
    @Mock
    private MetaModelService metaModelService;
    @Mock
    private PageSchemaService pageSchemaService;
    @Mock
    private ModelFieldBindingService modelFieldBindingService;

    @AfterEach
    void clearMetaContext() {
        if (MetaContext.exists()) {
            MetaContext.clear();
        }
    }

    @Test
    void restrictedExportNeedsBothReadAndExportGrants() {
        MetaContext.setContext(1L, 100L, "U-100", "tester");
        var controller = new DynamicController();
        setField(controller, "userPermissionService", userPermissionService);
        var model = ModelDefinition.builder().code("customer")
                .extension(Map.of("exportPolicy", Map.of("requireExportPermission", true))).build();
        when(userPermissionService.hasPermission(100L, "model.customer.create")).thenReturn(false);
        when(userPermissionService.hasPermission(100L, "model.customer.update")).thenReturn(false);
        when(userPermissionService.hasPermission(100L, "model.customer.delete")).thenReturn(false);
        when(userPermissionService.hasPermission(100L, "model.customer.read")).thenReturn(true);
        when(userPermissionService.hasPermission(100L, "model.customer.export")).thenReturn(false, true);
        assertThat(invokeResolvePermissions(controller, "customer-list", model).isCanExport()).isFalse();

        assertThat(invokeResolvePermissions(controller, "customer-list", model).isCanExport()).isTrue();
    }

    @Test
    void cachedPhysicalModelReadsFieldsWithoutPageAndPidRoundTrips() {
        var controller = new DynamicController();
        setField(controller, "pageSchemaService", pageSchemaService);
        setField(controller, "metaModelService", metaModelService);
        setField(controller, "modelFieldBindingService", modelFieldBindingService);
        var model = com.auraboot.framework.meta.dto.ModelDefinition.builder().code("invoice").id(77L).bindingModelPid("invoice-pid").build();
        when(metaModelService.getModelDefinition("invoice")).thenReturn(Optional.of(model));
        when(modelFieldBindingService.getModelFields("invoice-pid")).thenReturn(List.of());
        assertThat(controller.getFieldMeta("invoice").getData()).isEmpty();
        verify(modelFieldBindingService).getModelFields("invoice-pid");
        org.mockito.Mockito.verifyNoInteractions(pageSchemaService);
        verify(metaModelService, org.mockito.Mockito.never()).findByCode("invoice");
    }

    @Test
    void directModelWinsOverSuffixAndIsResolvedOncePerRequest() {
        var controller = new DynamicController();
        setField(controller, "pageSchemaService", pageSchemaService);
        setField(controller, "metaModelService", metaModelService);
        var model = com.auraboot.framework.meta.dto.ModelDefinition.builder().code("price_list").build();
        when(metaModelService.getModelDefinition("price_list")).thenReturn(Optional.of(model), Optional.empty());
        assertThat(controller.getPageMetadata("price-list").getData()).containsEntry("modelCode", "price_list");
        verify(metaModelService).getModelDefinition("price_list");
        org.mockito.Mockito.verifyNoInteractions(pageSchemaService);
        var page = new PageSchemaDTO();
        page.setModelCode("invoice");
        when(pageSchemaService.findByPageKey("price-list")).thenReturn(page);
        when(metaModelService.getModelDefinition("invoice")).thenReturn(Optional.of(model));
        assertThat(controller.getPageMetadata("price-list").getData()).containsEntry("modelCode", "invoice");
    }

    @Test
    void fieldMetadataDoesNotRepeatAnAbsentSchemaLookup() {
        var controller = new DynamicController();
        setField(controller, "pageSchemaService", pageSchemaService);
        setField(controller, "metaModelService", metaModelService);
        assertThat(controller.getFieldMeta("missing_list").isSuccess()).isFalse();
        verify(pageSchemaService).findByPageKey("missing_list");
    }

    @Test
    void resolvePermissionsUsesConvertedModelCodeForHyphenatedPageKeys() {
        MetaContext.setContext(1L, 100L, "U-100", "tester");
        DynamicController controller = new DynamicController();
        setField(controller, "userPermissionService", userPermissionService);

        when(userPermissionService.hasPermission(100L, "model.customer.read")).thenReturn(true);
        when(userPermissionService.hasPermission(100L, "model.customer.create")).thenReturn(true);
        when(userPermissionService.hasPermission(100L, "model.customer.update")).thenReturn(true);
        when(userPermissionService.hasPermission(100L, "model.customer.delete")).thenReturn(false);
        when(userPermissionService.hasPermission(100L, "model.customer.export")).thenReturn(false);

        PageMetaResponse.Permissions permissions = invokeResolvePermissions(controller, "customer-list", ModelDefinition.builder().code("customer").build());

        assertThat(permissions.isCanCreate()).isTrue();
        assertThat(permissions.isCanUpdate()).isTrue();
        assertThat(permissions.isCanDelete()).isFalse();
        assertThat(permissions.isCanExport()).isTrue();
        verify(userPermissionService, never()).hasPermission(100L, "model.customer-list.create");
        verify(userPermissionService, never()).hasPermission(100L, "model.customer-list.update");
    }

    @Test
    void getMeta_apiBackedPageWithoutDynamicModelReturnsSchemaOnlyMeta() {
        MetaContext.setContext(1L, 100L, "U-100", "tester");
        DynamicController controller = new DynamicController();
        setField(controller, "userPermissionService", userPermissionService);
        setField(controller, "metaModelService", metaModelService);
        setField(controller, "pageSchemaService", pageSchemaService);
        setField(controller, "modelFieldBindingService", modelFieldBindingService);

        PageSchemaDTO page = apiBackedDecisionDefinitionPage();
        when(pageSchemaService.findByPageKey("decisionops_definitions_list")).thenReturn(page);
        when(metaModelService.getModelDefinition("decisionops_definitions_list")).thenReturn(Optional.empty());
        when(metaModelService.getModelDefinition("decision_definition")).thenReturn(Optional.empty());

        ApiResponse<PageMetaResponse> response = controller.getMeta("decisionops_definitions_list");

        assertThat(response.isSuccess()).isTrue();
        assertThat(response.getData().getModelCode()).isEqualTo("decision_definition");
        assertThat(response.getData().getFields()).isEmpty();
        assertThat(response.getData().getSchema()).containsKeys("blocks", "layout", "title", "extension");
    }

    @Test
    void getFieldMeta_apiBackedPageWithoutDynamicModelReturnsEmptyFields() {
        DynamicController controller = new DynamicController();
        setField(controller, "metaModelService", metaModelService);
        setField(controller, "pageSchemaService", pageSchemaService);
        setField(controller, "modelFieldBindingService", modelFieldBindingService);

        PageSchemaDTO page = apiBackedDecisionDefinitionPage();
        when(pageSchemaService.findByPageKey("decisionops_definitions_list")).thenReturn(page);
        when(metaModelService.getModelDefinition("decisionops_definitions_list")).thenReturn(Optional.empty());
        when(metaModelService.findByCode("decision_definition")).thenReturn(null);

        ApiResponse<List<com.auraboot.framework.meta.dto.MetaFieldDTO>> response =
                controller.getFieldMeta("decisionops_definitions_list");

        assertThat(response.isSuccess()).isTrue();
        assertThat(response.getData()).isEmpty();
    }

    @Test
    void getFieldMetaReadsBoundReleaseWithoutLookingUpLocalModelPid() {
        MetaContext.setContext(42L, 100L, "U-100", "tester");
        DynamicController controller = new DynamicController();
        var catalog = org.mockito.Mockito.mock(com.auraboot.framework.application.release.ApplicationRuntimeDefinitionCatalog.class);
        setField(controller, "applicationRuntimeDefinitionCatalog", catalog);
        setField(controller, "applicationRuntimePrimaryEnabled", true);
        setField(controller, "defaultApplicationCode", "aura-edu");
        setField(controller, "pageSchemaService", pageSchemaService);
        setField(controller, "metaModelService", metaModelService);
        setField(controller, "modelFieldBindingService", modelFieldBindingService);
        when(metaModelService.getModelDefinition("xy_classroom")).thenReturn(Optional.empty());
        var field = com.auraboot.framework.meta.dto.MetaFieldDTO.builder().code("xy_cls_name")
                .extension(Map.of("displayName", "正式班级名称")).build();
        when(catalog.findFieldMetadata(42L, "aura-edu", "xy_classroom")).thenReturn(Optional.of(List.of(field)));
        var response = controller.getFieldMeta("xy_classroom");
        assertThat(response.isSuccess()).isTrue();
        assertThat(response.getData()).containsExactly(field);
        verify(metaModelService, never()).findByCode("xy_classroom");
        org.mockito.Mockito.verifyNoInteractions(modelFieldBindingService);
    }

    private static PageSchemaDTO apiBackedDecisionDefinitionPage() {
        PageSchemaDTO page = new PageSchemaDTO();
        page.setPageKey("decisionops_definitions_list");
        page.setModelCode("decision_definition");
        page.setTitle(Map.of("zh-CN", "决策定义", "en-US", "Decision Definitions"));
        page.setLayout(Map.of("type", "stack"));
        page.setBlocks(List.of(Map.of("id", "decision_definition_table", "blockType", "table")));
        page.setExtension(Map.of(
                "skipFieldMeta", true,
                "dataSource", Map.of("type", "api", "endpoint", "/api/decision/definitions")
        ));
        return page;
    }

    private static void setField(Object target, String fieldName, Object value) {
        try {
            Field field = target.getClass().getDeclaredField(fieldName);
            field.setAccessible(true);
            field.set(target, value);
        } catch (ReflectiveOperationException e) {
            throw new RuntimeException(e);
        }
    }

    private static PageMetaResponse.Permissions invokeResolvePermissions(
            DynamicController controller, String pageKey, ModelDefinition model) {
        try {
            Method method = DynamicController.class.getDeclaredMethod("resolvePermissions", String.class, ModelDefinition.class);
            method.setAccessible(true);
            return (PageMetaResponse.Permissions) method.invoke(controller, pageKey, model);
        } catch (InvocationTargetException e) {
            Throwable cause = e.getCause();
            if (cause instanceof RuntimeException runtimeException) {
                throw runtimeException;
            }
            throw new RuntimeException(cause);
        } catch (ReflectiveOperationException e) {
            throw new RuntimeException(e);
        }
    }
}
