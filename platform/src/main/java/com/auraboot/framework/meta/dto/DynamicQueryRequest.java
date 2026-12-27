package com.auraboot.framework.meta.dto;

import lombok.Builder;
import lombok.Data;
import java.util.List;

/**
 * 动态查询请求
 * 
 * @author AuraBoot Team
 * @since 2.0.0
 */
@Data
@Builder
public class DynamicQueryRequest {
    
    /**
     * 页码
     */
    private Integer pageNum;

    public enum CountMode { onDemand, exact, none }

    @Builder.Default
    private CountMode countMode = CountMode.onDemand;

    public boolean requiresTotal() {
        return countMode == CountMode.exact;
    }
    
    /**
     * 页面大小
     */
    private Integer pageSize;
    
    /**
     * 查询条件
     */
    private List<QueryCondition> conditions;
    
    /**
     * 排序字段
     */
    private List<SortField> sortFields;
    
    /**
     * 搜索关键词
     */
    private String keyword;
    
    /**
     * 额外参数
     */
    private java.util.Map<String, Object> extraParams;

    /**
     * Audit user fields whose display names are required by the current list view.
     * Only the fixed system fields created_by / updated_by are accepted by the
     * controller and service. The raw numeric IDs remain internal-only.
     */
    private List<String> auditUserDisplayFields;

    @com.fasterxml.jackson.annotation.JsonIgnore
    private String listFields;

    /**
     * SavedView PID (optional)
     * When provided, applies the saved view's filter, sort, and column configurations
     */
    private String viewId;

    /**
     * Cursor for keyset pagination (optional).
     * When provided, uses WHERE pid > cursor instead of OFFSET for efficient deep pagination.
     * The value is the last record's public pid from the previous page.
     */
    private String cursor;

    /** Server-validated composite continuation; never bound from an internal HTTP payload. */
    @com.fasterxml.jackson.annotation.JsonIgnore
    private KeysetContinuation keysetContinuation;

    /** Internal read plan. Never supplied by an HTTP client. */
    @com.fasterxml.jackson.annotation.JsonIgnore
    private PhysicalWindow physicalWindow;

    /** Internal list-only readers consume rows, never pagination totals. */
    @com.fasterxml.jackson.annotation.JsonIgnore
    private boolean recordsOnly;

    @com.fasterxml.jackson.annotation.JsonIgnore
    private boolean updatedWindow;

    public record KeysetContinuation(String field, String direction, Object value, String pid) { }
}
