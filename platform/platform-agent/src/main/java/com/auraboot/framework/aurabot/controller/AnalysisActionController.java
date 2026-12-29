package com.auraboot.framework.aurabot.controller;

import com.auraboot.framework.agent.provider.AnalysisActions;
import com.auraboot.framework.agent.provider.ObservationRetry;
import com.auraboot.framework.agent.provider.ObservationService;
import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.meta.exception.NamedQueryRateLimitException;
import com.auraboot.framework.permission.annotation.AuthenticatedAccess;

import lombok.RequiredArgsConstructor;

import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.web.bind.annotation.*;
import org.springframework.web.server.ResponseStatusException;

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
        // Retry only a confirmed serialization abort, outside the transactional proxy.
        // The command endpoint below never enters this loop.
        for (int attempt = 1; ; attempt++) {
            try {
                return ApiResponse.success(observations.apply(change));
            } catch (IllegalArgumentException invalid) {
                throw new AccessDeniedException("请核对委托范围、状态和当前权限。");
            } catch (RuntimeException failure) {
                if (!ObservationRetry.aborted(failure)) throw failure;
                if (!ObservationRetry.backoff(attempt)) {
                    throw new ResponseStatusException(HttpStatus.CONFLICT, "委托同时更新，请刷新后重试。");
                }
            }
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
