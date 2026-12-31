package com.auraboot.framework.rag.controller;

import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.permission.annotation.RequirePermission;
import com.auraboot.framework.permission.constants.MetaPermission;
import com.auraboot.framework.rag.service.TenantVocabulary;
import lombok.RequiredArgsConstructor;
import org.springframework.web.bind.annotation.*;

import java.util.List;

/** AdminRoleInterceptor restricts this namespace to tenant administrators. */
@RestController
@RequestMapping("/api/admin/knowledge-terms")
@RequiredArgsConstructor
public class TenantVocabularyController {
    private final TenantVocabulary vocabulary;

    @GetMapping
    @RequirePermission(MetaPermission.AI_KNOWLEDGE_MANAGE)
    public ApiResponse<List<TenantVocabulary.VocabularyVersion>> vocabularyHistory() {
        return ApiResponse.success(vocabulary.history(MetaContext.getCurrentTenantId(), 20));
    }

    @PostMapping
    @RequirePermission(MetaPermission.AI_KNOWLEDGE_MANAGE)
    public ApiResponse<TenantVocabulary.VocabularyVersion> publishVocabulary(@RequestBody TenantVocabulary.VocabularyPublication request) {
        return ApiResponse.success(vocabulary.publish(MetaContext.getCurrentTenantId(), MetaContext.getCurrentUserId(), request));
    }
}
