package com.auraboot.framework.aurabot.controller;

import com.auraboot.framework.agent.provider.AnalysisActions;
import com.auraboot.framework.agent.provider.ObservationService;
import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.permission.annotation.AuthenticatedAccess;

import com.auraboot.framework.meta.exception.NamedQueryRateLimitException;
import lombok.RequiredArgsConstructor;
import org.springframework.http.ResponseEntity;

import org.springframework.security.access.AccessDeniedException;
import org.springframework.web.bind.annotation.*;

@RestController
@RequiredArgsConstructor
@AuthenticatedAccess(
        "Owner-scoped analysis. Published action permissions and source rows are checked on every"
                + " step.")
public class AnalysisActionController {
    private final AnalysisActions actions;
    private final ObservationService observations;

    @ExceptionHandler(NamedQueryRateLimitException.class)
    public ResponseEntity<Void> queryBudgetExceeded() {
        return ResponseEntity.status(429).header("Retry-After", "60").build();
    }

    @PostMapping("/api/ai/aurabot/observations")
    public ApiResponse<ObservationService.ObservationFeed> analysisObservations(
            @RequestBody ObservationService.ObservationChange change) {
        try {
            return ApiResponse.success(observations.apply(change));
        } catch (IllegalArgumentException invalid) {
            throw new AccessDeniedException("请核对委托范围、状态和当前权限。");
        }
    }

    @PostMapping("/api/ai/aurabot/analysis/{id}/actions")
    public ApiResponse<AnalysisActions.AnalysisActionReceipt> applyAnalysisAction(
            @PathVariable String id, @RequestBody AnalysisActions.AnalysisActionRequest request) {
        try {
            return ApiResponse.success(actions.apply(id, request));
        } catch (IllegalArgumentException invalid) {
            throw new AccessDeniedException("分析结果已过期、已变更或不可用，请重新分析。");
        }
    }
}
