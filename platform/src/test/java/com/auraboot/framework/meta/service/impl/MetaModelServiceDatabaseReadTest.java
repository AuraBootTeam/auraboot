package com.auraboot.framework.meta.service.impl;

import com.auraboot.framework.application.release.ApplicationRuntimeDefinitionCatalog;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.dto.ModelDefinition;
import com.auraboot.framework.meta.mapper.*;
import com.auraboot.framework.meta.service.QueryBuilderService;
import com.auraboot.framework.permission.service.AutoPermissionAssignmentService;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.context.ApplicationEventPublisher;
import org.springframework.test.util.ReflectionTestUtils;
import java.util.Optional;
import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.*;

class MetaModelServiceDatabaseReadTest {
    @Test void coldDefinitionUsesOneTenantModelAndOneFieldSnapshotForRelations() {
        MetaContext.setContext(1L, 7L, null, "system");
        var models = mock(MetaModelMapper.class);
        var fields = mock(MetaFieldMapper.class);
        var bindings = mock(MetaModelFieldBindingMapper.class);
        var service = new MetaModelServiceImpl(models, fields, mock(QueryBuilderService.class),
                bindings, mock(AutoPermissionAssignmentService.class), mock(MetaDefinitionCacheService.class),
                mock(ApplicationEventPublisher.class), mock(ApplicationRuntimeDefinitionCatalog.class));
        ReflectionTestUtils.setField(service, "objectMapper", new com.fasterxml.jackson.databind.ObjectMapper());
        var model = new com.auraboot.framework.meta.entity.Model();
        model.setId(17L);
        model.setCode("fixture_board");
        var binding = new com.auraboot.framework.meta.entity.ModelFieldBinding();
        binding.setFieldId(29L);
        binding.setFieldOrder(1);
        var field = new com.auraboot.framework.meta.entity.Field();
        field.setId(29L);
        field.setCode("parent_id");
        field.setDataType("string");
        var target = new com.auraboot.framework.meta.entity.payload.FieldRefTargetBean();
        target.setTargetEntity("fixture_panel");
        var bidi = new com.auraboot.framework.meta.entity.payload.FieldRefTargetBean.BidirectionalConfig();
        bidi.setRelationType("MANY_TO_ONE");
        target.setBidirectional(bidi);
        field.setRefTarget(target);
        when(models.findCurrentByCodeForTenant(1L, "fixture_board")).thenReturn(model);
        when(bindings.findByModelId(17L)).thenReturn(java.util.List.of(binding));
        when(fields.findByIds(java.util.List.of(29L))).thenReturn(java.util.List.of(field));
        var result = service.getModelDefinitionFromDb("fixture_board").orElseThrow();
        assertThat(result.getFields()).extracting(f -> f.getCode()).contains("parent_id", "pid");
        assertThat(result.getRelations()).singleElement().satisfies(r -> {
            assertThat(r.getSourceModel()).isEqualTo("fixture_board");
            assertThat(r.getTargetModel()).isEqualTo("fixture_panel");
        });
        verify(models).findCurrentByCodeForTenant(1L, "fixture_board");
        verify(bindings).findByModelId(17L);
        verify(fields).findByIds(java.util.List.of(29L));
        verifyNoMoreInteractions(models, bindings, fields);
    }

    @Test void unpublishArchivesModelAndRetainsItsTable() {
        MetaContext.setContext(1L,7L,null,"system");
        var mapper=mock(MetaModelMapper.class);
        var service=new MetaModelServiceImpl(mapper,mock(MetaFieldMapper.class),mock(QueryBuilderService.class),
            mock(MetaModelFieldBindingMapper.class),mock(AutoPermissionAssignmentService.class),mock(MetaDefinitionCacheService.class),
            mock(ApplicationEventPublisher.class),mock(ApplicationRuntimeDefinitionCatalog.class));
        var model=new com.auraboot.framework.meta.entity.Model();
        model.setTenantId(1L);
        model.setPid("model1");
        model.setCode("report_lines");
        model.setStatus("published");
        model.setIsCurrent(true);
        when(mapper.findByPid("model1")).thenReturn(model);
        service.unpublish("model1");
        assertThat(model.getStatus()).isEqualTo("archived");
        assertThat(model.isCurrentVersion()).isFalse();
        assertThatThrownBy(()->service.unpublish("model1")).isInstanceOf(RuntimeException.class);
        verify(mapper,times(1)).updateById(model);
    }

    @Test void inlineStorageRequiresAPersistentBusinessField() {
        var service = new MetaModelServiceImpl(mock(MetaModelMapper.class), mock(MetaFieldMapper.class),
                mock(QueryBuilderService.class), mock(MetaModelFieldBindingMapper.class),
                mock(AutoPermissionAssignmentService.class), mock(MetaDefinitionCacheService.class),
                mock(ApplicationEventPublisher.class), mock(ApplicationRuntimeDefinitionCatalog.class));
        ReflectionTestUtils.setField(service, "objectMapper", new com.fasterxml.jackson.databind.ObjectMapper());
        var model = new com.auraboot.framework.meta.entity.Model();
        assertThat(service.hasDeclaredPhysicalField(model)).isFalse();
        var extension = new com.auraboot.framework.meta.entity.payload.ExtensionBean();
        model.setExtension(extension);
        extension.setExtension(java.util.Map.of("fields", java.util.List.of(
                java.util.Map.of("code", "pid", "dataType", "string"),
                java.util.Map.of("code", "label"),
                java.util.Map.of("code", "temporary", "dataType", "string", "virtualType", "transient"))));
        assertThat(service.hasDeclaredPhysicalField(model)).isFalse();
        extension.setExtension(java.util.Map.of("fields", java.util.List.of(
                java.util.Map.of("code", "amount", "dataType", "decimal"))));
        assertThat(service.hasDeclaredPhysicalField(model)).isTrue();
    }

    @AfterEach void clear() { MetaContext.clear(); }

    @Test void explicitDatabaseReadBypassesAValidButOlderRuntimeReleaseSnapshot() {
        MetaContext.setContext(1L,7L,null,"system");
        var mapper=mock(MetaModelMapper.class);
        var cache=mock(MetaDefinitionCacheService.class);
        var release=mock(ApplicationRuntimeDefinitionCatalog.class);
        var service=new MetaModelServiceImpl(mapper,mock(MetaFieldMapper.class),mock(QueryBuilderService.class),
            mock(MetaModelFieldBindingMapper.class),mock(AutoPermissionAssignmentService.class),cache,
            mock(ApplicationEventPublisher.class),release);
        ReflectionTestUtils.setField(service,"defaultApplicationCode","app");
        ReflectionTestUtils.setField(service,"applicationRuntimePrimaryEnabled",true);
        var old=ModelDefinition.builder().code("shared_bid").build();
        when(release.findModel(1L,"app","shared_bid")).thenReturn(Optional.of(old));
        assertThat(service.getModelDefinition("shared_bid")).contains(old);
        assertThat(service.getModelDefinitionFromDb("shared_bid")).isEmpty();
        verify(mapper).findCurrentByCodeForTenant(1L, "shared_bid");
        verify(mapper, never()).findCurrentByCode(anyString());
        verify(cache).evict("shared_bid");
        verify(cache,never()).getModelDefinition(anyString(),any());
        assertThat(service.getModelDefinition("shared_bid")).contains(old);
        verify(release,times(2)).findModel(1L,"app","shared_bid");
    }
}
