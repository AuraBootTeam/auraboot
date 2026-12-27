package com.auraboot.framework.agent.provider;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.meta.dto.MetaModelDTO;
import com.auraboot.framework.meta.service.MetaModelService;
import com.auraboot.framework.permission.engine.PermissionEvaluator;
import com.fasterxml.jackson.databind.ObjectMapper;

import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.Test;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.ValueOperations;

import java.math.BigDecimal;
import java.time.Duration;
import java.util.*;

class AnalysisHistoryTest {
    @AfterEach
    void clear() {
        MetaContext.clear();
    }

    private static void member(long tenant, long actor, long member) {
        MetaContext.setContext(tenant, actor, "human", "reader");
        MetaContext.setMemberId(member);
    }

    @Test
    @SuppressWarnings("unchecked")
    void referencesAreBoundToOwnerSessionCurrentDefinitionAndSourceExportRights() {
        var redis = mock(StringRedisTemplate.class);
        var records = new HashMap<String, String>();
        ValueOperations<String, String> ops = mock(ValueOperations.class);
        when(redis.opsForValue()).thenReturn(ops);
        when(ops.increment(anyString())).thenReturn(1L);
        when(ops.get(anyString())).thenAnswer(inv -> records.get(inv.getArgument(0)));
        doAnswer(
                        inv -> {
                            records.put(inv.getArgument(0), inv.getArgument(1));
                            return null;
                        })
                .when(ops)
                .set(anyString(), anyString(), eq(Duration.ofMinutes(30)));
        var models = mock(MetaModelService.class);
        var model = MetaModelDTO.builder().build();
        model.setPid("publication");
        model.setVersion(1);
        when(models.findByCode("orders")).thenReturn(model);
        var auth = mock(PermissionEvaluator.class);
        var history = new AnalysisHistory(Optional.of(redis), new ObjectMapper(), models, auth);
        var result = new HashMap<String, Object>();
        member(1, 2, 3);
        history.save(
                "chat",
                null,
                Map.of("page", "orders"),
                Set.of("orders"),
                result,
                List.of("A"),
                List.of("x"));
        var id = (String) result.get("analysisId");
        assertNotNull(id);
        assertEquals(id, history.load("1", "chat", "orders").id());
        assertEquals(id, history.load(null, "chat", "orders").id());
        assertThrows(IllegalArgumentException.class, () -> history.load(id, "other", "orders"));
        assertThrows(IllegalArgumentException.class, () -> history.load(id, "chat", "products"));
        assertThrows(IllegalArgumentException.class, () -> history.load(id, null, null));
        when(auth.canAction(3L, "orders", "export")).thenReturn(true);
        assertEquals(id, history.load(id, null, null).id());
        for (long[] row :
                List.of(new long[] {2, 2, 3}, new long[] {1, 4, 3}, new long[] {1, 2, 4})) {
            member(row[0], row[1], row[2]);
            assertThrows(IllegalArgumentException.class, () -> history.load(id, "chat", "orders"));
            assertThrows(IllegalArgumentException.class, () -> history.forAction(id));
        }
        member(1, 2, 3);
        model.setVersion(2);
        assertThrows(IllegalArgumentException.class, () -> history.load(id, null, null));
        model.setVersion(1);
        records.clear();
        assertThrows(IllegalArgumentException.class, () -> history.forAction(id));
    }

    @Test
    void conversionsUseExplicitDimensionsAndKeepExactFractions() {
        var clock = MetricUnits.from("用时（小时）");
        assertEquals(
                "75",
                clock.convert(new RelatedAggregation.Cell(new BigDecimal("1.25"), 1), "分钟")
                        .display());
        assertThrows(IllegalArgumentException.class, () -> clock.convert(null, "千米"));
        assertThrows(IllegalArgumentException.class, () -> MetricUnits.from("未声明"));
        assertEquals(
                "0.003",
                MetricUnits.from("重量(克)")
                        .convert(new RelatedAggregation.Cell(BigDecimal.valueOf(3), 1), "千克")
                        .display());
    }

    @Test
    void incompatibleUnitNoticeDoesNotInventSourceUnits() {
        String padded = "工时（小时）" + " ".repeat(100_000);
        assertFalse(MetricUnits.incompatibleRequest(padded + "结束"));
        assertTrue(MetricUnits.incompatibleRequest(padded + "换算为千克。"));
        assertTrue(MetricUnits.incompatibleRequest(padded + "平均值 , 折算成米。"));
        assertTrue(MetricUnits.incompatibleRequest("维修时长（小时）合计，换算为千克。"));
        assertFalse(MetricUnits.incompatibleRequest("维修时长（小时）合计，换算为分钟。"));
        assertFalse(MetricUnits.incompatibleRequest("工时合计，换算为千克。"));
        assertFalse(MetricUnits.incompatibleRequest("长度（米）合计，换算为厘米。"));
    }
}
