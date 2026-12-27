package com.auraboot.framework.meta.dto;

import lombok.Data;
import io.swagger.v3.oas.annotations.media.Schema;

import java.util.List;

@Data
public class PaginationResult<T> {

    private List<T> records;
    @Schema(nullable = true)
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.ALWAYS)
    private Long total;
    private boolean hasNext;
    private boolean hasPrevious;
    private Integer page;
    private Integer pageSize;
    @Schema(nullable = true)
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.ALWAYS)
    private Integer totalPages;

    /**
     * Cursor for keyset pagination.
     * Contains the last record's public pid from this page.
     * Pass this value as the "cursor" parameter to fetch the next page.
     * Null when using traditional offset pagination or when there are no more results.
     */
    @Schema(nullable = true)
    private String nextCursor;

    public PaginationResult() {}

    public PaginationResult(List<T> records, Long total, Integer page, Integer pageSize) {
        this.records = records;
        this.total = total;
        this.page = page;
        this.pageSize = pageSize;
        this.totalPages = calculateTotalPages(total, pageSize);
        this.hasPrevious = page != null && page > 1;
        this.hasNext = page != null && totalPages != null && page < totalPages;
    }

    public static <T> PaginationResult<T> of(List<T> records, Long total, Integer page, Integer pageSize) {
        return new PaginationResult<>(records, total, page, pageSize);
    }

    /**
     * Create a PaginationResult with keyset cursor.
     */
    public static <T> PaginationResult<T> ofCursor(List<T> records, Long total, Integer pageSize, String nextCursor) {
        PaginationResult<T> result = new PaginationResult<>(records, total, 0, pageSize);
        result.setNextCursor(nextCursor);
        result.setHasNext(nextCursor != null);
        return result;
    }

    /** Rows have already passed visibility checks. Never expose the probe row. */
    public static <T> PaginationResult<T> slice(List<T> rows, int page, int size) {
        boolean more = rows.size() > size;
        Long known = !more && (page == 1 || !rows.isEmpty()) ? (page - 1L) * size + rows.size() : null;
        var result = of(more ? new java.util.ArrayList<>(rows.subList(0, size)) : rows, known, page, size);
        result.setHasNext(more);
        return result;
    }

    public static <T> PaginationResult<T> empty(Integer page, Integer pageSize) {
        return new PaginationResult<>(List.of(), 0L, page, pageSize);
    }

    private Integer calculateTotalPages(Long total, Integer pageSize) {
        if (total == null) return null;
        if (total == 0 || pageSize == null || pageSize <= 0) {
            return 0;
        }
        return (int) Math.ceil((double) total / pageSize);
    }
}
