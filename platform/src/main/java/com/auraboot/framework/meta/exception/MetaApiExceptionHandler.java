package com.auraboot.framework.meta.exception;

import com.auraboot.framework.common.constant.ResponseCode;
import com.auraboot.framework.application.web.handler.GlobalExceptionHandler;
import com.auraboot.framework.exception.BusinessException;
import com.auraboot.framework.i18n.service.I18nService;
import com.auraboot.framework.i18n.util.I18nLocaleResolver;
import jakarta.servlet.http.HttpServletRequest;
import org.springframework.beans.factory.annotation.Autowired;
import com.auraboot.framework.common.dto.ApiResponse;
import lombok.extern.slf4j.Slf4j;
import org.springframework.core.annotation.Order;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.RestControllerAdvice;

/**
 * Meta API exception handler for meta-controller-specific exceptions.
 *
 * Handles only exceptions that are unique to the Meta module.
 * Common exceptions (validation, binding, access denied, generic) are
 * handled by GlobalExceptionHandler; explicit forwarding preserves root exception
 * classifications ahead of nested Meta causes.
 *
 * @author AuraBoot Framework
 * @since 2.1.0
 */
@Slf4j
@Order(1)
@RestControllerAdvice(basePackages = "com.auraboot.framework.meta.controller")
public class MetaApiExceptionHandler {

    @Autowired
    private GlobalExceptionHandler globalExceptionHandler;

    @Autowired
    private I18nService i18nService;
    @Autowired
    private I18nLocaleResolver localeResolver;

    @ExceptionHandler(NamedQueryRateLimitException.class)
    public ResponseEntity<ApiResponse<Void>> handleQueryRateLimit(
            NamedQueryRateLimitException exception, HttpServletRequest request) {
        log.warn("{}", exception.getMessage());
        String locale = localeResolver.resolveLocale(request);
        String fallback = locale.startsWith("zh")
                ? "查询请求过于频繁，请等一分钟再刷新。"
                : "Too many requests. Refresh in one minute.";
        String message = i18nService.getValue(locale, "common.error.queryRateLimit", fallback);
        // The limiter uses a rolling one-minute window shared by the tenant and query.
        return ResponseEntity.status(HttpStatus.TOO_MANY_REQUESTS)
                .header("Retry-After", "60")
                .body(ApiResponse.error(429, message));
    }

    /** Preserve the host's business classification before matching lower-level causes. */
    @ExceptionHandler(BusinessException.class)
    public ResponseEntity<ApiResponse<Object>> handleBusinessException(
            BusinessException exception, HttpServletRequest request) {
        return globalExceptionHandler.handleBusinessException(exception, request);
    }

    /** Preserve the authorization decision before matching nested lookup causes. */
    @ExceptionHandler(org.springframework.security.access.AccessDeniedException.class)
    public ResponseEntity<ApiResponse<Object>> handleAccessDeniedException(
            org.springframework.security.access.AccessDeniedException exception) {
        return globalExceptionHandler.handleAccessDeniedException(exception);
    }

    /** Keep absent records distinct from invalid business operations. */
    @ExceptionHandler(MetaRecordNotFoundException.class)
    public ResponseEntity<ApiResponse<Void>> handleMetaRecordNotFoundException(
            MetaRecordNotFoundException e) {
        log.debug("Meta record lookup found no accessible record");
        return ResponseEntity.status(HttpStatus.NOT_FOUND)
                .body(ApiResponse.error(ResponseCode.NOT_FOUND, "Record not found", null));
    }

    /**
     * Handle Meta service exceptions (business logic errors).
     */
    @ExceptionHandler(MetaServiceException.class)
    public ResponseEntity<ApiResponse<Void>> handleMetaServiceException(MetaServiceException e) {
        log.warn("Meta service exception: {}", e.getMessage());

        ApiResponse<Void> response = ApiResponse.error(ResponseCode.BUSINESS_ERROR, e.getMessage());

        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(response);
    }

    /**
     * Handle stale optimistic-version mutations — HTTP 409 with the wire-stable
     * {@code 40900} code so mobile offline replay branches into conflict
     * resolution instead of treating the failure as a generic business error.
     */
    @ExceptionHandler(RecordVersionConflictException.class)
    public ResponseEntity<ApiResponse<Void>> handleRecordVersionConflictException(
            RecordVersionConflictException e) {
        log.warn("Record version conflict: {}", e.getMessage());

        ApiResponse<Void> response = ApiResponse.error(
                HttpStatus.CONFLICT.value(), e.getMessage());
        // Override the numeric default with the wire-stable mobile contract code.
        response.setCode(RecordVersionConflictException.CODE);

        return ResponseEntity.status(RecordVersionConflictException.status()).body(response);
    }

    /** Map a rolled-back serializable command to the existing reread/conflict contract. */
    @ExceptionHandler(org.springframework.dao.CannotSerializeTransactionException.class)
    public ResponseEntity<ApiResponse<Void>> handleSerializationConflict(
            org.springframework.dao.CannotSerializeTransactionException failure) {
        log.warn("Serializable meta operation conflicted; current state must be reread");
        var response = ApiResponse.<Void>error(HttpStatus.CONFLICT.value(),
                "Record changed concurrently. Reload the current record before retrying.", null);
        response.setCode(RecordVersionConflictException.CODE);
        response.setContext(java.util.Map.of("errorCode", "SERIALIZATION_ROLLBACK"));
        return ResponseEntity.status(HttpStatus.CONFLICT).body(response);
    }

    /**
     * Handle security exceptions — do not expose internal details.
     */
    @ExceptionHandler(SecurityException.class)
    public ResponseEntity<ApiResponse<Void>> handleSecurityException(SecurityException e) {
        log.error("Security exception: {}", e.getMessage(), e);

        ApiResponse<Void> response = ApiResponse.error(ResponseCode.FORBIDDEN, "Access denied");

        return ResponseEntity.status(HttpStatus.FORBIDDEN).body(response);
    }

    /**
     * Handle duplicate idempotent request (HTTP 409 Conflict).
     */
    @ExceptionHandler(IdempotentException.class)
    public ResponseEntity<ApiResponse<Void>> handleIdempotentException(IdempotentException e) {
        log.warn("Idempotent request rejected: {}", e.getMessage());

        ApiResponse<Void> response = ApiResponse.error(HttpStatus.CONFLICT.value(), e.getMessage());

        return ResponseEntity.status(HttpStatus.CONFLICT).body(response);
    }

    /**
     * Handle SQL injection detection — log for security audit.
     */
    @ExceptionHandler(SqlInjectionException.class)
    public ResponseEntity<ApiResponse<Void>> handleSqlInjectionException(SqlInjectionException e) {
        log.error("SQL injection detected: {}", e.getMessage(), e);

        ApiResponse<Void> response = ApiResponse.error(HttpStatus.BAD_REQUEST.value(), "Invalid query parameters");

        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(response);
    }

    /**
     * Handle column-has-data refusal (Spec §3.7 #6 / §4) — HTTP 422.
     *
     * <p>Surfaced when {@code MetaFieldService.removeFromModel} is invoked with
     * {@code refuseIfDataExists=true} and the target column still carries
     * non-null rows. Wire code is the literal string {@code COLUMN_HAS_DATA}
     * so the FE / CLI can switch on it without depending on numeric codes.
     */
    @ExceptionHandler(ColumnHasDataException.class)
    public ResponseEntity<ApiResponse<Void>> handleColumnHasDataException(ColumnHasDataException e) {
        log.warn("Column has data — remove refused: {}", e.getMessage());

        ApiResponse<Void> response = ApiResponse.error(
                HttpStatus.UNPROCESSABLE_ENTITY.value(), e.getMessage());
        // Override the numeric default (422) with the wire-stable string code.
        response.setCode("COLUMN_HAS_DATA");

        return ResponseEntity.status(HttpStatus.UNPROCESSABLE_ENTITY).body(response);
    }

    /**
     * Handle query timeout.
     */
    @ExceptionHandler(QueryTimeoutException.class)
    public ResponseEntity<ApiResponse<Void>> handleQueryTimeoutException(QueryTimeoutException e) {
        log.warn("Query timeout: {}", e.getMessage());

        ApiResponse<Void> response = ApiResponse.error(
            HttpStatus.REQUEST_TIMEOUT.value(), "Query timeout. Please refine your query and try again.");

        return ResponseEntity.status(HttpStatus.REQUEST_TIMEOUT).body(response);
    }
}
