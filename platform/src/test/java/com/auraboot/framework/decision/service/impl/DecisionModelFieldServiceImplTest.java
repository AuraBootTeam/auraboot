package com.auraboot.framework.decision.service.impl;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.decision.dto.DecisionFactCatalogDTO;
import com.auraboot.framework.decision.dto.DecisionFactDTO;
import com.auraboot.framework.decision.dto.DecisionModelFieldDTO;
import com.auraboot.framework.decision.mapper.DrtVersionMapper;
import com.auraboot.framework.meta.dto.MetaFieldDTO;
import com.auraboot.framework.meta.entity.Model;
import com.auraboot.framework.meta.entity.payload.ExtensionBean;
import com.auraboot.framework.meta.service.DictService;
import com.auraboot.framework.meta.service.DictVersionService;
import com.auraboot.framework.meta.mapper.MetaModelMapper;
import com.auraboot.framework.meta.cache.MetadataRevision;
import com.auraboot.framework.meta.service.MetaModelService;
import com.auraboot.framework.meta.service.ModelFieldBindingService;
import com.auraboot.framework.permission.engine.model.FieldPermissionSet;
import com.auraboot.framework.permission.service.FieldPermissionService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.when;

@ExtendWith(MockitoExtension.class)
class DecisionModelFieldServiceImplTest {

    @Mock
    private DrtVersionMapper versionMapper;

    @Mock
    private MetaModelMapper metaModelMapper;

    @Mock
    private MetaModelService metaModelService;

    @Mock
    private ModelFieldBindingService modelFieldBindingService;

    @Mock
    private DictVersionService versions;

    @Mock
    private DictService dictService;

    @Mock
    private FieldPermissionService fieldPermissionService;

    private DecisionModelFieldServiceImpl service;

    @BeforeEach
    void setUp() {
        MetaContext.setContext(7L, 9L, "user-pid", "tester");
        service = new DecisionModelFieldServiceImpl(
                versionMapper,
                metaModelMapper,
                metaModelService,
                modelFieldBindingService,
                versions,
                dictService,
                fieldPermissionService, new MetadataRevision(org.mockito.Mockito.mock(com.auraboot.framework.meta.mapper.MetadataRevisionMapper.class),
                        new org.springframework.cache.caffeine.CaffeineCacheManager("modelFieldBindings", "catalogDictData")));
    }

    @AfterEach
    void tearDown() {
        MetaContext.clear();
    }

    @Test
    void listFieldsPreservesMetaModelOwnershipForFieldCatalogFiltering() {
        Model leaveRequest = model("m-leave", "wd_leave_request", "请假申请");
        Model agentMemory = model("m-agent", "agent_memory", "Agent 记忆");

        when(metaModelMapper.findCurrentByTenant()).thenReturn(List.of(leaveRequest, agentMemory));
        when(modelFieldBindingService.getModelFields("m-leave"))
                .thenReturn(List.of(field("wd_req_days", "integer", "请假天数")));
        when(modelFieldBindingService.getModelFields("m-agent"))
                .thenReturn(List.of(field("access_count", "integer", "访问次数")));
        when(versionMapper.findWithFieldRefs(7L)).thenReturn(List.of());

        List<DecisionModelFieldDTO> fields = service.listFields();

        assertThat(fields)
                .filteredOn(field -> "data.wd_req_days".equals(field.getPath()))
                .singleElement()
                .satisfies(field -> {
                    assertThat(field.getModelCode()).isEqualTo("wd_leave_request");
                    assertThat(field.getModelName()).isEqualTo("请假申请");
                    assertThat(field.getLabel()).isEqualTo("请假申请 / 请假天数");
                });
        assertThat(fields)
                .filteredOn(field -> "data.access_count".equals(field.getPath()))
                .singleElement()
                .satisfies(field -> {
                    assertThat(field.getModelCode()).isEqualTo("agent_memory");
                    assertThat(field.getModelName()).isEqualTo("Agent 记忆");
                    assertThat(field.getLabel()).isEqualTo("Agent 记忆 / 访问次数");
                });
    }

    @Test
    void getFactCatalogCarriesMaskingAndPermissionMetadataForRulePickers() {
        Model leaveRequest = model("m-leave", "wd_leave_request", "请假申请");

        when(metaModelMapper.findCurrentByTenant()).thenReturn(List.of(leaveRequest));
        when(modelFieldBindingService.getModelFields("m-leave"))
                .thenReturn(List.of(
                        field("wd_req_days", "decimal", "请假天数"),
                        field("wd_req_salary", "decimal", "敏感工资", true,
                                Map.of("masked", true, "permissionCode", "wd.leave.salary.read")),
                        field("wd_req_reason", "text", "请假原因", false, Map.of())));

        DecisionFactCatalogDTO catalog = service.getFactCatalog("wd_leave_request");

        DecisionFactDTO salary = catalog.getEntities().stream()
                .filter(entity -> "wd_leave_request".equals(entity.getModelCode()))
                .flatMap(entity -> entity.getFacts().stream())
                .filter(fact -> "data.wd_req_salary".equals(fact.getPath()))
                .findFirst()
                .orElseThrow();
        assertThat(salary.getMasked()).isTrue();
        assertThat(salary.getPermission()).isEqualTo("wd.leave.salary.read");
        assertThat(catalog.getEntities().stream()
                .flatMap(entity -> entity.getFacts().stream())
                .map(DecisionFactDTO::getPath))
                .contains("data.wd_req_days", "data.wd_req_salary")
                .doesNotContain("data.wd_req_reason");
    }

    @Test
    void getFactCatalogAppliesCurrentMemberFieldPermissionsForLowPrivilegePickers() {
        MetaContext.setMemberId(42L);
        Model leaveRequest = model("m-leave", "wd_leave_request", "请假申请");

        when(metaModelMapper.findCurrentByTenant()).thenReturn(List.of(leaveRequest));
        when(modelFieldBindingService.getModelFields("m-leave"))
                .thenReturn(List.of(
                        field("wd_req_days", "decimal", "请假天数"),
                        field("wd_req_note", "text", "备注"),
                        field("wd_req_salary", "decimal", "敏感工资")));
        when(fieldPermissionService.getFieldPermissions(42L, "wd_leave_request"))
                .thenReturn(new FieldPermissionSet(
                        Set.of("wd_req_days", "wd_req_note"),
                        Set.of("wd_req_days"),
                        Set.of("wd_req_salary")));

        DecisionFactCatalogDTO catalog = service.getFactCatalog("wd_leave_request");

        List<DecisionFactDTO> facts = catalog.getEntities().stream()
                .filter(entity -> "wd_leave_request".equals(entity.getModelCode()))
                .flatMap(entity -> entity.getFacts().stream())
                .toList();
        assertThat(facts)
                .extracting(DecisionFactDTO::getPath)
                .containsExactly("data.wd_req_days", "data.wd_req_note")
                .doesNotContain("data.wd_req_salary");
        assertThat(facts)
                .filteredOn(fact -> "data.wd_req_days".equals(fact.getPath()))
                .singleElement()
                .extracting(DecisionFactDTO::getEditable)
                .isEqualTo(Boolean.TRUE);
        assertThat(facts)
                .filteredOn(fact -> "data.wd_req_note".equals(fact.getPath()))
                .singleElement()
                .extracting(DecisionFactDTO::getEditable)
                .isEqualTo(Boolean.FALSE);
    }

    @Test
    void auditLoadsOnlyMatchedVisibleDictionariesOnce() {
        Model model = model("m", "leave", "Leave");
        var names = Set.of("kind", "alternate", "secret");
        when(metaModelMapper.findAuditCandidates(7L, null, names)).thenReturn(List.of(model));
        MetaContext.setMemberId(42L);
        when(fieldPermissionService.getFieldPermissions(42L, "leave")).thenReturn(
                new FieldPermissionSet(Set.of("kind", "alternate", "unrelated"), Set.of(), Set.of("secret")));
        var fields = List.of("kind", "alternate", "secret", "unrelated").stream().map(code -> {
            var f = field(code, "enum", code);
            f.setDictCode("alternate".equals(code) ? "kind" : code);
            return f;
        }).toList();
        when(modelFieldBindingService.getModelFields("m")).thenReturn(fields);
        var dict = new com.auraboot.framework.meta.entity.Dict();
        dict.setId(99L);
        dict.setStatus("published");
        when(versions.getCurrentVersion("kind")).thenReturn(dict);
        var item = new com.auraboot.framework.meta.entity.DictItem();
        item.setStatus("enabled");
        item.setLabel("Annual");
        item.setValue("annual");
        when(dictService.findEnabledItems(99L)).thenReturn(List.of(item));
        var result = service.getAuditCatalog(null, names, fact -> names.contains(fact.getPath().substring(5)));
        var facts = result.getEntities().getFirst().getFacts();
        assertThat(facts).extracting(DecisionFactDTO::getPath).containsExactly("data.alternate", "data.kind");
        assertThat(facts.getFirst().getAllowedValues().getFirst().getLabel()).isEqualTo("Annual");
        org.mockito.Mockito.verify(versions).getCurrentVersion("kind");
        org.mockito.Mockito.verify(dictService).findEnabledItems(99L);
        org.mockito.Mockito.verifyNoMoreInteractions(versions, dictService);
    }

    @Test
    void batchCacheRechecksMemberPermissionsBeforeResolvingDictionaries() {
        var first = model("a", "first", "First");
        var second = model("b", "second", "Second");
        first.setId(1L);
        second.setId(2L);
        when(metaModelMapper.findCurrentByTenant()).thenReturn(List.of(first, second));
        var publicField = field("kind", "enum", "Kind");
        var restricted = field("salary", "enum", "Salary");
        var other = field("type", "enum", "Type");
        publicField.setDictCode("kind");
        restricted.setDictCode("salary");
        other.setDictCode("type");
        when(modelFieldBindingService.loadModelFields(org.mockito.ArgumentMatchers.anyList()))
                .thenReturn(Map.of(1L, List.of(publicField, restricted), 2L, List.of(other)));
        MetaContext.setMemberId(42L);
        when(fieldPermissionService.getFieldPermissions(42L, "first"))
                .thenReturn(new FieldPermissionSet(Set.of("kind"), Set.of(), Set.of("salary")));
        var catalog = service.getFactCatalog(null);
        assertThat(catalog.getEntities().getFirst().getFacts()).extracting(DecisionFactDTO::getPath)
                .containsExactly("data.kind");
        var codes = org.mockito.ArgumentCaptor.<List<String>>captor();
        org.mockito.Mockito.verify(versions).currentByCodes(codes.capture());
        assertThat(codes.getValue()).containsExactlyInAnyOrder("kind", "type");

        MetaContext.setMemberId(43L);
        when(fieldPermissionService.getFieldPermissions(43L, "first"))
                .thenReturn(new FieldPermissionSet(Set.of("salary"), Set.of(), Set.of("kind")));
        var next = service.getFactCatalog(null);
        assertThat(next.getEntities().getFirst().getFacts()).extracting(DecisionFactDTO::getPath)
                .containsExactly("data.salary");
        org.mockito.Mockito.verify(modelFieldBindingService).loadModelFields(org.mockito.ArgumentMatchers.anyList());
    }

    private Model model(String pid, String code, String displayName) {
        Model model = new Model();
        model.setPid(pid);
        model.setCode(code);
        model.setStatus("published");
        ExtensionBean extension = new ExtensionBean();
        extension.setExtension(Map.of("displayName", displayName));
        model.setExtension(extension);
        return model;
    }

    private MetaFieldDTO field(String code, String dataType, String displayName) {
        return field(code, dataType, displayName, true, Map.of());
    }

    private MetaFieldDTO field(
            String code,
            String dataType,
            String displayName,
            boolean visible,
            Map<String, Object> feature) {
        return MetaFieldDTO.builder()
                .code(code)
                .dataType(dataType)
                .visible(visible)
                .feature(feature)
                .extension(Map.of("displayName", displayName))
                .build();
    }
}
