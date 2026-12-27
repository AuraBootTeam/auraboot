package com.auraboot.framework.plugin.pf4j;

import com.auraboot.framework.meta.dto.ValidationResult;
import com.auraboot.framework.meta.exception.ValidationException;
import com.auraboot.framework.meta.dto.DynamicBatchResponse;
import com.auraboot.framework.meta.dto.DynamicQueryRequest;
import com.auraboot.framework.meta.dto.PaginationResult;
import com.auraboot.framework.meta.dto.QueryCondition;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.plugin.extension.DataAccessErrorCode;
import com.auraboot.framework.plugin.extension.DataAccessorException;
import com.auraboot.framework.plugin.extension.DataPage;
import com.auraboot.framework.plugin.extension.DataPageQuery;
import com.auraboot.framework.meta.dto.SortField;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.security.access.AccessDeniedException;
import org.mockito.ArgumentCaptor;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.util.List;
import java.util.Map;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.when;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;

@ExtendWith(MockitoExtension.class)
class DynamicDataAccessorImplTest {

    @Mock private DynamicDataService dynamicDataService;
    @InjectMocks private DynamicDataAccessorImpl accessor;

    @Test void queryPageBindsBothTimeBoundariesWithOwnerBeforeDatabaseCountAndPaging() {
        when(dynamicDataService.list(eq("m"),any(DynamicQueryRequest.class)))
                .thenReturn(PaginationResult.of(List.of(Map.of("pid","row")),100_001L,3,20));
        var from=java.time.Instant.parse("2026-10-31T16:00:00Z");var until=java.time.Instant.parse("2026-11-30T16:00:00Z");
        var page=accessor.queryPage("m",new DataPageQuery(Map.of("supplier","A"),Map.of(),List.of(),3,20,"",
                Map.of("submitted_at",new DataPageQuery.TimeRange(from,until))));
        assertThat(page.total()).isEqualTo(100_001L);
        var capture=ArgumentCaptor.forClass(DynamicQueryRequest.class);verify(dynamicDataService).list(eq("m"),capture.capture());
        var request=capture.getValue();assertThat(request.getPageNum()).isEqualTo(3);assertThat(request.getPageSize()).isEqualTo(20);
        assertThat(request.getConditions()).hasSize(3).anySatisfy(c->{
            assertThat(c.getFieldName()).isEqualTo("supplier");assertThat(c.getOperator()).isEqualTo(QueryCondition.Operator.EQ);assertThat(c.getValue()).isEqualTo("A");
        }).anySatisfy(c->{assertThat(c.getFieldName()).isEqualTo("submitted_at");assertThat(c.getOperator()).isEqualTo(QueryCondition.Operator.GE);assertThat(c.getValue()).isEqualTo(from.toString());
        }).anySatisfy(c->{assertThat(c.getFieldName()).isEqualTo("submitted_at");assertThat(c.getOperator()).isEqualTo(QueryCondition.Operator.LT);assertThat(c.getValue()).isEqualTo(until.toString());});
    }

    @Test
    void queryPage_omitsAbsentKeywordForTheRealMachineQueryGuard() {
        var principal=new com.auraboot.framework.application.security.ExternalMachineAuthenticator.MachinePrincipal(
                1L,"inst","Integration",java.util.Set.of(),"app","inst",null,null);
        var decision=new com.auraboot.framework.application.security.MachineDataAccessContext.Decision(
                1L,"inst","m",java.util.Set.of("read"),java.util.Set.of("pid","name"),java.util.Set.of(),List.of());
        when(dynamicDataService.list(eq("m"),any(DynamicQueryRequest.class))).thenAnswer(call->{
            DynamicQueryRequest request=call.getArgument(1);
            com.auraboot.framework.meta.service.impl.MachineDataAccessGuards.requireQueryFields("m",request);
            assertThat(request.getKeyword()).isNull();
            return PaginationResult.of(List.of(Map.of("pid","row","name","sample")),1L,1,20);
        });
        try(var machine=com.auraboot.framework.application.security.MachineDataAccessContext.begin(principal);
            var authority=com.auraboot.framework.application.security.MachineDataAccessContext.authorize(Map.of("m",decision))) {
            assertThat(accessor.queryPage("m",new DataPageQuery(Map.of("name","sample"),Map.of(),List.of(),1,20)).records())
                    .containsExactly(Map.of("pid","row","name","sample"));
            org.assertj.core.api.Assertions.assertThatThrownBy(()->accessor.queryPage("m",
                    new DataPageQuery(Map.of(),Map.of(),List.of(),1,20,"not authorized")))
                    .isInstanceOf(DataAccessorException.class);
        }
    }

    @Test
    void queryPage_sendsOneBoundedOrderedAndFilteredDatabaseQueryForALargeMatchSet() {
        when(dynamicDataService.list(eq("m"), any(DynamicQueryRequest.class)))
                .thenReturn(PaginationResult.of(List.of(Map.of("pid", "B")), 100_001L, 3, 20));
        DataPage result = accessor.queryPage("m", new DataPageQuery(
                Map.of("supplier", "SUP-A", "managed", true),
                Map.of("status", List.of("submitted", "closed")),
                List.of(new DataPageQuery.Sort("submitted_at", true)), 3, 20, " RFQ-100 "));
        assertThat(result.total()).isEqualTo(100_001L);
        assertThat(result.records()).containsExactly(Map.of("pid", "B"));
        assertThat(result.page()).isEqualTo(3);
        assertThat(result.size()).isEqualTo(20);
        ArgumentCaptor<DynamicQueryRequest> cap = ArgumentCaptor.forClass(DynamicQueryRequest.class);
        verify(dynamicDataService, times(1)).list(eq("m"), cap.capture());
        DynamicQueryRequest request = cap.getValue();
        assertThat(request.getKeyword()).isEqualTo("RFQ-100");
        assertThat(request.getPageNum()).isEqualTo(3);
        assertThat(request.getPageSize()).isEqualTo(20);
        assertThat(request.getConditions()).anySatisfy(c -> {
            assertThat(c.getFieldName()).isEqualTo("supplier");
            assertThat(c.getOperator()).isEqualTo(QueryCondition.Operator.EQ);
            assertThat(c.getValue()).isEqualTo("SUP-A");
        }).anySatisfy(c -> {
            assertThat(c.getFieldName()).isEqualTo("managed");
            assertThat(c.getValue()).isEqualTo(true);
        }).anySatisfy(c -> {
            assertThat(c.getFieldName()).isEqualTo("status");
            assertThat(c.getOperator()).isEqualTo(QueryCondition.Operator.IN);
            assertThat(c.getValues()).containsExactly("submitted", "closed");
        });
        assertThat(request.getSortFields()).extracting(SortField::getFieldName)
                .containsExactly("submitted_at", "pid");
        assertThat(request.getSortFields()).extracting(SortField::getDirection)
                .containsExactly(SortField.SortDirection.DESC, SortField.SortDirection.ASC);
    }

    @Test
    void queryPage_preservesExplicitPublicPidOrdering() {
        when(dynamicDataService.list(eq("m"), any(DynamicQueryRequest.class)))
                .thenReturn(PaginationResult.empty(1, 20));
        accessor.queryPage("m", new DataPageQuery(Map.of(), Map.of(),
                List.of(new DataPageQuery.Sort("pid", true)), 1, 20));
        ArgumentCaptor<DynamicQueryRequest> cap = ArgumentCaptor.forClass(DynamicQueryRequest.class);
        verify(dynamicDataService).list(eq("m"), cap.capture());
        assertThat(cap.getValue().getSortFields()).hasSize(1);
        assertThat(cap.getValue().getSortFields().getFirst().getDirection())
                .isEqualTo(SortField.SortDirection.DESC);
    }

    @Test
    void queryPage_rejectsIncompleteHostResultsInsteadOfPretendingTheListIsEmpty() {
        when(dynamicDataService.list(eq("m"), any(DynamicQueryRequest.class)))
                .thenReturn(new PaginationResult<>());
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> accessor.queryPage("m",
                new DataPageQuery(Map.of(), Map.of(), List.of(), 1, 20)))
                .isInstanceOf(IllegalStateException.class).hasMessageContaining("incomplete");
    }

    @Test
    void queryPage_preservesHostPermissionDenial() {
        when(dynamicDataService.list(eq("m"), any(DynamicQueryRequest.class)))
                .thenThrow(new AccessDeniedException("private host detail"));
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> accessor.queryPage("m",
                new DataPageQuery(Map.of(), Map.of(), List.of(), 1, 20)))
                .isInstanceOf(DataAccessorException.class)
                .satisfies(error -> assertThat(((DataAccessorException) error).code())
                        .isEqualTo(DataAccessErrorCode.PERMISSION_DENIED));
    }

    @Test
    void getById_delegates() {
        when(dynamicDataService.getById("m", "1")).thenReturn(Map.of("id", "1"));
        assertThat(accessor.getById("m", "1")).containsEntry("id", "1");
    }

    @Test
    void getByIdOrNull_returnsRecord_whenPresent() {
        when(dynamicDataService.getById("m", "1")).thenReturn(Map.of("id", "1"));
        assertThat(accessor.getByIdOrNull("m", "1")).containsEntry("id", "1");
    }

    @Test
    void getByIdOrNull_mapsTypedNotFoundToNull_regression() {
        // 2026-10-24: the typed platform exception is the not-found contract —
        // no coupling to the message text, so a rewording can't break lookups.
        when(dynamicDataService.getById("m", "missing"))
                .thenThrow(new com.auraboot.framework.meta.exception.MetaRecordNotFoundException("m", "missing"));
        assertThat(accessor.getByIdOrNull("m", "missing")).isNull();
    }

    @Test
    void getByIdOrNull_reraisesUnrelatedFailures() {
        when(dynamicDataService.getById("m", "1"))
                .thenThrow(new com.auraboot.framework.meta.exception.MetaServiceException("boom"));
        org.assertj.core.api.Assertions.assertThatThrownBy(() -> accessor.getByIdOrNull("m", "1"))
                .isInstanceOf(com.auraboot.framework.meta.exception.MetaServiceException.class)
                .hasMessageContaining("boom");
    }

    @Test
    void getById_translatesHostPermissionDenialToStablePluginErrorCode() {
        AccessDeniedException denied = new AccessDeniedException("host-specific detail");
        when(dynamicDataService.getById("m", "1")).thenThrow(denied);

        org.assertj.core.api.Assertions.assertThatThrownBy(() -> accessor.getById("m", "1"))
                .isInstanceOf(DataAccessorException.class)
                .satisfies(error -> assertThat(((DataAccessorException) error).code())
                        .isEqualTo(DataAccessErrorCode.PERMISSION_DENIED))
                .hasCause(denied)
                .hasMessageNotContaining("host-specific detail");
    }

    @Test
    void query_builds_EQ_conditions_from_filters_map() {
        when(dynamicDataService.list(eq("m"), any(DynamicQueryRequest.class)))
            .thenReturn(PaginationResult.of(List.of(Map.of("a", 1)), 1L, 1, 1000));

        List<Map<String, Object>> rows = accessor.query("m", Map.of("status", "open"));
        assertThat(rows).hasSize(1);

        ArgumentCaptor<DynamicQueryRequest> cap = ArgumentCaptor.forClass(DynamicQueryRequest.class);
        verify(dynamicDataService).list(eq("m"), cap.capture());
        DynamicQueryRequest req = cap.getValue();
        assertThat(req.getPageNum()).isEqualTo(1);
        assertThat(req.getPageSize()).isEqualTo(1000);
        assertThat(req.getConditions()).hasSize(1);
        QueryCondition c = req.getConditions().get(0);
        assertThat(c.getFieldName()).isEqualTo("status");
        assertThat(c.getOperator()).isEqualTo(QueryCondition.Operator.EQ);
        assertThat(c.getValue()).isEqualTo("open");
    }

    @Test
    void exactNullDimensionUsesIsNullRatherThanSqlNullEquality() {
        when(dynamicDataService.list(eq("m"), any(DynamicQueryRequest.class)))
                .thenReturn(PaginationResult.of(List.of(), 0L, 1, 1000));
        var filters = new java.util.HashMap<String, Object>();
        filters.put("lot_id", null);
        accessor.query("m", filters);
        ArgumentCaptor<DynamicQueryRequest> request = ArgumentCaptor.forClass(DynamicQueryRequest.class);
        verify(dynamicDataService).list(eq("m"), request.capture());
        assertThat(request.getValue().getConditions()).singleElement().satisfies(condition -> {
            assertThat(condition.getFieldName()).isEqualTo("lot_id");
            assertThat(condition.getOperator()).isEqualTo(QueryCondition.Operator.IS_NULL);
        });
    }

    @Test
    void query_with_null_filters_uses_empty_conditions() {
        when(dynamicDataService.list(eq("m"), any(DynamicQueryRequest.class)))
            .thenReturn(PaginationResult.of(List.of(), 0L, 1, 1000));

        accessor.query("m", null);

        ArgumentCaptor<DynamicQueryRequest> cap = ArgumentCaptor.forClass(DynamicQueryRequest.class);
        verify(dynamicDataService).list(eq("m"), cap.capture());
        assertThat(cap.getValue().getConditions()).isEmpty();
    }

    @Test
    void query_returns_empty_list_when_records_null() {
        PaginationResult<Map<String, Object>> r = new PaginationResult<>();
        r.setRecords(null);
        when(dynamicDataService.list(eq("m"), any())).thenReturn(r);
        assertThat(accessor.query("m", Map.of())).isEmpty();
    }

    @Test
    void query_collects_every_page_promised_by_the_data_accessor_contract() {
        List<Map<String, Object>> firstPage = java.util.stream.IntStream.range(0, 1000)
                .mapToObj(index -> Map.<String, Object>of("id", index))
                .toList();
        when(dynamicDataService.list(eq("m"), any(DynamicQueryRequest.class)))
                .thenAnswer(invocation -> {
                    DynamicQueryRequest request = invocation.getArgument(1);
                    return request.getPageNum() == 1
                            ? PaginationResult.of(firstPage, 1001L, 1, 1000)
                            : PaginationResult.of(List.of(Map.of("id", 1000)), 1001L, 2, 1000);
                });

        assertThat(accessor.query("m", Map.of())).hasSize(1001);

        ArgumentCaptor<DynamicQueryRequest> cap = ArgumentCaptor.forClass(DynamicQueryRequest.class);
        verify(dynamicDataService, times(2)).list(eq("m"), cap.capture());
        assertThat(cap.getAllValues()).extracting(DynamicQueryRequest::getPageNum)
                .containsExactly(1, 2);
    }

    @Test
    void processingBatchNeverReusesPreviousVisibilityOrRetriesMissingRows() {
        var keys = List.of("a", "b");
        Map<String, Map<String, Object>> visible = Map.of("a", Map.of("pid", "a"));
        when(dynamicDataService.getByPidsForProcessing("m", keys))
                .thenReturn(java.util.Optional.of(visible))
                .thenReturn(java.util.Optional.of(Map.of()))
                .thenReturn(java.util.Optional.empty());
        assertThat(accessor.getByPidsForProcessing("m", List.of("a", "a", "b"))).contains(visible);
        assertThat(accessor.getByPidsForProcessing("m", keys).orElseThrow()).isEmpty();
        assertThat(accessor.getByPidsForProcessing("m", keys)).isEmpty();
        verify(dynamicDataService, org.mockito.Mockito.times(3)).getByPidsForProcessing("m", keys);
        org.mockito.Mockito.verifyNoMoreInteractions(dynamicDataService);
    }

    @Test
    void processingBatchRejectsOversizeAndBlankIdsBeforeAccess() {
        assertThat(accessor.getByPidsForProcessing("m", List.of()).orElseThrow()).isEmpty();
        org.junit.jupiter.api.Assertions.assertThrows(IllegalArgumentException.class,
                () -> accessor.getByPidsForProcessing("m", List.of("a", " ")));
        org.junit.jupiter.api.Assertions.assertThrows(IllegalArgumentException.class,
                () -> accessor.getByPidsForProcessing("m", java.util.Collections.nCopies(101, "a")));
        org.mockito.Mockito.verifyNoInteractions(dynamicDataService);
    }

    @Test
    void queryMatchingAnyKeepsExactScopeAndBoundsTheList() {
        Map<String, Object> scope = Map.of("type", "LOT");
        assertThat(accessor.queryMatchingAny("m", scope, "code", List.of()).orElseThrow()).isEmpty();
        org.junit.jupiter.api.Assertions.assertThrows(IllegalArgumentException.class,
                () -> accessor.queryMatchingAny("m", scope, "type", List.of("A")));
        org.junit.jupiter.api.Assertions.assertThrows(IllegalArgumentException.class,
                () -> accessor.queryMatchingAny("m", scope, "code", java.util.Collections.nCopies(101, "A")));
        when(dynamicDataService.list(eq("m"), any(DynamicQueryRequest.class)))
                .thenReturn(PaginationResult.of(List.of(Map.of("code", "A")), 1L, 1, 1000));
        assertThat(accessor.queryMatchingAny("m", scope, "code", List.of("A", "B", "A")).orElseThrow()).hasSize(1);
        ArgumentCaptor<DynamicQueryRequest> cap = ArgumentCaptor.forClass(DynamicQueryRequest.class);
        verify(dynamicDataService).list(eq("m"), cap.capture());
        var filters = cap.getValue().getConditions();
        assertThat(filters).hasSize(2);
        assertThat(filters.get(0).getFieldName()).isEqualTo("type");
        assertThat(filters.get(0).getOperator()).isEqualTo(QueryCondition.Operator.EQ);
        assertThat(filters.get(0).getValue()).isEqualTo("LOT");
        assertThat(filters.get(1).getOperator()).isEqualTo(QueryCondition.Operator.IN);
        assertThat(filters.get(1).getValues()).containsExactly("A", "B");
    }

    @Test
    void queryIn_builds_IN_condition_from_distinct_non_null_values() {
        when(dynamicDataService.list(eq("m"), any(DynamicQueryRequest.class)))
            .thenReturn(PaginationResult.of(List.of(Map.of("code", "A")), 1L, 1, 1000));

        List<Map<String, Object>> rows = accessor.queryIn("m", "code", java.util.Arrays.asList("A", "B", "A", null));
        assertThat(rows).hasSize(1);

        ArgumentCaptor<DynamicQueryRequest> cap = ArgumentCaptor.forClass(DynamicQueryRequest.class);
        verify(dynamicDataService).list(eq("m"), cap.capture());
        DynamicQueryRequest req = cap.getValue();
        assertThat(req.getPageNum()).isEqualTo(1);
        assertThat(req.getPageSize()).isEqualTo(1000);
        assertThat(req.getConditions()).hasSize(1);
        QueryCondition c = req.getConditions().get(0);
        assertThat(c.getFieldName()).isEqualTo("code");
        assertThat(c.getOperator()).isEqualTo(QueryCondition.Operator.IN);
        assertThat(c.getValues()).containsExactly("A", "B");
        assertThat(c.getValue()).isNull();
    }

    @Test
    void queryIn_returns_empty_without_query_when_values_are_empty_or_null_only() {
        assertThat(accessor.queryIn("m", "code", null)).isEmpty();
        assertThat(accessor.queryIn("m", "code", List.of())).isEmpty();
        assertThat(accessor.queryIn("m", "code", java.util.Arrays.asList(null, null))).isEmpty();

        verifyNoInteractions(dynamicDataService);
    }

    @Test
    void create_delegates() {
        when(dynamicDataService.create(eq("m"), any())).thenReturn(Map.of("id", "1"));
        assertThat(accessor.create("m", Map.of("a", 1))).containsEntry("id", "1");
    }

    @Test
    void create_defensivelyCopiesImmutablePluginPayload() {
        Map<String, Object> immutable = Map.of("occurred_at", "2026-08-13T00:00:00Z");
        doAnswer(invocation -> {
            Map<String, Object> delegated = invocation.getArgument(1);
            delegated.put("normalized", true);
            return delegated;
        }).when(dynamicDataService).create(eq("m"), any());

        assertThat(accessor.create("m", immutable)).containsEntry("normalized", true);
        assertThat(immutable).doesNotContainKey("normalized");
    }

    @Test
    void tryCreate_returnsEmptyOnlyForUniqueViolation() {
        doThrow(new DuplicateKeyException("duplicate"))
                .when(dynamicDataService).create(eq("m"), any());

        assertThat(accessor.tryCreate("m", Map.of("operation_key", "op-1"))).isEmpty();
    }

    @Test
    void tryCreate_returnsEmptyForStructuredUniqueValidation() {
        ValidationResult result = ValidationResult.builder()
                .valid(false)
                .errors(List.of("Field 'Operation key' value 'op-1' already exists"))
                .build();
        doThrow(new ValidationException("Validation failed", result))
                .when(dynamicDataService).create(eq("m"), any());

        assertThat(accessor.tryCreate("m", Map.of("operation_key", "op-1"))).isEmpty();
    }

    @Test
    void update_delegates() {
        when(dynamicDataService.update("m", "1", Map.of("a", 2))).thenReturn(Map.of("id", "1", "a", 2));
        assertThat(accessor.update("m", "1", Map.of("a", 2))).containsEntry("a", 2);
    }

    @Test
    void update_defensivelyCopiesImmutablePluginPayload() {
        Map<String, Object> immutable = Map.of("status", "claimed");
        doAnswer(invocation -> {
            Map<String, Object> delegated = invocation.getArgument(2);
            delegated.put("normalized", true);
            return delegated;
        }).when(dynamicDataService).update(eq("m"), eq("1"), any());

        assertThat(accessor.update("m", "1", immutable)).containsEntry("normalized", true);
        assertThat(immutable).doesNotContainKey("normalized");
    }

    @Test
    void compareAndSet_delegatesAtomicTransition() {
        when(dynamicDataService.compareAndSet("m", "1", "status", "accepted", "superseded"))
                .thenReturn(true);

        assertThat(accessor.compareAndSet("m", "1", "status", "accepted", "superseded"))
                .isTrue();
        verify(dynamicDataService)
                .compareAndSet("m", "1", "status", "accepted", "superseded");
    }

    @Test
    void compareAndSet_delegatesAtomicMultiFieldTransition() {
        Map<String, Object> nextValues = new java.util.HashMap<>();
        nextValues.put("status", "available");
        nextValues.put("lease_token", null);
        when(dynamicDataService.compareAndSet("m", "1", "lease_token", "op:commit", nextValues))
                .thenReturn(true);

        assertThat(accessor.compareAndSet("m", "1", "lease_token", "op:commit", nextValues))
                .isTrue();
        verify(dynamicDataService)
                .compareAndSet("m", "1", "lease_token", "op:commit", nextValues);
    }

    @Test
    void batchCreate_returns_successItems_when_present() {
        DynamicBatchResponse resp = new DynamicBatchResponse();
        resp.setSuccessItems(List.of(Map.of("id", "a"), Map.of("id", "b")));
        when(dynamicDataService.batchCreate(eq("m"), any())).thenReturn(resp);

        List<Map<String, Object>> r = accessor.batchCreate("m", List.of(Map.of("a", 1)));
        assertThat(r).hasSize(2);
    }

    @Test
    void batchCreate_falls_back_to_input_when_response_null() {
        when(dynamicDataService.batchCreate(eq("m"), any())).thenReturn(null);
        List<Map<String, Object>> input = List.of(Map.of("a", 1));
        assertThat(accessor.batchCreate("m", input)).isSameAs(input);
    }

    @Test
    void batchCreate_returns_empty_list_when_response_null_and_input_null() {
        when(dynamicDataService.batchCreate(eq("m"), any())).thenReturn(null);
        assertThat(accessor.batchCreate("m", null)).isEmpty();
    }

    @Test
    void delete_delegates() {
        accessor.delete("m", "1");
        verify(dynamicDataService).delete("m", "1");
    }

    @Test
    void batchDelete_delegatesOneDistinctNonBlankIdList() {
        accessor.batchDelete("m", java.util.Arrays.asList("1", "2", "1", null, ""));

        verify(dynamicDataService).batchDelete("m", List.of("1", "2"));
    }

    @Test
    void atomicIncrementDelegatesWithoutReadModifyWrite() {
        when(dynamicDataService.incrementWithinCap("m", "1", "counter", 1L, "cap"))
                .thenReturn(Optional.of(8L));

        assertThat(accessor.incrementWithinCap("m", "1", "counter", 1L, "cap"))
                .contains(8L);
        verify(dynamicDataService).incrementWithinCap("m", "1", "counter", 1L, "cap");
    }
}
