package com.auraboot.framework.inbox.service;

import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.metadata.IPage;
import com.baomidou.mybatisplus.core.metadata.TableInfoHelper;
import com.auraboot.framework.inbox.model.InboxItem;
import com.auraboot.framework.inbox.mapper.InboxItemMapper;
import org.junit.jupiter.api.Test;
import org.mockito.ArgumentCaptor;

import java.util.List;
import java.util.Map;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyInt;
import static org.mockito.Mockito.*;

/**
 * Contract: listByUser's status filter is case-insensitive. Rows are stored
 * lowercase; the historic uppercase Javadoc form ("PENDING") silently matched
 * 0 rows — the root cause of the inbox_empty fixture dismissing nothing.
 */
class InboxServiceStatusCaseTest {

    @SuppressWarnings("unchecked")
    private Map<String, Object> capturedStatusValues(String status) {
        // Lambda column resolution requires the MP TableInfo cache.
        TableInfoHelper.initTableInfo(
                new org.apache.ibatis.builder.MapperBuilderAssistant(
                        new MybatisConfiguration(), ""), InboxItem.class);
        InboxItemMapper mapper = mock(InboxItemMapper.class);
        IPage<InboxItem> page = mock(IPage.class);
        when(page.getRecords()).thenReturn(List.of());
        when(mapper.selectPage(any(), any())).thenReturn(page);

        InboxServiceImpl service = new InboxServiceImpl(mapper);
        service.listByUser(1L, 2L, (String) null, status, 1, 20);

        ArgumentCaptor<LambdaQueryWrapper<InboxItem>> captor =
                ArgumentCaptor.forClass((Class) LambdaQueryWrapper.class);
        verify(mapper).selectPage(any(), captor.capture());
        LambdaQueryWrapper<InboxItem> w = captor.getValue();
        // Params materialize lazily on SQL rendering in this MP version.
        w.getSqlSegment();
        return w.getParamNameValuePairs();
    }

    @Test
    void statusFilterIsNormalizedToLowercase() {
        Map<String, Object> values = capturedStatusValues("PENDING");
        assertTrue(values.containsValue("pending"),
                "uppercase PENDING must query the stored lowercase form, got " + values);
    }

    @Test
    void statusFilterAcceptsLowercaseAsIs() {
        Map<String, Object> values = capturedStatusValues("pending");
        assertTrue(values.containsValue("pending"), "lowercase passthrough, got " + values);
    }

    @Test
    void blankStatusAddsNoStatusCondition() {
        Map<String, Object> values = capturedStatusValues("  ");
        assertFalse(values.containsValue("pending") || values.containsValue("PENDING"),
                "blank status must not filter, got " + values);
    }
    @Test void protectedAnnouncementTitlesNeverEnterGenericPreCommitPushPayloads() {
        InboxItemMapper mapper=mock(InboxItemMapper.class);
        InboxRealtimePushPort push=mock(InboxRealtimePushPort.class);
        InboxServiceImpl service=new InboxServiceImpl(mapper);
        org.springframework.test.util.ReflectionTestUtils.setField(service,"realtimePushPort",push);
        InboxItem item=new InboxItem();item.setTenantId(1L);item.setUserId(2L);
        item.setItemType("announcement_ack");item.setTitle("Protected frozen title");
        service.createItem(item);
        verify(mapper).insert(item);verifyNoInteractions(push);
        InboxItem ordinary=new InboxItem();ordinary.setTenantId(1L);ordinary.setUserId(2L);ordinary.setItemType("task");
        service.createItem(ordinary);verify(push).pushNewItem(ordinary);
    }


    @Test
    @SuppressWarnings("unchecked")
    void previewKeepsVisibilityAndLimitWithoutCounting() {
        TableInfoHelper.initTableInfo(new org.apache.ibatis.builder.MapperBuilderAssistant(
                new MybatisConfiguration(), ""), InboxItem.class);
        InboxItemMapper mapper = mock(InboxItemMapper.class);
        when(mapper.selectPage(any(), any())).thenAnswer(call -> call.getArgument(0));
        InboxServiceImpl service = new InboxServiceImpl(mapper);
        List<String> types = List.of("task", "approval");
        IPage<InboxItem> preview = service.listWithoutTotal(1L, 2L, types, "PENDING", 1, 8);
        IPage<InboxItem> full = service.listByUser(1L, 2L, types, "PENDING", 1, 8);
        assertFalse(preview.searchCount());
        assertEquals(-1L, preview.getTotal());
        assertEquals(8L, preview.getSize());
        assertTrue(full.searchCount());
        ArgumentCaptor<LambdaQueryWrapper<InboxItem>> query = ArgumentCaptor.forClass((Class) LambdaQueryWrapper.class);
        verify(mapper, times(2)).selectPage(any(), query.capture());
        var first = query.getAllValues().get(0);
        var second = query.getAllValues().get(1);
        assertEquals(second.getSqlSegment(), first.getSqlSegment());
        assertEquals(second.getParamNameValuePairs(), first.getParamNameValuePairs());
        assertTrue(first.getSqlSegment().contains("ab_announcement_recipient"));
        assertEquals(1L, service.listWithoutTotal(1L, 2L, types, "pending", 1, -1).getSize());
    }
}
