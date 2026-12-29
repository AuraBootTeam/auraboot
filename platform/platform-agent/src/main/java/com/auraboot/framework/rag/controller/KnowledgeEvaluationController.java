package com.auraboot.framework.rag.controller;

import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.permission.annotation.RequirePermission;
import com.auraboot.framework.permission.constants.MetaPermission;
import com.auraboot.framework.rag.service.KnowledgeEvaluationService;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.*;

import java.util.List;

@RestController
@RequestMapping("/api/ai/knowledge/{kbPid}/evaluations")
@RequiredArgsConstructor
public class KnowledgeEvaluationController {
    private final KnowledgeEvaluationService service;

    @GetMapping
    @RequirePermission(MetaPermission.AI_KNOWLEDGE_MANAGE)
    public ApiResponse<List<KnowledgeEvaluationService.EvaluationRun>> evaluationHistory(@PathVariable String kbPid) {
        return ApiResponse.success(service.history(MetaContext.getCurrentTenantId(),kbPid));
    }

    @PostMapping
    @RequirePermission(MetaPermission.AI_KNOWLEDGE_MANAGE)
    public ApiResponse<KnowledgeEvaluationService.EvaluationRun> evaluateKnowledge(
            @PathVariable String kbPid, @RequestBody KnowledgeEvaluationService.EvaluationSuite suite) {
        return ApiResponse.success(service.evaluate(MetaContext.getCurrentTenantId(),MetaContext.getCurrentUserId(),kbPid,suite));
    }

    @PostMapping("/{runId}/reviews")
    @RequirePermission(MetaPermission.AI_KNOWLEDGE_MANAGE)
    public ApiResponse<KnowledgeEvaluationService.EvaluationRun> reviewKnowledgeEvaluation(
            @PathVariable String kbPid, @PathVariable java.util.UUID runId,
            @RequestBody KnowledgeEvaluationService.EvaluationReviewRequest review) {
        return ApiResponse.success(service.review(MetaContext.getCurrentTenantId(),MetaContext.getCurrentUserId(),
                kbPid,runId,review));
    }
}
