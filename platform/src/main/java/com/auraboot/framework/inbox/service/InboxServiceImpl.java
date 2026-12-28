package com.auraboot.framework.inbox.service;

import com.auraboot.framework.inbox.mapper.InboxItemMapper;
import com.auraboot.framework.inbox.model.InboxItem;
import com.baomidou.mybatisplus.core.conditions.query.LambdaQueryWrapper;
import com.baomidou.mybatisplus.core.conditions.update.LambdaUpdateWrapper;
import com.baomidou.mybatisplus.core.metadata.IPage;
import com.baomidou.mybatisplus.extension.plugins.pagination.Page;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import com.auraboot.framework.common.constant.StatusConstants;

/**
 * @since 6.3.0
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class InboxServiceImpl implements InboxService {

    private final InboxItemMapper inboxItemMapper;

    /**
     * Optional real-time push adapter — provided by enterprise-comm when present.
     * Injected as optional to avoid hard dependency on IM/WebSocket module.
     */
    @Autowired(required = false)
    private InboxRealtimePushPort realtimePushPort;

    private static final List<String> ITEM_TYPES = List.of(
            "approval", "task", "mention", "ai_suggestion", "alert", "assignment", "system", "announcement_ack"
    );

    @Override
    @Transactional
    public InboxItem createItem(InboxItem item) {
        // Dedup by clientItemId
        if (item.getClientItemId() != null) {
            Long existingId = inboxItemMapper.findByClientItemId(item.getTenantId(), item.getClientItemId());
            if (existingId != null) {
                log.debug("Inbox item already exists: clientItemId={}, id={}", item.getClientItemId(), existingId);
                return inboxItemMapper.selectById(existingId);
            }
        }

        if (item.getStatus() == null) item.setStatus(StatusConstants.PENDING);
        if (item.getPriority() == null) item.setPriority("normal");
        if (item.getIsRead() == null) item.setIsRead(false);
        if (item.getCreatedAt() == null) item.setCreatedAt(Instant.now());

        inboxItemMapper.insert(item);
        log.debug("Inbox item created: id={}, type={}, user={}", item.getId(), item.getItemType(), item.getUserId());

        // Push real-time notification via WebSocket
        pushToUser(item);

        return item;
    }

    /**
     * Push a new inbox item notification to the user via WebSocket (IM channel).
     * Delegates to {@link InboxRealtimePushPort} when enterprise-comm is present.
     */
    private void pushToUser(InboxItem item) {
        // Protected announcement hints are resolved by the authenticated list/count polls.
        // Do not broadcast their titles through a pre-commit generic WebSocket payload.
        if ("announcement_ack".equals(item.getItemType())) return;
        if (realtimePushPort == null) {
            log.debug("No InboxRealtimePushPort available, skipping real-time push for userId={}", item.getUserId());
            return;
        }
        try {
            realtimePushPort.pushNewItem(item);
            log.debug("Pushed INBOX_NEW to userId={}", item.getUserId());
        } catch (Exception e) {
            // Non-critical — don't fail inbox creation if push fails
            log.debug("Failed to push inbox notification to userId={}: {}", item.getUserId(), e.getMessage());
        }
    }

    @Override
    public InboxItem getItem(Long id, Long userId, Long tenantId) {
        if(id==null || userId==null || tenantId==null) return null;
        return inboxItemMapper.selectOne(new LambdaQueryWrapper<InboxItem>()
            .eq(InboxItem::getId,id).eq(InboxItem::getTenantId,tenantId).eq(InboxItem::getUserId,userId)
            .apply(InboxItemMapper.VISIBLE_ACK));
    }

    @Override
    public IPage<InboxItem> listByUser(Long userId, Long tenantId, String itemType,
                                        String status, int pageNum, int pageSize) {
        LambdaQueryWrapper<InboxItem> wrapper = new LambdaQueryWrapper<>();
        wrapper.eq(InboxItem::getTenantId, tenantId)
               .eq(InboxItem::getUserId, userId);

        if (itemType != null && !itemType.isBlank()) {
            wrapper.eq(InboxItem::getItemType, itemType);
        }
        if (status != null && !status.isBlank()) {
            // Status is stored lowercase ("pending"/"acted"/"dismissed"); callers
            // historically passed the Javadoc's uppercase form and silently
            // matched 0 rows (see TestFixtureController inbox_empty incident).
            wrapper.eq(InboxItem::getStatus, status.trim().toLowerCase());
        }

        wrapper.apply("pending".equalsIgnoreCase(status==null ? "" : status.trim())
            ? InboxItemMapper.ACTIVE_ACK : InboxItemMapper.VISIBLE_ACK);
        wrapper.orderByDesc(InboxItem::getCreatedAt);

        return inboxItemMapper.selectPage(new Page<>(pageNum, pageSize), wrapper);
    }

    @Override
    public IPage<InboxItem> listByUser(Long userId, Long tenantId, List<String> itemTypes,
                                        String status, int pageNum, int pageSize) {
        return queryPage(userId, tenantId, itemTypes, status, new Page<>(pageNum, pageSize));
    }

    @Override
    public IPage<InboxItem> listWithoutTotal(Long userId, Long tenantId, List<String> itemTypes,
                                            String status, int pageNum, int pageSize) {
        Page<InboxItem> page = new Page<>(pageNum, Math.max(1, Math.min(pageSize, 100)), false);
        page.setTotal(-1);
        return queryPage(userId, tenantId, itemTypes, status, page);
    }

    private IPage<InboxItem> queryPage(Long userId, Long tenantId, List<String> itemTypes,
                                       String status, Page<InboxItem> page) {
        LambdaQueryWrapper<InboxItem> wrapper = new LambdaQueryWrapper<>();
        wrapper.eq(InboxItem::getTenantId, tenantId)
               .eq(InboxItem::getUserId, userId);

        if (itemTypes != null && !itemTypes.isEmpty()) {
            wrapper.in(InboxItem::getItemType, itemTypes);
        }
        if (status != null && !status.isBlank()) {
            // Status is stored lowercase ("pending"/"acted"/"dismissed"); callers
            // historically passed the Javadoc's uppercase form and silently
            // matched 0 rows (see TestFixtureController inbox_empty incident).
            wrapper.eq(InboxItem::getStatus, status.trim().toLowerCase());
        }

        wrapper.apply("pending".equalsIgnoreCase(status==null ? "" : status.trim())
            ? InboxItemMapper.ACTIVE_ACK : InboxItemMapper.VISIBLE_ACK);
        wrapper.orderByDesc(InboxItem::getCreatedAt);

        return inboxItemMapper.selectPage(page, wrapper);
    }

    @Override
    public Map<String, Integer> getUnreadSummary(Long userId, Long tenantId) {
        Map<String, Integer> summary = new LinkedHashMap<>();
        int total = 0;
        for (String type : ITEM_TYPES) {
            int count = inboxItemMapper.countUnreadByType(tenantId, userId, type);
            if (count > 0) {
                summary.put(type, count);
                total += count;
            }
        }
        summary.put("total", total);
        return summary;
    }

    @Override
    public int getUnreadCount(Long userId, Long tenantId) {
        return inboxItemMapper.countUnread(tenantId, userId);
    }

    @Override
    @Transactional
    public void markRead(Long id, Long userId, Long tenantId) {
        LambdaUpdateWrapper<InboxItem> wrapper = new LambdaUpdateWrapper<>();
        wrapper.eq(InboxItem::getId, id)
               .eq(InboxItem::getTenantId, tenantId)
               .eq(InboxItem::getUserId, userId)
               .apply(InboxItemMapper.VISIBLE_ACK)
               .eq(InboxItem::getIsRead, false)
               .set(InboxItem::getIsRead, true)
               .set(InboxItem::getReadAt, Instant.now());
        inboxItemMapper.update(null, wrapper);
    }

    @Override
    @Transactional
    public int markAllRead(Long userId, Long tenantId) {
        return inboxItemMapper.markAllRead(tenantId, userId);
    }

    @Override
    public int getPendingCount(Long userId, Long tenantId) {return inboxItemMapper.countPending(tenantId,userId);}

    @Override
    @Transactional
    public void markActed(Long id, Long userId, Long tenantId, String action) {
        var item=getItem(id,userId,tenantId);
        if(item!=null && "announcement_ack".equals(item.getItemType()))
            throw com.auraboot.framework.exception.BusinessException.i18n("announcement.error.ack_business_action_required");
        int rows = inboxItemMapper.markActed(id, tenantId, userId, action);
        if (rows == 0) {
            log.warn("Failed to mark inbox item as acted: id={}, userId={} (not found or already acted)", id, userId);
        }
    }

    @Override
    @Transactional
    public void recordCompletedWorkflowAction(Long id, Long userId, Long tenantId, String taskId, String action) {
        if (inboxItemMapper.recordCompletedWorkflowAction(id, tenantId, userId, taskId, action) != 1) {
            throw new IllegalStateException("Completed workflow decision could not be recorded for its inbox item");
        }
    }

    @Override
    @Transactional
    public void dismiss(Long id, Long userId, Long tenantId) {
        var item=getItem(id,userId,tenantId);
        if(item!=null && "announcement_ack".equals(item.getItemType()))
            throw com.auraboot.framework.exception.BusinessException.i18n("announcement.error.ack_business_action_required");
        int rows = inboxItemMapper.dismiss(id, tenantId, userId);
        if (rows == 0) {
            log.warn("Failed to dismiss inbox item: id={}, userId={} (not found or already acted)", id, userId);
        }
    }

    @Override
    @Transactional
    public int batchMarkRead(List<Long> ids, Long userId, Long tenantId) {
        if (ids == null || ids.isEmpty()) return 0;
        return inboxItemMapper.batchMarkRead(tenantId, userId, ids);
    }

    @Override
    @Transactional
    public int batchMarkActed(List<Long> ids, Long userId, Long tenantId, String action) {
        if (ids == null || ids.isEmpty()) return 0;
        return inboxItemMapper.batchMarkActed(tenantId, userId, ids, action);
    }

    @Override
    @Transactional
    public int batchDismiss(List<Long> ids, Long userId, Long tenantId) {
        if (ids == null || ids.isEmpty()) return 0;
        return inboxItemMapper.batchDismiss(tenantId, userId, ids);
    }

    @Override
    @Transactional
    public void closeByClientItemIdPrefix(String prefix) {
        if (prefix == null || prefix.isBlank()) return;
        inboxItemMapper.closeByClientItemIdPrefix(prefix + "%");
    }

    @Override
    @Transactional
    public void closeByClientItemId(String clientItemId) {
        if (clientItemId == null || clientItemId.isBlank()) return;
        inboxItemMapper.closeByClientItemId(clientItemId);
    }

    @Override
    @Transactional
    public void closeByClientItemIdPrefixExcluding(String prefix, String excludeClientItemId, String reason) {
        if (prefix == null || prefix.isBlank() || excludeClientItemId == null) return;
        inboxItemMapper.closeByClientItemIdPrefixExcluding(prefix + "%", excludeClientItemId, reason);
    }

    @Override
    @Transactional
    public void closeByClientItemIdWithReason(String clientItemId, String reason) {
        if (clientItemId == null || clientItemId.isBlank()) return;
        inboxItemMapper.closeByClientItemIdWithReason(clientItemId, reason);
    }
}
