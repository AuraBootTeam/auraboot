package com.auraboot.framework.openplatform.controller;

import com.auraboot.framework.application.security.ExternalMachineAuthenticator.MachinePrincipal;
import com.auraboot.framework.openplatform.ProcurementIngressErrors;
import com.auraboot.framework.openplatform.service.ExternalEventIngressService;
import com.auraboot.framework.openplatform.service.InstalledIntegrationRegistry;
import com.auraboot.framework.permission.annotation.AuthenticatedAccess;
import com.auraboot.framework.plugin.extension.integration.ExternalEventIngressExtension;
import com.auraboot.framework.plugin.extension.integration.ExternalEventIngressExtension.FieldError;
import jakarta.servlet.http.HttpServletRequest;
import lombok.RequiredArgsConstructor;
import org.springframework.dao.CannotSerializeTransactionException;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

import java.util.Map;
import java.util.List;
import java.util.Optional;

@RestController
@RequestMapping("/api/open/v1/event-sources")
@AuthenticatedAccess
@RequiredArgsConstructor
public class ExternalEventIngressController {
    @org.springframework.beans.factory.annotation.Autowired(required = false)
    private io.micrometer.tracing.Tracer tracer;

    private Map<String, Object> error(HttpServletRequest request, String code, String messageKey,
                                      String message, List<FieldError> errors) {
        var body = new java.util.LinkedHashMap<String, Object>();
        body.put("code", code);
        String requestId = org.slf4j.MDC.get("requestId");
        if (requestId != null) body.put("requestId", requestId);
        var span = tracer == null ? null : tracer.currentSpan();
        if (span != null) body.put("traceId", span.context().traceId());
        String source = ProcurementIngressErrors.source(request);
        if (source == null) {
            body.put("message", message);
            body.put("errors", errors);
        } else {
            String language = ProcurementIngressErrors.language(request.getHeader("Accept-Language"));
            String fallback = ProcurementIngressErrors.message(language, "request.invalid", message);
            body.put("message", ProcurementIngressErrors.message(language, messageKey, fallback));
            Optional<ExternalEventIngressExtension> provider = errors.stream().anyMatch(field -> field.message().startsWith("$i18n:"))
                    ? messageProvider(source) : Optional.empty();
            body.put("errors", errors.stream().map(field -> localize(field, code, language, provider)).toList());
        }
        LOG.warn("External ingress rejected code={} requestId={} fields={}", code, requestId, errors);
        return body;
    }

    private Optional<ExternalEventIngressExtension> messageProvider(String source) {
        try {
            return registry.errorMessageProvider(source);
        } catch (SecurityException unavailable) {
            LOG.warn("Procurement error message provider unavailable for {}", source);
            return Optional.empty();
        }
    }

    private FieldError localize(FieldError field, String code, String language,
                                Optional<ExternalEventIngressExtension> provider) {
        String fallback = ProcurementIngressErrors.message(language, "field.invalid_value", field.message());
        String text;
        if (field.message().startsWith("$i18n:")) {
            String key = field.message().substring("$i18n:".length());
            text = provider.flatMap(extension -> extension.ingressErrorMessage(key, language)).orElseGet(() -> {
                LOG.warn("Missing procurement ingress error translation key={} language={}", key, language);
                return fallback;
            });
        } else {
            String key = switch (code) {
                case "idempotency_conflict" -> "field.idempotency_conflict";
                case "invalid_idempotency_key" -> "field.idempotency_key";
                case "invalid_event_body" -> "invalid_json".equals(field.code()) ? "field.invalid_json" : "field.invalid_value";
                default -> "field.invalid_value";
            };
            text = ProcurementIngressErrors.message(language, key, fallback);
        }
        return new FieldError(field.field(), field.code(), text);
    }

    private static final int MAX_ADMISSION_ATTEMPTS = 3;
    private static final org.slf4j.Logger LOG = org.slf4j.LoggerFactory.getLogger(ExternalEventIngressController.class);

    private final ExternalEventIngressService ingressService;

    private final com.auraboot.framework.openplatform.service.InstalledIntegrationService installedIntegrations;
    private final InstalledIntegrationRegistry registry;

    @org.springframework.web.bind.annotation.GetMapping("/{sourceCode}/events/{externalEventId}")
    public Map<String,Object> result(@AuthenticationPrincipal MachinePrincipal principal,
            @PathVariable String sourceCode, @PathVariable String externalEventId) {
        com.auraboot.framework.openplatform.security.OpenApiBusinessAudit.attempt(sourceCode,"result",null);
        var result=installedIntegrations.result(principal,sourceCode,externalEventId);
        com.auraboot.framework.openplatform.security.OpenApiBusinessAudit.attempt(sourceCode,"result",
                result.get("recordPid") instanceof String pid ? pid : null);
        com.auraboot.framework.openplatform.security.OpenApiBusinessAudit.externalEvent(externalEventId);
        com.auraboot.framework.openplatform.security.OpenApiBusinessAudit.observeExternalResult(result);
        return result;
    }

    @PostMapping("/{sourceCode}/events")
    public ResponseEntity<Map<String,Object>> accept(
            @AuthenticationPrincipal MachinePrincipal principal,
            @PathVariable String sourceCode,
            @RequestHeader(value = "Idempotency-Key", required = false) String idempotencyKey,
            @RequestBody String rawBody) {
        com.auraboot.framework.openplatform.security.OpenApiBusinessAudit.attempt(sourceCode,"accept",null);
        var accepted=acceptInFreshSnapshot(principal, sourceCode, idempotencyKey, rawBody);
        com.auraboot.framework.openplatform.security.OpenApiBusinessAudit.result(sourceCode,"accept",
                accepted.recordPid(),accepted.duplicate());
        com.auraboot.framework.openplatform.security.OpenApiBusinessAudit.externalEvent(accepted.eventId());
        return ResponseEntity.accepted().body(accepted.publicReceipt());
    }

    private ExternalEventIngressService.IngressResult acceptInFreshSnapshot(
            MachinePrincipal principal, String sourceCode, String idempotencyKey, String rawBody) {
        // The losing INSERT may have taken its REPEATABLE READ snapshot before the winner committed.
        // Reenter the service proxy after rollback so replay/conflict checks see the committed claim.
        for (int attempt = 1; ; attempt++) {
            try {
                return ingressService.accept(principal, sourceCode, idempotencyKey, rawBody);
            } catch (CannotSerializeTransactionException staleSnapshot) {
                if (attempt == MAX_ADMISSION_ATTEMPTS) throw staleSnapshot;
                LOG.debug("Retrying external ingress admission after serialization conflict source={} attempt={}",
                        sourceCode, attempt);
            }
        }
    }

    @ExceptionHandler(SecurityException.class)
    public ResponseEntity<Map<String,Object>> bindingDenied(SecurityException denial, HttpServletRequest request) {
        // Fail closed toward the client (no internal diagnostics in the body) but never
        // silently: the denial is logged with its stack, whose frames pinpoint the exact
        // failing check inside resolve()/verify — matching MetaApiExceptionHandler's
        // convention for the platform-wide SecurityException handling.
        LOG.warn("Installed integration binding denied: {}", denial.getMessage(), denial);
        return ResponseEntity.status(HttpStatus.FORBIDDEN).body(error(request, "installation_binding_denied",
                "installation_binding_denied", "The authenticated installation is not authorized for this integration. Check its scope grants and integration binding.", List.of()));
    }

    @ExceptionHandler(ExternalEventIngressService.InvalidExternalEventException.class)
    public ResponseEntity<Map<String, Object>> invalidEvent(
            ExternalEventIngressService.InvalidExternalEventException exception, HttpServletRequest request) {
        return ResponseEntity.badRequest().body(error(request, exception.code(), exception.messageKey(),
                exception.explanation(), exception.errors()));
    }

    @ExceptionHandler(ExternalEventIngressService.IdempotencyConflictException.class)
    public ResponseEntity<Map<String, Object>> conflict(HttpServletRequest request) {
        return ResponseEntity.status(HttpStatus.CONFLICT).body(error(request, "idempotency_conflict", "idempotency_conflict",
                "This stable request identity was already used with different content. Retry the original request unchanged, or use a new identity for a new operation.",
                List.of(new FieldError("$", "conflict", "Idempotency-Key, event id and operation identity must consistently refer to the same original request."))));
    }
}
