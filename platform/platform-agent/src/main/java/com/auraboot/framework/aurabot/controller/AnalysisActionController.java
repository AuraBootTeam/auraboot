package com.auraboot.framework.aurabot.controller;

import com.auraboot.framework.agent.provider.AnalysisActions;
import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.permission.annotation.AuthenticatedAccess;

import lombok.RequiredArgsConstructor;

import org.springframework.security.access.AccessDeniedException;
import org.springframework.web.bind.annotation.*;

@RestController
@RequiredArgsConstructor
@AuthenticatedAccess(
        "Owner-scoped analysis. Published action permissions and source rows are checked on every"
                + " step.")
public class AnalysisActionController {
    private final AnalysisActions actions;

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
