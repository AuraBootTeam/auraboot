package com.auraboot.framework.meta.controller;

import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.meta.dto.DynamicBatchResponse;
import com.auraboot.framework.meta.dto.DynamicQueryRequest;
import com.auraboot.framework.meta.dto.ModelDefinition;
import com.auraboot.framework.meta.dto.PaginationResult;
import com.auraboot.framework.meta.dto.QueryCondition;
import com.auraboot.framework.meta.dto.DataExportRequest;
import com.auraboot.framework.meta.dto.DynamicDataExportRequest;
import com.auraboot.framework.meta.dto.ExportResult;
import com.auraboot.framework.meta.dto.ExportTaskDTO;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.meta.service.MetaModelService;
import com.auraboot.framework.meta.service.impl.ExportTaskService;
import com.auraboot.module.exchange.profile.ExportProfileResolver;
import com.auraboot.framework.organization.service.OrganizationService;
import com.auraboot.framework.permission.service.RecordShareService;
import com.auraboot.framework.application.tenant.MetaContext;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.ArgumentCaptor;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.springframework.test.util.ReflectionTestUtils;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PutMapping;

import java.lang.reflect.Method;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class DynamicControllerPublicRecordSanitizerTest {

    @Mock
    private DynamicDataService dynamicDataService;

    @Mock
    private MetaModelService metaModelService;

    @Mock
    private OrganizationService organizationService;

    @Mock
    private RecordShareService recordShareService;

    @Mock
    private ExportTaskService exportTaskService;

    @AfterEach
    void clearContext() {
        MetaContext.clear();
    }

    @Test
    void publicRecordRoutesUseRecordPidTemplates() throws NoSuchMethodException {
        assertMappingUsesRecordPid(DynamicController.class.getMethod("getById", String.class, String.class));
        assertMappingUsesRecordPid(DynamicController.class.getMethod(
                "getRecordCapabilities", String.class, String.class, String.class, String.class));
        assertMappingUsesRecordPid(DynamicController.class.getMethod(
                "update", String.class, String.class, Map.class, Long.class));
        assertMappingUsesRecordPid(DynamicController.class.getMethod("delete", String.class, String.class));
        assertMappingUsesRecordPid(DynamicController.class.getMethod(
                "getRelationData", String.class, String.class, String.class));
    }

    @Test
    void publicListCursorUsesPidToken() throws NoSuchMethodException {
        Method listMethod = DynamicController.class.getMethod(
                "list",
                String.class,
                Integer.class,
                Integer.class,
                String.class,
                String.class,
                String.class,
                String.class,
                String.class,
                String.class,
                String.class,
                String.class,
                String.class,
                com.auraboot.framework.meta.dto.DynamicQueryRequest.CountMode.class);

        assertThat(listMethod.getParameterTypes()[10]).isEqualTo(String.class);
    }

    @Test
    void paginationCursorAcceptsPublicPidToken() {
        PaginationResult<Map<String, Object>> result = PaginationResult.ofCursor(
                List.of(Map.of("pid", "rec-next")),
                2L,
                1,
                "rec-next");

        assertThat(result.getNextCursor()).isEqualTo("rec-next");
    }

    @Test
    void initialRowsRemoveInternalIdentifiersWithoutMutatingServiceRecords() {
        var raw = PaginationResult.of(List.of(row(1L, "p1")), 1L, 1, 20);
        var initial = new DynamicController.InitialRows("order", "pid", "pid", "asc", raw);
        assertPublicRecord(initial.result().getRecords().getFirst(), "p1");
        assertThat(raw.getRecords().getFirst()).containsKey("id");
    }

    @Test
    void updatedWindowUsesLastVisibleMicrosecondAnchorAndHidesLookahead() {
        var controller = controller();
        var time = java.time.Instant.parse("2026-01-01T01:02:03.123456Z");
        var first = new java.util.LinkedHashMap<>(row(1L, "p1"));
        first.put("updated_at", java.sql.Timestamp.from(time));
        when(metaModelService.getModelDefinition("order")).thenReturn(Optional.of(model("order")));
        when(dynamicDataService.list(eq("order"), any()))
                .thenReturn(PaginationResult.of(List.of(first, row(2L, "p2")), 2L, 1, 2));
        var window = controller.updatedWindow("order", 1, null, null, null, null, false).getData();
        assertThat(window.total()).isNull();
        assertThat(window.hasMore()).isTrue();
        assertThat(window.afterUpdatedAt()).isEqualTo(time);
        assertThat(window.afterPid()).isEqualTo("p1");
        assertThat(window.records()).hasSize(1);
        assertPublicRecord(window.records().getFirst(), "p1");
        var query = ArgumentCaptor.forClass(DynamicQueryRequest.class);
        verify(dynamicDataService).list(eq("order"), query.capture());
        assertThat(query.getValue().isRecordsOnly()).isTrue();
        assertThat(query.getValue().getPageSize()).isEqualTo(2);
    }

    @Test
    void updatedWindowRejectsInvalidSizesBeforeFetchingLookahead() {
        var controller = controller();
        for (Integer size : new Integer[] {null, -1, 0, 501, Integer.MAX_VALUE}) {
            assertThat(controller.updatedWindow("order", size, null, null, null, null, false).isSuccess()).isFalse();
        }
        org.mockito.Mockito.verifyNoInteractions(dynamicDataService);
    }

    @Test
    void updatedWindowRejectsMissingPidAndHonorsTotalOnLastPage() {
        var controller = controller();
        var time = java.time.Instant.EPOCH;
        assertThat(controller.updatedWindow("order", 5, null, null, null, time, false).isSuccess()).isFalse();
        when(metaModelService.getModelDefinition("order")).thenReturn(Optional.of(model("order")));
        when(dynamicDataService.list(eq("order"), any()))
                .thenReturn(PaginationResult.of(List.of(row(2L, "p2")), 101L, 1, 6));
        var window = controller.updatedWindow("order", 5, null, null, "p1", time, true).getData();
        assertThat(window.total()).isEqualTo(101L);
        assertThat(window.hasMore()).isFalse();
        assertThat(window.afterPid()).isNull();
        var query = ArgumentCaptor.forClass(DynamicQueryRequest.class);
        verify(dynamicDataService).list(eq("order"), query.capture());
        assertThat(query.getValue().isRecordsOnly()).isFalse();
        assertThat(query.getValue().getKeysetContinuation().pid()).isEqualTo("p1");
    }

    @Test
    void listSanitizesPublicRecords() {
        DynamicController controller = controller();
        when(metaModelService.getModelDefinition("order")).thenReturn(Optional.of(model("order")));
        when(dynamicDataService.list(eq("order"), any()))
                .thenReturn(PaginationResult.of(List.of(row(1L, "p1")), 1L, 1, 20));

        ApiResponse<PaginationResult<Map<String, Object>>> response = controller.list(
                "order", 1, 20, null, null, null, null, null, null, null, null, null, com.auraboot.framework.meta.dto.DynamicQueryRequest.CountMode.onDemand);

        assertPublicRecord(response.getData().getRecords().get(0), "p1");
        assertThat(response.getData().getTotal()).isEqualTo(1L);
    }

    @Test
    void listRequestsOnlyWhitelistedAuditDisplaysAndKeepsDisplayNamePublic() {
        DynamicController controller = controller();
        when(metaModelService.getModelDefinition("order")).thenReturn(Optional.of(model("order")));
        Map<String, Object> enriched = row(1L, "p1");
        enriched.put("created_by_display", "Alice Zhang");
        when(dynamicDataService.list(eq("order"), any()))
                .thenReturn(PaginationResult.of(List.of(enriched), 1L, 1, 20));

        ApiResponse<PaginationResult<Map<String, Object>>> response = controller.list(
                "order", 1, 20, null, null, null, null, null, null,
                "created_by,created_by", null, null, com.auraboot.framework.meta.dto.DynamicQueryRequest.CountMode.onDemand);

        ArgumentCaptor<DynamicQueryRequest> requestCaptor = ArgumentCaptor.forClass(DynamicQueryRequest.class);
        verify(dynamicDataService).list(eq("order"), requestCaptor.capture());
        assertThat(requestCaptor.getValue().getAuditUserDisplayFields()).containsExactly("created_by");
        assertThat(response.getData().getRecords().getFirst())
                .containsEntry("created_by_display", "Alice Zhang")
                .doesNotContainKey("created_by");
    }

    @Test
    void auditDisplayProjectionRejectsUnknownFields() {
        assertThatThrownBy(() -> DynamicController.parseAuditUserDisplayFields("created_by,password_hash"))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("password_hash");
    }

    @Test
    void namedQueryListSanitizesPublicRecords() {
        DynamicController controller = controller();
        when(metaModelService.getModelDefinition("order")).thenReturn(Optional.of(model("order")));
        when(dynamicDataService.listByQueryCode(eq("order_query"), any()))
                .thenReturn(PaginationResult.of(List.of(row(2L, "p2")), 1L, 1, 20));

        ApiResponse<PaginationResult<Map<String, Object>>> response = controller.list(
                "order", 1, 20, null, null, null, null, null, "order_query", null, null, null, com.auraboot.framework.meta.dto.DynamicQueryRequest.CountMode.onDemand);

        assertPublicRecord(response.getData().getRecords().get(0), "p2");
    }

    @Test
    void listResolvesRuntimeRecordInternalIdFilterWithoutExposingRawId() {
        DynamicController controller = controller();
        when(metaModelService.getModelDefinition("child")).thenReturn(Optional.of(model("child")));
        when(dynamicDataService.getById("parent", "parent-pid")).thenReturn(row(42L, "parent-pid"));
        when(dynamicDataService.list(eq("child"), any()))
                .thenReturn(PaginationResult.of(List.of(row(11L, "child-pid")), 1L, 1, 20));

        String filters = """
                [{
                  "fieldName": "parent_id",
                  "operator": "EQ",
                  "value": {
                    "$recordInternalId": {
                      "modelCode": "parent",
                      "recordPid": "parent-pid"
                    }
                  }
                }]
                """;

        ApiResponse<PaginationResult<Map<String, Object>>> response = controller.list(
                "child", 1, 20, null, filters, null, null, null, null, null, null, null, com.auraboot.framework.meta.dto.DynamicQueryRequest.CountMode.onDemand);

        ArgumentCaptor<DynamicQueryRequest> requestCaptor = ArgumentCaptor.forClass(DynamicQueryRequest.class);
        verify(dynamicDataService).list(eq("child"), requestCaptor.capture());
        QueryCondition condition = requestCaptor.getValue().getConditions().get(0);
        assertThat(condition.getFieldName()).isEqualTo("parent_id");
        assertThat(condition.getValue()).isEqualTo(42L);
        assertPublicRecord(response.getData().getRecords().get(0), "child-pid");
    }

    @Test
    void listResolvesCurrentDepartmentOwnerPidsOnTheAuthenticatedBackend() {
        DynamicController controller = controller();
        when(metaModelService.getModelDefinition("crm_opportunity_common"))
                .thenReturn(Optional.of(model("crm_opportunity_common")));
        when(organizationService.getCurrentDepartmentUserPids(true))
                .thenReturn(List.of("owner-a", "owner-b"));
        when(dynamicDataService.list(eq("crm_opportunity_common"), any()))
                .thenReturn(PaginationResult.of(List.of(row(11L, "opportunity-pid")), 1L, 1, 20));

        String filters = """
                [{
                  "fieldName": "crm_opp_owner",
                  "operator": "IN",
                  "values": [{
                    "$currentDepartmentOwnerPids": {"includeSubDepartments": true}
                  }]
                }]
                """;

        controller.list("crm_opportunity_common", 1, 20, null, filters,
                null, null, null, null, null, null, null, com.auraboot.framework.meta.dto.DynamicQueryRequest.CountMode.onDemand);

        ArgumentCaptor<DynamicQueryRequest> requestCaptor = ArgumentCaptor.forClass(DynamicQueryRequest.class);
        verify(dynamicDataService).list(eq("crm_opportunity_common"), requestCaptor.capture());
        QueryCondition condition = requestCaptor.getValue().getConditions().getFirst();
        assertThat(condition.getValues()).containsExactly("owner-a", "owner-b");
    }

    @Test
    void listResolvesCurrentSharedRecordPidsForTheCurrentModelAndMember() {
        MetaContext.setContext(7L, 9L, "member-pid", "member");
        DynamicController controller = controller();
        when(metaModelService.getModelDefinition("crm_account_common"))
                .thenReturn(Optional.of(model("crm_account_common")));
        when(recordShareService.getSharedRecordPids(
                7L, "crm_account_common", 9L, "member-pid", "read"))
                .thenReturn(List.of("account-a", "account-b"));
        when(dynamicDataService.list(eq("crm_account_common"), any()))
                .thenReturn(PaginationResult.of(List.of(row(11L, "account-a")), 1L, 1, 20));

        String filters = """
                [{
                  "fieldName": "pid",
                  "operator": "IN",
                  "values": [{
                    "$currentSharedRecordPids": {"action": "read"}
                  }]
                }]
                """;

        controller.list("crm_account_common", 1, 20, null, filters,
                null, null, null, null, null, null, null, com.auraboot.framework.meta.dto.DynamicQueryRequest.CountMode.onDemand);

        ArgumentCaptor<DynamicQueryRequest> requestCaptor = ArgumentCaptor.forClass(DynamicQueryRequest.class);
        verify(dynamicDataService).list(eq("crm_account_common"), requestCaptor.capture());
        assertThat(requestCaptor.getValue().getConditions().getFirst().getValues())
                .containsExactly("account-a", "account-b");
    }

    @Test
    void listKeepsEmptyCurrentSharedRecordSetSoTheQueryFailsClosed() {
        MetaContext.setContext(7L, 9L, "member-pid", "member");
        DynamicController controller = controller();
        when(metaModelService.getModelDefinition("crm_account_common"))
                .thenReturn(Optional.of(model("crm_account_common")));
        when(recordShareService.getSharedRecordPids(
                7L, "crm_account_common", 9L, "member-pid", "read"))
                .thenReturn(List.of());
        when(dynamicDataService.list(eq("crm_account_common"), any()))
                .thenReturn(PaginationResult.of(List.of(), 0L, 1, 20));

        String filters = """
                [{
                  "fieldName": "pid",
                  "operator": "IN",
                  "values": [{"$currentSharedRecordPids": {"action": "read"}}]
                }]
                """;

        controller.list("crm_account_common", 1, 20, null, filters,
                null, null, null, null, null, null, null, com.auraboot.framework.meta.dto.DynamicQueryRequest.CountMode.onDemand);

        ArgumentCaptor<DynamicQueryRequest> requestCaptor = ArgumentCaptor.forClass(DynamicQueryRequest.class);
        verify(dynamicDataService).list(eq("crm_account_common"), requestCaptor.capture());
        assertThat(requestCaptor.getValue().getConditions().getFirst().getValues()).isEmpty();
    }

    @Test
    void exportResolvesCurrentDepartmentOwnerPidsBeforeQueryingData() {
        DynamicController controller = controller();
        when(metaModelService.getModelDefinition("crm_opportunity_common"))
                .thenReturn(Optional.of(model("crm_opportunity_common")));
        when(organizationService.getCurrentDepartmentUserPids(true))
                .thenReturn(List.of("owner-a", "owner-b"));
        when(dynamicDataService.exportData(eq("crm_opportunity_common"), any()))
                .thenReturn(ExportResult.builder()
                        .success(true)
                        .filePath("/tmp/opportunities.xlsx")
                        .recordCount(2L)
                        .build());
        ExportTaskDTO exportTask = new ExportTaskDTO();
        exportTask.setPid("export-owner-filter");
        when(exportTaskService.registerModelExport(eq("crm_opportunity_common"),
                eq("crm_opportunity_common:default-export"), any(), any()))
                .thenReturn(exportTask);

        DynamicDataExportRequest request = new DynamicDataExportRequest();
        request.setScope(DynamicDataExportRequest.Scope.filtered);
        request.setFormat("excel");
        DynamicDataExportRequest.Condition ownerCondition = new DynamicDataExportRequest.Condition();
        ownerCondition.setField("crm_opp_owner");
        ownerCondition.setOperator("IN");
        ownerCondition.setValue(List.of(Map.of(
                "$currentDepartmentOwnerPids",
                Map.of("includeSubDepartments", true))));
        request.setConditions(List.of(ownerCondition));

        controller.exportData("crm_opportunity_common", request);

        ArgumentCaptor<DataExportRequest> requestCaptor = ArgumentCaptor.forClass(DataExportRequest.class);
        verify(dynamicDataService).exportData(eq("crm_opportunity_common"), requestCaptor.capture());
        QueryCondition condition = requestCaptor.getValue().getConditions().getFirst();
        assertThat(condition.getValues()).containsExactly("owner-a", "owner-b");
    }

    @Test
    void detailCreateAndUpdateSanitizePublicRecords() {
        DynamicController controller = controller();
        when(metaModelService.getModelDefinition("order")).thenReturn(Optional.of(model("order")));
        when(dynamicDataService.getById("order", "p3")).thenReturn(row(3L, "p3"));
        when(dynamicDataService.create(eq("order"), any())).thenReturn(row(4L, "p4"));
        when(dynamicDataService.update(eq("order"), eq("p5"), any())).thenReturn(row(5L, "p5"));

        assertPublicRecord(controller.getById("order", "p3").getData(), "p3");
        assertPublicRecord(asMap(controller.create("order", Map.of("name", "new")).getData()), "p4");
        assertPublicRecord(controller.update("order", "p5", Map.of("name", "edited"), null).getData(), "p5");
    }

    @Test
    void batchCreateAndUpdateSanitizePublicRecords() {
        DynamicController controller = controller();
        when(metaModelService.getModelDefinition("order")).thenReturn(Optional.of(model("order")));
        when(dynamicDataService.batchCreate(eq("order"), any())).thenReturn(batch(row(6L, "p6")));
        when(dynamicDataService.batchUpdate(eq("order"), any())).thenReturn(batch(row(7L, "p7")));

        ApiResponse<DynamicBatchResponse> createResponse =
                controller.batchCreate("order", List.of(Map.of("name", "new")));
        ApiResponse<DynamicBatchResponse> updateResponse =
                controller.batchUpdate("order", List.of(Map.of("pid", "p7", "name", "edited")));

        assertPublicRecord(createResponse.getData().getSuccessItems().get(0), "p6");
        assertPublicRecord(updateResponse.getData().getSuccessItems().get(0), "p7");
        for (var response : List.of(createResponse, updateResponse)) {
            var data = response.getData();
            assertThat(data.getTotal()).isEqualTo(1);
            assertThat(data.getSuccess()).isEqualTo(1);
            assertThat(data.getFailed()).isZero();
            assertThat(data.getSkipped()).isZero();
            var json = new com.fasterxml.jackson.databind.ObjectMapper().valueToTree(response);
            assertThat(json.path("data").path("skipped").isIntegralNumber()).isTrue();
            assertThat(json.path("data").path("skipped").intValue()).isZero();
        }
    }

    @Test
    void queryAndRelationEndpointsSanitizePublicRecords() {
        DynamicController controller = controller();
        when(metaModelService.getModelDefinition("order")).thenReturn(Optional.of(model("order")));
        when(dynamicDataService.executeCustomQuery(eq("order"), eq("recent"), any()))
                .thenReturn(List.of(row(8L, "p8")));
        when(dynamicDataService.getRelationData(eq("order"), eq("p9"), eq("items"), any()))
                .thenReturn(List.of(row(9L, "p9")));

        ApiResponse<List<Map<String, Object>>> queryResponse =
                controller.executeCustomQuery("order", "recent", Map.of());
        ApiResponse<List<Map<String, Object>>> relationResponse =
                controller.getRelationData("order", "p9", "items");

        assertPublicRecord(queryResponse.getData().get(0), "p8");
        assertPublicRecord(relationResponse.getData().get(0), "p9");
    }

    @Test
    void pageMetadataPublishesOnlyDeclaredBusinessTitleField() {
        var definition = model("wd_leave_request");
        var field = new com.auraboot.framework.meta.dto.FieldDefinition();
        field.setCode("wd_req_code");
        definition.setFields(List.of(field));
        definition.setExtension(Map.of("titleField", "wd_req_code", "privateConfig", "hidden"));
        when(metaModelService.getModelDefinition("wd_leave_request")).thenReturn(Optional.of(definition));
        var metadata = controller().getPageMetadata("wd_leave_request").getData();
        assertThat(metadata).containsEntry("titleField", "wd_req_code").doesNotContainKey("privateConfig");
        definition.setExtension(Map.of("titleField", "undeclared_secret"));
        assertThat(controller().getPageMetadata("wd_leave_request").getData()).doesNotContainKey("titleField");
    }

    private DynamicController controller() {
        DynamicController controller = new DynamicController();
        ReflectionTestUtils.setField(controller, "dynamicDataService", dynamicDataService);
        ReflectionTestUtils.setField(controller, "metaModelService", metaModelService);
        ReflectionTestUtils.setField(controller, "organizationService", organizationService);
        ReflectionTestUtils.setField(controller, "recordShareService", recordShareService);
        ReflectionTestUtils.setField(controller, "exportTaskService", exportTaskService);
        ReflectionTestUtils.setField(controller, "exportProfileResolver",
                new ExportProfileResolver(metaModelService));
        return controller;
    }

    private static ModelDefinition model(String code) {
        return ModelDefinition.builder().code(code).build();
    }

    private static DynamicBatchResponse batch(Map<String, Object> row) {
        DynamicBatchResponse response = new DynamicBatchResponse();
        response.setTotal(1);
        response.setSuccess(1);
        response.setSuccessItems(new ArrayList<>(List.of(row)));
        return response;
    }

    private static Map<String, Object> row(Long id, String pid) {
        Map<String, Object> row = new LinkedHashMap<>();
        row.put("id", id);
        row.put("pid", pid);
        row.put("tenant_id", 321L);
        row.put("created_by", 7L);
        row.put("updated_by", 8L);
        row.put("name", "record-" + pid);
        return row;
    }

    private static void assertPublicRecord(Map<String, Object> record, String pid) {
        assertThat(record).containsEntry("pid", pid);
        assertThat(record).doesNotContainKeys("id", "tenant_id", "created_by", "updated_by");
    }

    private static void assertMappingUsesRecordPid(Method method) {
        String mapping = routeTemplate(method);
        assertThat(mapping).contains("{recordPid}");
        assertThat(mapping).doesNotContain("{recordId}");
    }

    private static String routeTemplate(Method method) {
        GetMapping getMapping = method.getAnnotation(GetMapping.class);
        if (getMapping != null) {
            return String.join(",", getMapping.value());
        }
        PutMapping putMapping = method.getAnnotation(PutMapping.class);
        if (putMapping != null) {
            return String.join(",", putMapping.value());
        }
        DeleteMapping deleteMapping = method.getAnnotation(DeleteMapping.class);
        if (deleteMapping != null) {
            return String.join(",", deleteMapping.value());
        }
        throw new AssertionError("Missing route mapping on " + method.getName());
    }

    @SuppressWarnings("unchecked")
    private static Map<String, Object> asMap(Object value) {
        return (Map<String, Object>) value;
    }
}
