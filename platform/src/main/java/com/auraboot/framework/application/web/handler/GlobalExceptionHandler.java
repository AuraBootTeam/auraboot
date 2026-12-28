package com.auraboot.framework.application.web.handler;

import com.auraboot.framework.common.constant.ResponseCode;
import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.exception.BusinessException;
import com.auraboot.framework.exception.ConflictException;
import com.auraboot.framework.exception.PermissionDeniedException;
import com.auraboot.framework.exception.RootUnCheckedException;
import com.auraboot.framework.exception.ValidationException;
import com.auraboot.framework.i18n.service.I18nService;
import com.auraboot.framework.i18n.util.I18nLocaleResolver;
import com.auraboot.framework.meta.exception.TemporalParseException;
import com.auraboot.framework.plugin.extension.PluginCommandRejectionException;
import com.auraboot.framework.semantic.compiler.AccessException;
import com.auraboot.framework.semantic.compiler.MetricCompileException;
import com.auraboot.framework.semantic.exception.SemanticValidationException;
import com.auraboot.framework.semantic.exception.SemanticYamlInvalidException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.ConstraintViolation;
import jakarta.validation.ConstraintViolationException;
import org.springframework.beans.factory.annotation.Autowired;
import lombok.extern.slf4j.Slf4j;
import org.springframework.http.HttpStatus;
import org.springframework.http.HttpStatusCode;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.AccessDeniedException;
import org.springframework.security.core.userdetails.UsernameNotFoundException;
import org.springframework.validation.BindException;
import org.springframework.validation.FieldError;
import org.springframework.web.HttpRequestMethodNotSupportedException;
import org.springframework.web.HttpMediaTypeNotAcceptableException;
import org.springframework.web.bind.MethodArgumentNotValidException;
import org.springframework.security.authentication.BadCredentialsException;
import org.springframework.core.annotation.Order;
import org.springframework.dao.DataAccessException;
import org.springframework.http.converter.HttpMessageNotReadableException;
import org.springframework.web.bind.annotation.ControllerAdvice;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.ResponseBody;
import org.springframework.web.context.request.async.AsyncRequestNotUsableException;
import org.springframework.web.context.request.async.AsyncRequestTimeoutException;
import org.springframework.web.multipart.MultipartException;
import org.springframework.web.servlet.resource.NoResourceFoundException;

import org.springframework.beans.factory.annotation.Value;

import java.util.HashMap;
import java.util.Map;
import java.util.stream.Collectors;

/**
 * Global exception handler for REST API endpoints.
 *
 * Returns proper HTTP status codes:
 * - 400 Bad Request: Validation errors, bad parameters
 * - 403 Forbidden: Permission denied
 * - 422 Unprocessable Entity: Business validation failures
 * - 500 Internal Server Error: Unexpected errors
 *
 * Order(100) ensures module-specific handlers (e.g. MetaApiExceptionHandler)
 * take priority for their scoped packages.
 */
@Slf4j
@Order(100)
@ControllerAdvice
public class GlobalExceptionHandler {

    /**
     * Catalog key for the generic 35000 envelope message. {@link ResponseCode.BadParam}'s desc
     * ("Bad parameter") used to flow into every validation-failure envelope untranslated; the
     * message is now resolved per request locale at this boundary (zh-CN "参数错误", en-US
     * "Bad parameter"). See {@code seed/i18n-base.json} for the catalog entry.
     */
    private static final String BAD_PARAM_MESSAGE_KEY = "common.error.badParam";

    @Value("${spring.profiles.active:prod}")
    private String activeProfile;

    @Autowired
    private I18nService i18nService;
    @Autowired
    private I18nLocaleResolver i18nLocaleResolver;

    private boolean isDevEnvironment() {
        return activeProfile.contains("dev") || activeProfile.contains("local");
    }

    /**
     * Build error detail map for dev environments.
     * Returns exception class + message so developers can diagnose faster.
     * In production, returns null (no detail exposed).
     */
    private Map<String, String> buildDevDetail(Exception ex) {
        if (!isDevEnvironment()) {
            return null;
        }
        Map<String, String> detail = new HashMap<>();
        detail.put("exception", ex.getClass().getSimpleName());
        detail.put("detail", ex.getMessage());
        if (ex.getCause() != null) {
            detail.put("cause", ex.getCause().getClass().getSimpleName() + ": " + ex.getCause().getMessage());
        }
        return detail;
    }

    /**
     * Handle permission access denied exceptions.
     * Returns HTTP 403 Forbidden.
     */
    @ExceptionHandler(PermissionDeniedException.class)
    @ResponseBody
    public ResponseEntity<ApiResponse<Object>> handlePermissionDeniedException(PermissionDeniedException ex) {
        log.warn("Permission check failed: {} {}", ex.getPermissionCode(), ex.getMessage());

        ApiResponse<Object> response = ApiResponse.errorWithContext(ex.getResponseCode(), ex.getMessage());
        return ResponseEntity.status(HttpStatus.FORBIDDEN).body(response);
    }

    /**
     * Handle authentication failures (invalid username or password).
     * Returns HTTP 401 Unauthorized.
     *
     * This is an expected business scenario, not a system error,
     * so we log at WARN level without stack trace.
     */
    @ExceptionHandler({BadCredentialsException.class, UsernameNotFoundException.class})
    @ResponseBody
    public ResponseEntity<ApiResponse<Object>> handleBadCredentialsException(BadCredentialsException ex) {
        log.warn("Authentication failed: {}", ex.getMessage());

        ApiResponse<Object> response = ApiResponse.errorWithContext(
            ResponseCode.InvalidUserNameOrPassword,
            ResponseCode.InvalidUserNameOrPassword.getDesc()
        );
        return ResponseEntity.status(HttpStatus.UNAUTHORIZED).body(response);
    }

    @ExceptionHandler(AsyncRequestNotUsableException.class)
    public void handleAsyncRequestNotUsable(AsyncRequestNotUsableException ex) {
        // 客户端断开连接是正常行为，不需要记录为 ERROR
        log.debug("Client disconnected from async request: {}", ex.getMessage());
    }

    @ExceptionHandler(AsyncRequestTimeoutException.class)
    public void handleAsyncRequestTimeout(AsyncRequestTimeoutException ex) {
        // SSE/long-polling timeouts are expected idle-connection lifecycle events.
        // Do not write an ApiResponse because the response may already be text/event-stream.
        log.debug("Async request timed out: {}", ex.getMessage());
    }

    /**
     * Build a 35000 (BadParam) envelope whose user-facing message is resolved to the request
     * locale via the i18n catalog, keeping the response contract unchanged (same code, same
     * fields, same status). Falls back to zh-CN, then to the legacy enum desc.
     */
    private <T> ResponseEntity<ApiResponse<T>> badParamResponse(
            HttpStatus status, T context, HttpServletRequest request) {
        ApiResponse<T> response = ApiResponse.error(
                ResponseCode.BadParam, localizedBadParamMessage(request), context);
        return ResponseEntity.status(status).body(response);
    }

    private String localizedBadParamMessage(HttpServletRequest request) {
        String locale = i18nLocaleResolver.resolveLocale(request);
        String value = i18nService.getValue(locale, BAD_PARAM_MESSAGE_KEY);
        if (value == null) {
            value = i18nService.getValue("zh-CN", BAD_PARAM_MESSAGE_KEY); // base-locale fallback
        }
        return value != null ? value : ResponseCode.BadParam.getDesc();
    }

    /**
     * Handle @Valid annotation validation failures.
     * Returns HTTP 400 Bad Request.
     */
    @ExceptionHandler(MethodArgumentNotValidException.class)
    @ResponseBody
    public ResponseEntity<ApiResponse<Map<String, String>>> handleValidationExceptions(
            MethodArgumentNotValidException ex,
            HttpServletRequest request) {

        Map<String, String> errors = new HashMap<>();
        ex.getBindingResult().getAllErrors().forEach((error) -> {
            String fieldName = ((FieldError) error).getField();
            String errorMessage = error.getDefaultMessage();
            errors.put(fieldName, errorMessage);
        });

        log.warn("Parameter validation failed: {}", errors);
        return badParamResponse(HttpStatus.BAD_REQUEST, errors, request);
    }

    /**
     * Handle @Validated annotation constraint violations.
     * Returns HTTP 400 Bad Request.
     */
    @ExceptionHandler(ConstraintViolationException.class)
    @ResponseBody
    public ResponseEntity<ApiResponse<Map<String, String>>> handleConstraintViolationException(
            ConstraintViolationException ex,
            HttpServletRequest request) {
        Map<String, String> errors = ex.getConstraintViolations()
                .stream()
                .collect(Collectors.toMap(
                        violation -> violation.getPropertyPath().toString(),
                        ConstraintViolation::getMessage,
                        (existing, replacement) -> existing
                ));

        log.error("Constraint violation: {}", errors);
        return badParamResponse(HttpStatus.BAD_REQUEST, errors, request);
    }

    /**
     * Handle form binding exceptions.
     * Returns HTTP 400 Bad Request.
     */
    @ExceptionHandler(BindException.class)
    @ResponseBody
    public ResponseEntity<ApiResponse<Map<String, String>>> handleBindException(
            BindException ex,
            HttpServletRequest request) {
        Map<String, String> errors = new HashMap<>();
        ex.getBindingResult().getAllErrors().forEach((error) -> {
            String fieldName = ((FieldError) error).getField();
            String errorMessage = error.getDefaultMessage();
            errors.put(fieldName, errorMessage);
        });

        log.error("Form binding failed: {}", errors);
        return badParamResponse(HttpStatus.BAD_REQUEST, errors, request);
    }

    /**
     * Handle temporal field parse errors.
     * Returns HTTP 400 Bad Request with field/value/expected context.
     */
    @ExceptionHandler(TemporalParseException.class)
    @ResponseBody
    public ResponseEntity<ApiResponse<Object>> handleTemporalParseException(
            TemporalParseException ex,
            HttpServletRequest request) {
        log.warn("Temporal parse error: field={}, value={}, expected={}",
            ex.getField(), ex.getRawValue(), ex.getExpected());
        String message = String.format("Field '%s': invalid temporal value '%s'. Expected: %s",
            ex.getField(), ex.getRawValue(), ex.getExpected());
        return badParamResponse(HttpStatus.BAD_REQUEST, message, request);
    }

    /**
     * Handle custom validation exceptions.
     * Returns HTTP 422 Unprocessable Entity.
     */
    @ExceptionHandler(ValidationException.class)
    @ResponseBody
    public ResponseEntity<ApiResponse<Map<String, Object>>> handleValidationException(
            ValidationException ex,
            HttpServletRequest request) {
        Map<String, Object> errors = new HashMap<>();
        errors.put("error", ex.getMessage());

        if (!ex.getFieldErrors().isEmpty()) errors.put("fieldErrors", ex.getFieldErrors());
        log.warn("Business validation failed: {}", ex.getMessage());
        return badParamResponse(HttpStatus.UNPROCESSABLE_ENTITY, errors, request);
    }

    /**
     * Handle optimistic lock conflicts.
     * Returns HTTP 409 Conflict.
     */
    @ExceptionHandler(ConflictException.class)
    @ResponseBody
    public ResponseEntity<ApiResponse<Object>> handleConflictException(ConflictException ex) {
        log.warn("Optimistic lock conflict: {}", ex.getMessage());

        Map<String, Object> context = new java.util.HashMap<>(ex.getDetails());
        context.put("errorCode", ex.getConflictCode());
        ApiResponse<Object> response = ex.getConflictCode()
                .equals(ConflictException.ConflictCodes.CAS_VERSION_REQUIRED)
                ? ApiResponse.error(ResponseCode.CasVersionRequired, ex.getMessage(), context)
                : ex.getConflictCode()
                .equals(ConflictException.ConflictCodes.CAS_VERSION_CONFLICT)
                ? ApiResponse.error(ResponseCode.CasVersionConflict, ex.getMessage(), context)
                : ex.getConflictCode()
                .equals(ConflictException.ConflictCodes.REQUEST_INTENT_CONFLICT)
                ? ApiResponse.error(ResponseCode.RequestIntentConflict, ex.getMessage(), context)
                : ApiResponse.errorWithContext(ResponseCode.BUSINESS_ERROR, context);
        return ResponseEntity.status(HttpStatus.CONFLICT).body(response);
    }

    /**
     * Honor a Spring {@link ResponseStatusException}'s own status instead of letting it fall through
     * to the catch-all 500. Without this, any code raising {@code ResponseStatusException} (the
     * public keyed-collect guard's 403/429/400, the authenticated collect's 401) was silently
     * mapped to 500 because the {@code @ExceptionHandler(Exception.class)} catch-all matched first.
     * The reason phrase is a stable token (e.g. {@code site_key_invalid}) returned as the message.
     */
    @ExceptionHandler(ResponseStatusException.class)
    @ResponseBody
    public ResponseEntity<ApiResponse<Object>> handleResponseStatusException(ResponseStatusException ex) {
        HttpStatusCode status = ex.getStatusCode();
        String reason = ex.getReason() != null ? ex.getReason() : ex.getMessage();
        log.warn("ResponseStatusException {}: {}", status, reason);
        ApiResponse<Object> response = ApiResponse.errorWithContext(ResponseCode.BUSINESS_ERROR, reason);
        return ResponseEntity.status(status).body(response);
    }

    @ExceptionHandler(BusinessException.class)
    @ResponseBody
    public ResponseEntity<ApiResponse<Object>> handleBusinessException(BusinessException ex,
                                                                       HttpServletRequest request) {
        log.error("Business exception:", ex);

        ResponseCode responseCode = ex.getResponseCode() != null
                ? ex.getResponseCode()
                : ResponseCode.BUSINESS_ERROR;
        String userMessage = localizeBusinessMessage(ex, request);
        // Only promote a catalog translation from the typed plugin boundary, never an arbitrary exception.
        boolean pluginRejection = responseCode == ResponseCode.BadParam
                && ex.getCause() instanceof PluginCommandRejectionException rejection
                && rejection.getMessage().equals(ex.getMessage());
        if (pluginRejection && (userMessage == null || userMessage.isBlank()
                || userMessage.startsWith("$i18n:") || ex.getMessage().equals("$i18n:" + userMessage))) {
            userMessage = localizedBadParamMessage(request);
        }
        Object detail = isDevEnvironment() ? buildBusinessDevDetail(ex, userMessage) : userMessage;
        if (ex instanceof com.auraboot.framework.exception.FieldRuleException fieldError && userMessage != null) {
            Map<String, Object> reason = new HashMap<>();
            if (isDevEnvironment()) reason.putAll(buildBusinessDevDetail(ex, userMessage));
            reason.put("detail", userMessage);
            reason.put("fieldErrors", Map.of(fieldError.getField(), userMessage));
            detail = reason;
        }
        ApiResponse<Object> response = pluginRejection
                ? ApiResponse.error(responseCode, userMessage, detail)
                : ApiResponse.errorWithContext(responseCode, detail);
        return ResponseEntity.status(mapResponseCodeToStatus(responseCode)).body(response);
    }

    /**
     * Dev-environment detail for a BusinessException. {@code detail} carries the same localized
     * text the UI shows in production — the frontend toasts {@code context.detail}, so leaving the
     * raw {@code $i18n:} key there would leak message keys into the UI on every dev stack. The
     * untranslated key stays available to developers under {@code messageKey}.
     */
    private Map<String, String> buildBusinessDevDetail(BusinessException ex, String userMessage) {
        Map<String, String> detail = buildDevDetail(ex);
        if (detail == null) {
            return null;
        }
        detail.put("detail", userMessage);
        if (ex.getCause() instanceof DataAccessException) {
            detail.remove("cause");
        }
        if (ex.getMessage() != null) {
            detail.put("messageKey", ex.getMessage());
        }
        return detail;
    }

    /**
     * Localize a BusinessException's user-facing message. Static {@code $i18n:<key>} messages go
     * through {@link #localizeI18nMessage}; parameterized ones (constructed via
     * {@code BusinessException.i18n(key, args)}) substitute {@code {0}} via
     * {@link I18nService#getMessage}. Non-{@code $i18n:} messages pass through unchanged.
     */
    String localizeBusinessMessage(BusinessException ex, HttpServletRequest request) {
        Object[] args = ex.getI18nArgs();
        String text = ex.getMessage();
        if (args == null || args.length == 0) {
            return localizeI18nMessage(text, request);
        }
        if (text == null || !text.startsWith("$i18n:")) {
            return text;
        }
        String key = text.substring("$i18n:".length());
        String locale = i18nLocaleResolver.resolveLocale(request);
        String value = i18nService.getMessage(locale, key, args);
        if (value == null) {
            value = i18nService.getMessage("zh-CN", key, args); // base-locale fallback (ja/ko gaps)
        }
        return value != null ? value : key;
    }

    /**
     * Resolve a {@code $i18n:<key>} message to the request locale via the existing i18n catalog
     * (I18nLocaleResolver + I18nService), mirroring TenantSelectionController (#885). Messages
     * NOT prefixed with {@code $i18n:} pass through unchanged, so this is a no-op for every
     * BusinessException message not yet migrated to a key — zero behavior change for those.
     */
    String localizeI18nMessage(String text, HttpServletRequest request) {
        if (text == null || !text.startsWith("$i18n:")) {
            return text;
        }
        String key = text.substring("$i18n:".length());
        String locale = i18nLocaleResolver.resolveLocale(request);
        String value = i18nService.getValue(locale, key);
        if (value == null) {
            value = i18nService.getValue("zh-CN", key); // base-locale fallback (ja/ko gaps)
        }
        return value != null ? value : key;
    }

    /**
     * Handle Spring Security AccessDeniedException.
     * This is thrown by PermissionInterceptor when the user lacks a required permission.
     * Returns HTTP 403 Forbidden.
     */
    @ExceptionHandler(AccessDeniedException.class)
    @ResponseBody
    public ResponseEntity<ApiResponse<Object>> handleAccessDeniedException(AccessDeniedException ex) {
        log.warn("Access denied: {}", ex.getMessage());

        ApiResponse<Object> response = ApiResponse.errorWithContext(ResponseCode.FORBIDDEN, ex.getMessage());
        return ResponseEntity.status(HttpStatus.FORBIDDEN).body(response);
    }

    /**
     * Semantic-layer authoring / query errors. Author-input problems
     * (invalid YAML, denylisted SQL token, unknown metric/dimension) are the
     * caller's fault → {@code 400}; a semantic RLS/access failure → {@code 403}.
     * Previously these fell through to the {@code Exception} catch-all and
     * surfaced as {@code 500 Internal system error}, hiding the real cause from
     * the semantic-model author and the ChatBI caller.
     */
    @ExceptionHandler({SemanticValidationException.class, SemanticYamlInvalidException.class,
            MetricCompileException.class})
    @ResponseBody
    public ResponseEntity<ApiResponse<Object>> handleSemanticBadRequest(RuntimeException ex) {
        log.warn("Semantic bad request: {}: {}", ex.getClass().getSimpleName(), ex.getMessage());
        String code = ex instanceof SemanticValidationException sve ? sve.getErrorCode()
                : ex instanceof SemanticYamlInvalidException sie ? sie.getErrorCode()
                : ex instanceof MetricCompileException mce ? mce.getErrorCode() : null;
        Map<String, Object> detail = new HashMap<>();
        detail.put("exception", ex.getClass().getSimpleName());
        if (code != null) detail.put("errorCode", code);
        detail.put("detail", ex.getMessage());
        ApiResponse<Object> response = ApiResponse.error(ResponseCode.BadParam,
                ex.getMessage(), detail);
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(response);
    }

    @ExceptionHandler(AccessException.class)
    @ResponseBody
    public ResponseEntity<ApiResponse<Object>> handleSemanticAccessException(AccessException ex) {
        log.warn("Semantic access denied: {}: {}", ex.getErrorCode(), ex.getMessage());
        Map<String, Object> detail = new HashMap<>();
        detail.put("errorCode", ex.getErrorCode());
        detail.put("detail", ex.getMessage());
        ApiResponse<Object> response = ApiResponse.error(ResponseCode.FORBIDDEN,
                ex.getMessage(), detail);
        return ResponseEntity.status(HttpStatus.FORBIDDEN).body(response);
    }

    /**
     * Handle framework unchecked exceptions with their declared response codes.
     * This prevents expected business/validation/auth failures from being flattened into HTTP 500.
     */
    @ExceptionHandler(RootUnCheckedException.class)
    @ResponseBody
    public ResponseEntity<ApiResponse<Object>> handleRootUncheckedException(RootUnCheckedException ex) {
        ResponseCode responseCode = ex.getResponseCode() != null ? ex.getResponseCode() : ResponseCode.SystemError;
        HttpStatus status = mapResponseCodeToStatus(responseCode);

        if (status.is5xxServerError()) {
            log.error("Framework exception mapped to server error: code={}, message={}", responseCode.getCode(), responseCode.getDesc(), ex);
        } else {
            log.warn("Framework exception mapped to client error: code={}, message={}", responseCode.getCode(), responseCode.getDesc());
        }

        Object detail = ex.getContext() != null
                ? ex.getContext()
                : (isDevEnvironment() ? buildDevDetail(ex) : responseCode.getDesc());

        String message = responseCode.getDesc();
        if (isDevEnvironment()) {
            String exceptionMessage = ex.getMessage();
            if (exceptionMessage != null && !exceptionMessage.isBlank()) {
                message = exceptionMessage;
            }
        }

        ApiResponse<Object> response = ApiResponse.error(responseCode, message, detail);
        return ResponseEntity.status(status).body(response);
    }

    /**
     * Handle malformed request bodies — JSON parse failures, type mismatches
     * (e.g. nested object posted into a {@code Map<String,String>} field).
     *
     * <p>Without this handler such errors fall through to the generic
     * {@link Exception} handler and surface as HTTP 500 "An unexpected error
     * occurred", which hides client-side contract drift behind a server error.
     * Returns HTTP 400 with the parse error message and (in dev profiles)
     * the underlying root cause class+message for faster diagnosis.
     */
    @ExceptionHandler(HttpMessageNotReadableException.class)
    @ResponseBody
    public ResponseEntity<ApiResponse<Object>> handleHttpMessageNotReadable(
            HttpMessageNotReadableException ex,
            HttpServletRequest request) {
        log.warn("Malformed request body: {}", ex.getMessage());

        // Prefer the most specific message available. Spring wraps Jackson
        // errors so the root cause carries the useful "Cannot deserialize
        // value of type X from Object value" detail.
        Throwable rootCause = ex.getMostSpecificCause();
        String message = rootCause != null && rootCause.getMessage() != null
                ? rootCause.getMessage()
                : (ex.getMessage() != null ? ex.getMessage() : "Malformed request body");

        Object detail;
        if (isDevEnvironment()) {
            Map<String, String> devDetail = new HashMap<>();
            devDetail.put("exception", ex.getClass().getSimpleName());
            devDetail.put("detail", message);
            if (rootCause != null && rootCause != ex) {
                devDetail.put("cause", rootCause.getClass().getSimpleName()
                        + ": " + rootCause.getMessage());
            }
            detail = devDetail;
        } else {
            detail = message;
        }

        return badParamResponse(HttpStatus.BAD_REQUEST, detail, request);
    }

    /**
     * Handle requests using an unsupported HTTP method.
     * Returns HTTP 405 instead of falling through to a generic 500.
     */
    @ExceptionHandler(HttpRequestMethodNotSupportedException.class)
    @ResponseBody
    public ResponseEntity<ApiResponse<Object>> handleMethodNotSupported(
            HttpRequestMethodNotSupportedException ex,
            HttpServletRequest request) {
        log.warn("HTTP method not supported: method={}, supported={}",
                ex.getMethod(), ex.getSupportedHttpMethods());
        return badParamResponse(HttpStatus.METHOD_NOT_ALLOWED, ex.getMessage(), request);
    }

    /**
     * Handle Accept headers that cannot consume the controller's declared
     * response type, e.g. requesting JSON from an SSE-only endpoint.
     */
    @ExceptionHandler(HttpMediaTypeNotAcceptableException.class)
    @ResponseBody
    public ResponseEntity<ApiResponse<Object>> handleMediaTypeNotAcceptable(
            HttpMediaTypeNotAcceptableException ex,
            HttpServletRequest request) {
        log.warn("HTTP media type not acceptable: {}", ex.getMessage());
        return badParamResponse(HttpStatus.NOT_ACCEPTABLE, ex.getMessage(), request);
    }

    /**
     * Handle non-multipart or malformed multipart requests.
     * Returns HTTP 400 because the route exists but the request shape is invalid.
     */
    @ExceptionHandler(MultipartException.class)
    @ResponseBody
    public ResponseEntity<ApiResponse<Object>> handleMultipartException(
            MultipartException ex,
            HttpServletRequest request) {
        log.warn("Multipart request error: {}", ex.getMessage());
        return badParamResponse(HttpStatus.BAD_REQUEST, ex.getMessage(), request);
    }

    /**
     * Handle missing static resources separately from unexpected server errors.
     * Spring raises this for unknown API paths after controller mapping fails.
     */
    @ExceptionHandler(NoResourceFoundException.class)
    @ResponseBody
    public ResponseEntity<ApiResponse<Object>> handleNoResourceFoundException(NoResourceFoundException ex) {
        log.warn("No resource found: {}", ex.getMessage());
        ApiResponse<Object> response = ApiResponse.errorWithContext(ResponseCode.NOT_FOUND, ex.getMessage());
        return ResponseEntity.status(HttpStatus.NOT_FOUND).body(response);
    }

    /**
     * Persistence failures are logged with their full cause but never reflected to the client.
     * This rule also applies in local/dev profiles: SQL, constraint, trigger, and connection
     * details are secrets and are not safe debugging context for a browser response.
     */
    @ExceptionHandler(DataAccessException.class)
    @ResponseBody
    public ResponseEntity<ApiResponse<Object>> handleDataAccessException(DataAccessException ex) {
        log.error("Unexpected persistence exception", ex);
        ApiResponse<Object> response = ApiResponse.errorWithContext(
                ResponseCode.SystemError,
                "An unexpected error occurred. Please try again later.");
        return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR).body(response);
    }

    /**
     * Handle all other uncaught exceptions.
     * Returns HTTP 500 Internal Server Error.
     */
    /**
     * Argument-binding failures (missing @RequestHeader/@PathVariable, type
     * mismatches) are client errors: Spring MVC answers them 400 by default, and
     * this catch-all must not upgrade them to 500 for composed hosts.
     */
    @ExceptionHandler(org.springframework.web.bind.ServletRequestBindingException.class)
    @ResponseBody
    public ResponseEntity<ApiResponse<Object>> handleServletRequestBinding(
            org.springframework.web.bind.ServletRequestBindingException ex) {
        log.warn("Request binding failed: {}", ex.getMessage());
        ApiResponse<Object> response = ApiResponse.errorWithContext(
                ResponseCode.CommonValidationFailed,
                ex.getMessage() == null ? "Invalid request binding" : ex.getMessage());
        return ResponseEntity.status(HttpStatus.BAD_REQUEST).body(response);
    }

    @ExceptionHandler(Exception.class)
    @ResponseBody
    public ResponseEntity<ApiResponse<Object>> handleGenericException(Exception ex) {
        log.error("Unexpected system exception", ex);

        if (isDevEnvironment()) {
            // Dev: expose exception details for faster debugging
            Map<String, String> devDetail = buildDevDetail(ex);
            ApiResponse<Object> response = ApiResponse.errorWithContext(ResponseCode.SystemError, devDetail);
            return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR).body(response);
        }

        // Production: generic message, no internal details
        String message = "An unexpected error occurred. Please try again later.";
        ApiResponse<Object> response = ApiResponse.errorWithContext(ResponseCode.SystemError, message);
        return ResponseEntity.status(HttpStatus.INTERNAL_SERVER_ERROR).body(response);
    }

    private HttpStatus mapResponseCodeToStatus(ResponseCode responseCode) {
        return switch (responseCode) {
            case WrongEmailFormat, CommonValidationFailed, BadParam -> HttpStatus.BAD_REQUEST;
            case IdentifierAlreadyBeenTaken -> HttpStatus.CONFLICT;
            case InvalidUserNameOrPassword, AccountLocked, SecurityVersionMismatch,
                 PasswordExpired, PasswordTooWeak, PasswordReused, MustChangePassword,
                 UserNotLoginInOrAccessTokenInvalid, MissingAuthorizationHeader,
                 ExpiredAuthorizationHeader, Unauthorized -> HttpStatus.UNAUTHORIZED;
            case PermissionDenied, FORBIDDEN -> HttpStatus.FORBIDDEN;
            case NOT_FOUND -> HttpStatus.NOT_FOUND;
            case BUSINESS_ERROR, PageDefinitionCantBeEmpty -> HttpStatus.UNPROCESSABLE_ENTITY;
            case PluginConflictDetected, PluginImportFailed -> HttpStatus.UNPROCESSABLE_ENTITY;
            case PluginNotFound -> HttpStatus.NOT_FOUND;
            case CasVersionRequired, CasVersionConflict, RequestIntentConflict -> HttpStatus.CONFLICT;
            case SystemError, UnreachableCodePathException, UnsupportedFeature, OK -> HttpStatus.INTERNAL_SERVER_ERROR;
        };
    }
}
