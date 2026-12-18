package com.auraboot.framework.bi.controller;

import com.auraboot.framework.bi.report.runtime.RunProtocol.Problem;
import com.auraboot.framework.common.dto.ApiResponse;

import org.springframework.core.annotation.Order;
import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;

@Order(0)
@RestControllerAdvice(
        assignableTypes = {
            ReportDatasetController.class,
            ReportPaperController.class,
            ReportPortalController.class,
            ReportEntryController.class
        })
public class ReportDatasetErrors {
    @ExceptionHandler(Problem.class)
    ResponseEntity<ApiResponse<Void>> rejected(Problem problem) {
        return ResponseEntity.status(problem.status)
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.error(problem.status, problem.getMessage()));
    }
}
