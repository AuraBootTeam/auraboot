package com.auraboot.framework.agent.provider;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.dto.DynamicQueryRequest;
import com.auraboot.framework.meta.dto.PaginationResult;
import com.auraboot.framework.meta.mapper.DynamicDataMapper;
import com.auraboot.framework.meta.service.DynamicDataService;
import com.auraboot.framework.permission.engine.PermissionEvaluator;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.*;
import static org.mockito.Mockito.*;

class RelatedRecordQueryTest {
    private static final String ROOT = "01MAVBYX098JFBNF53JJZYG09Q";
    private final DynamicDataService data = mock(DynamicDataService.class);
    private final DynamicDataMapper mapper = mock(DynamicDataMapper.class);
    private final PublishedPageGuide guide = mock(PublishedPageGuide.class);
    private final PermissionEvaluator permissions = mock(PermissionEvaluator.class);
    private final DslToolProvider dsl = mock(DslToolProvider.class);
    private final RelatedRecordQuery query = new RelatedRecordQuery(data, mapper, guide,
            permissions, dsl, mock(PageTimelineSource.class));

    @BeforeEach void open() {
        MetaContext.setContext(1L, 2L, "human", "test");
        MetaContext.setMemberId(3L);
    }

    @AfterEach void close() { MetaContext.clear(); }

    private static Map<String, Object> input(String... labels) {
        return Map.of("page", "asset", "anchor", ROOT, "path", List.of(labels));
    }

    @Test void rejectsMixedTenantsOversizedPathsAndMissingPermissionsBeforeDataAccess() {
        assertThrows(IllegalArgumentException.class, () -> query.execute(4L, input("Jobs")));
        assertThrows(IllegalArgumentException.class, () -> query.execute(1L, input("a", "b", "c", "d")));
        assertThrows(IllegalArgumentException.class, () -> query.execute(1L, input("Jobs")));
        verifyNoInteractions(data, mapper);
    }

    @Test void onlyUniqueBusinessLabelsOrExplicitRelationshipFieldsIdentifyAnEdge() {
        var links = List.of(
                new PublishedPageGuide.Link("job", "owner", "asset", "Jobs", "Owner", "Asset"),
                new PublishedPageGuide.Link("job", "backup", "asset", "Jobs", "Backup", "Asset"));
        assertEquals(2, RelatedRecordQuery.edges("asset", links, "Jobs").size());
        var chosen = RelatedRecordQuery.edges("asset", links, "Jobs（Backup）").get(0);
        assertTrue(chosen.reverse());
        assertEquals("backup", chosen.field());
        assertFalse(RelatedRecordQuery.edges("job", links, "Asset（Owner）").get(0).reverse());
        assertTrue(RelatedRecordQuery.edges("asset", links, "job").isEmpty());
    }

    @Test void hidesRestrictedFieldsAndUnknownDictionaryKeys() {
        var node = new RelatedRecordQuery.Node("job", "Jobs", "name", Set.of("name", "state", "created_at"),
                Map.of("name", info("string", "Name"), "cost", info("money", "Cost"),
                        "created_at", info("datetime", "Created"),
                        "state", new DslToolProvider.FieldSchemaInfo("enum", false, false,
                                Map.of("done", "Repaired"), null, "Status")));
        assertEquals(Map.of("Jobs · Name", "Motor"), RelatedRecordQuery.project(node,
                Map.of("name", "Motor", "cost", 12, "state", "hidden", "created_at", "yesterday")));
        assertEquals(Map.of("Jobs · Status", "Repaired"), RelatedRecordQuery.project(node, Map.of("state", "done")));
    }

    private static DslToolProvider.FieldSchemaInfo info(String type, String label) {
        return new DslToolProvider.FieldSchemaInfo(type, false, false, Map.of(), null, label);
    }

    @Test void checksReturnedJoinKeysAndMarksTruncation() {
        when(permissions.canAction(eq(3L), anyString(), eq("read"))).thenReturn(true);
        when(guide.visibleFields(anyString())).thenReturn(Set.of("pid", "owner", "name"));
        when(mapper.selectByQuery(anyString(), anyMap())).thenReturn(List.of(
                Map.of("label", "Jobs", "title", "name", "code", "owner", "data_type", "reference"),
                Map.of("label", "Jobs", "title", "name", "code", "name", "data_type", "string")));
        when(dsl.loadModelFieldInfo(eq(1L), anyString())).thenReturn(Map.of("name", info("string", "Name")));
        when(guide.neighborhood("asset", true)).thenReturn(new PublishedPageGuide.Neighborhood(
                List.of(new PublishedPageGuide.Link("job", "owner", "asset", "Jobs", "Owner", "Assets")),
                Set.of("owner"), false));
        when(data.getById("asset", ROOT)).thenReturn(Map.of("pid", ROOT));
        when(data.list(eq("job"), any(DynamicQueryRequest.class))).thenReturn(
                new PaginationResult<>(List.of(Map.of("owner", ROOT, "name", "Repair")), 24L, 1, 20))
                .thenReturn(new PaginationResult<>(List.of(Map.of("owner", "other", "name", "Wrong")), 1L, 1, 20));
        var result = query.execute(1L, input("Jobs"));
        assertEquals(true, result.get("partial"));
        assertEquals(List.of(Map.of("Jobs · Name", "Repair")), result.get("rows"));
        assertThrows(IllegalArgumentException.class, () -> query.execute(1L, input("Jobs")));
    }
}
