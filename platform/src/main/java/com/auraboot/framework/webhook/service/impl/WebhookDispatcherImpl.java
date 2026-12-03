package com.auraboot.framework.webhook.service.impl;

import com.auraboot.framework.common.crypto.FieldEncryptionService;
import com.auraboot.framework.common.util.PinnedHttpRequests;
import com.auraboot.framework.common.util.SsrfValidator;
import com.auraboot.framework.common.util.UniqueIdGenerator;
import com.auraboot.framework.webhook.entity.WebhookDeliveryLog;
import com.auraboot.framework.webhook.entity.WebhookSubscription;
import com.auraboot.framework.webhook.mapper.WebhookDeliveryLogMapper;
import com.auraboot.framework.webhook.mapper.WebhookSubscriptionMapper;
import com.auraboot.framework.webhook.service.WebhookDispatchResult;
import com.auraboot.framework.webhook.service.WebhookDispatcher;
import com.auraboot.framework.webhook.service.WebhookSignature;
import com.auraboot.framework.webhook.service.WebhookRetryPolicy;
import com.auraboot.framework.openplatform.service.OpenApiEventCatalog;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.slf4j.MDC;
import org.springframework.context.expression.MapAccessor;
import org.springframework.expression.spel.standard.SpelExpressionParser;
import org.springframework.expression.spel.support.SimpleEvaluationContext;
import org.springframework.scheduling.annotation.Async;
import org.springframework.stereotype.Service;

import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.*;
import java.util.regex.Pattern;

/**
 * Implementation of WebhookDispatcher.
 * Sends HTTP POST requests to webhook subscribers with HMAC signature.
 *
 * @since 5.1.0
 */
@Slf4j
@Service
@RequiredArgsConstructor
public class WebhookDispatcherImpl implements WebhookDispatcher {

    private static final int DEFAULT_CONNECT_TIMEOUT_MS = 5_000;
    private static final int DEFAULT_READ_TIMEOUT_MS = 10_000;
    private final WebhookRetryPolicy retryPolicy = new WebhookRetryPolicy();

    /**
     * Shared JDK HTTP client for webhook delivery (P3-E DNS-rebinding
     * hardening). JDK {@link HttpClient} is what {@link PinnedHttpRequests}
     * targets for pinning the validated IP at connect time.
     */
    private static final HttpClient PINNED_HTTP_CLIENT = HttpClient.newBuilder()
            .connectTimeout(Duration.ofMillis(DEFAULT_CONNECT_TIMEOUT_MS))
            .build();

    private final WebhookSubscriptionMapper subscriptionMapper;
    private final WebhookDeliveryLogMapper deliveryLogMapper;
    private final ObjectMapper objectMapper;
    private final FieldEncryptionService fieldEncryptionService;
    private final WebhookSignature webhookSignature;
    private final OpenApiEventCatalog eventCatalog;

    private List<com.auraboot.framework.webhook.service.WebhookDeliveryPolicy> deliveryPolicies = List.of();

    @org.springframework.beans.factory.annotation.Autowired
    public void setDeliveryPolicies(List<com.auraboot.framework.webhook.service.WebhookDeliveryPolicy> policies) {
        this.deliveryPolicies = List.copyOf(policies);
    }

    private Map<String, Object> preparePublished(WebhookSubscription subscription, WebhookDeliveryLog delivery,
                                                 Map<String, Object> fallback) {
        var policies = deliveryPolicies.stream().filter(policy -> policy.supports(subscription.getEventType())).toList();
        if (OpenApiEventCatalog.isModelEvent(subscription.getEventType()) && policies.size() != 1)
            throw new org.springframework.security.access.AccessDeniedException("Model event authority cannot be evaluated");
        if (policies.isEmpty()) return fallback;
        if (policies.size() != 1) throw new IllegalStateException("Ambiguous webhook delivery policy");
        return policies.getFirst().prepare(subscription, delivery);
    }

    @Override
    public WebhookDispatchResult dispatchPublished(WebhookSubscription subscription, Map<String, Object> payload,
                                                   String authorizationContext) {
        if (!OpenApiEventCatalog.isModelEvent(subscription.getEventType()) || subscription.getInstallationPid() == null)
            throw new IllegalArgumentException("Installation-bound published model event required");
        var receipt = enqueue(subscription, payload, authorizationContext);
        return new WebhookDispatchResult(receipt == null ? List.of() : List.of(receipt));
    }

    private static final Pattern DANGEROUS_SPEL_PATTERN = Pattern.compile(
            "(?i)(T\\s*\\(|new\\s+|getClass|forName|invoke|exec|Runtime|Process|System|Thread|Class\\." +
            "|#root|#this|\\bvalueOf\\b|java\\.|javax\\.|org\\.springframework)"
    );
    private static final SpelExpressionParser SPEL_PARSER = new SpelExpressionParser();

    @Override
    @Async("eventTaskExecutor")
    public void dispatch(String eventType, Map<String, Object> payload, Long tenantId) {
        dispatchInternal(eventType, payload, tenantId);
    }

    @Override
    public WebhookDispatchResult dispatchTracked(String eventType, Map<String, Object> payload, Long tenantId) {
        return dispatchInternal(eventType, payload, tenantId);
    }

    private WebhookDispatchResult dispatchInternal(String eventType, Map<String, Object> payload, Long tenantId) {
        List<WebhookSubscription> subscriptions =
                subscriptionMapper.findByEventType(tenantId, eventType);

        List<WebhookDispatchResult.Receipt> receipts = new ArrayList<>();
        for (WebhookSubscription subscription : subscriptions) {
            WebhookDispatchResult.Receipt receipt = enqueue(subscription, payload);
            if (receipt != null) {
                receipts.add(receipt);
            }
        }
        return new WebhookDispatchResult(receipts);
    }

    private WebhookDispatchResult.Receipt enqueue(WebhookSubscription subscription, Map<String, Object> payload) {
        return enqueue(subscription, payload, null);
    }

    private WebhookDispatchResult.Receipt enqueue(WebhookSubscription subscription, Map<String, Object> payload,
                                                 String authorizationContext) {
        return enqueue(subscription, payload, authorizationContext, false);
    }

    @Override
    public WebhookDispatchResult.Receipt dispatchTest(WebhookSubscription subscription, Map<String, Object> payload) {
        if (!Boolean.TRUE.equals(subscription.getEnabled()))
            throw new IllegalArgumentException("Enable the subscription before sending a test");
        if (OpenApiEventCatalog.isModelEvent(subscription.getEventType()))
            throw new IllegalArgumentException("A published model notification must be tested with an authorized record");
        var receipt = enqueue(subscription, payload, null, true);
        if (receipt == null) throw new IllegalArgumentException("The test does not match the subscription configuration");
        return receipt;
    }

    private WebhookDispatchResult.Receipt enqueue(WebhookSubscription subscription, Map<String, Object> payload,
            String authorizationContext, boolean testDelivery) {
        WebhookDeliveryLog delivery = new WebhookDeliveryLog();
        if (testDelivery) delivery.setTestDelivery(true);
        delivery.setAuthorizationContext(authorizationContext);
        delivery.setSubscriptionPid(subscription.getPid());
        delivery.setTenantId(subscription.getTenantId());
        delivery.setInstallationPid(subscription.getInstallationPid());
        delivery.setRequestBody(serializePayload(payload));
        payload = preparePublished(subscription, delivery, payload);
        if (subscription.getInstallationPid() != null) {
            int version = subscription.getEventVersion() == null ? 1 : subscription.getEventVersion();
            try {
                OpenApiEventCatalog.EventDescriptor descriptor =
                        eventCatalog.requireExternal(subscription.getTenantId(), subscription.getEventType(), version);
                requirePublishedEnvelope(descriptor, version, payload);
            } catch (IllegalArgumentException exception) {
                log.warn("Skipping incompatible Open Platform webhook subscription: subscription={}, reason={}",
                        subscription.getPid(), exception.getMessage());
                return null;
            }
        }
        if (!matchesFilter(subscription, payload)) {
            log.debug("Webhook filtered out: subscription={}, filter={}",
                    subscription.getPid(), subscription.getFilterExpression());
            return null;
        }
        delivery.setPid(UniqueIdGenerator.generate());
        delivery.setTenantId(subscription.getTenantId());
        delivery.setSubscriptionPid(subscription.getPid());
        delivery.setInstallationPid(subscription.getInstallationPid());
        // Capture before the durable worker boundary, never from worker MDC.
        delivery.setRequestId(MDC.get("requestId"));
        delivery.setRequestUrl(subscription.getTargetUrl());
        delivery.setRetryCount(0);
        delivery.setMaxRetries(subscription.getMaxRetries() != null ? subscription.getMaxRetries() : 3);
        delivery.setDeliveryStatus("pending");
        delivery.setNextRetryAt(Instant.now());
        delivery.setCreatedAt(Instant.now());
        Object eventId = payload.get("id");
        if (eventId == null && subscription.getInstallationPid() == null) {
            eventId = payload.get("_eventId");
        }
        if (eventId != null) {
            delivery.setEventId(String.valueOf(eventId));
        }
        try {
            delivery.setRequestBody(objectMapper.writeValueAsString(payload));
        } catch (Exception exception) {
            throw new IllegalArgumentException("Webhook payload is not JSON serializable", exception);
        }
        String receiverKey = com.auraboot.framework.webhook.service.WebhookReceiverKey.of(
                subscription.getTargetUrl(), subscription.getPid());
        delivery.setReceiverKey(receiverKey);
        deliveryLogMapper.registerReceiver(subscription.getTenantId(), receiverKey);
        deliveryLogMapper.insert(delivery);
        return receiptFrom(subscription, delivery);
    }

    private String serializePayload(Map<String, Object> payload) {
        try { return objectMapper.writeValueAsString(payload); }
        catch (com.fasterxml.jackson.core.JsonProcessingException error) {
            throw new IllegalArgumentException("Webhook payload is not JSON serializable", error);
        }
    }

    private void requirePublishedEnvelope(OpenApiEventCatalog.EventDescriptor descriptor, int version,
                                          Map<String, Object> payload) {
        Object payloadVersion = payload.get("schemaVersion");
        Object subject = payload.get("subject");
        Object data = payload.get("data");
        if (!descriptor.type().equals(payload.get("type"))
                || !(payloadVersion instanceof Number number) || number.intValue() != version
                || !(payload.get("id") instanceof String id) || id.isBlank()
                || !(payload.get("occurredAt") instanceof String occurredAt) || occurredAt.isBlank()
                || !(subject instanceof Map<?, ?> subjectMap)
                || !(subjectMap.get("pid") instanceof String pid) || pid.isBlank()
                || !descriptor.subjectResourceCode().equals(subjectMap.get("type"))
                || !(data instanceof Map<?, ?> dataMap)
                || !dataMap.keySet().stream()
                        .allMatch(key -> descriptor.allowedDataFields().contains(String.valueOf(key)))) {
            throw new IllegalArgumentException("Open Platform webhook payload is not a valid catalog envelope");
        }
    }

    /** Execute exactly one persisted and leased attempt. The worker owns retries and recovery. */
    @Override
    public void processClaimed(WebhookDeliveryLog delivery) {
        WebhookSubscription subscription = subscriptionMapper.findByPid(
                delivery.getTenantId(), delivery.getSubscriptionPid());
        if (subscription == null || !Boolean.TRUE.equals(subscription.getEnabled())) {
            deliveryLogMapper.markPermanentFailure(delivery.getId(), delivery.getLeaseToken(),
                    "Webhook subscription is missing or disabled");
            return;
        }
        try {
            String receiverKey = com.auraboot.framework.webhook.service.WebhookReceiverKey.of(
                    subscription.getTargetUrl(), subscription.getPid());
            if (!receiverKey.equals(delivery.getReceiverKey())) {
                deliveryLogMapper.registerReceiver(subscription.getTenantId(), receiverKey);
                deliveryLogMapper.rebindReceiver(delivery.getId(), delivery.getLeaseToken(),
                        delivery.getReceiverKey(), receiverKey, subscription.getTargetUrl());
                return; // Changed targets must acquire their current receiver's bulkhead before sending.
            }
            boolean modelEvent = OpenApiEventCatalog.isModelEvent(subscription.getEventType());
            if (modelEvent && (subscription.getSecret() == null || subscription.getSecret().isBlank())) {
                throw new IllegalArgumentException("Published model notifications require a signing secret");
            }
            String body = delivery.getRequestBody();
            if (OpenApiEventCatalog.isModelEvent(subscription.getEventType())) {
                body = serializePayload(preparePublished(subscription, delivery, Map.of()));
            }

            // Validate URL + pin the resolved IP so the HTTP send cannot be
            // re-resolved to a different address (P3-E #1 DNS rebinding TOCTOU).
            SsrfValidator.ValidatedTarget target =
                    SsrfValidator.validate(subscription.getTargetUrl());
            if (target == null) {
                throw new IllegalArgumentException(
                        "webhook target could not be resolved: " + subscription.getTargetUrl());
            }

            int readTimeoutMs = subscription.getTimeoutMs() != null
                    ? subscription.getTimeoutMs()
                    : DEFAULT_READ_TIMEOUT_MS;

            if (readTimeoutMs < 1000 || readTimeoutMs > 60000) {
                throw new IllegalArgumentException("Webhook timeout must be between 1000 and 60000 milliseconds");
            }
            String timestamp = String.valueOf(Instant.now().getEpochSecond());
            HttpRequest.Builder requestBuilder = PinnedHttpRequests.newPinnedRequestBuilder(target)
                    .timeout(Duration.ofMillis(readTimeoutMs))
                    .header("Content-Type", "application/json")
                    .header("X-Webhook-Event", subscription.getEventType())
                    .header("X-Webhook-Event-Version",
                            String.valueOf(subscription.getEventVersion() == null ? 1 : subscription.getEventVersion()))
                    .header("X-Webhook-Timestamp", timestamp)
                    .header("X-Webhook-Delivery", delivery.getPid());

            String signature = null;
            if (subscription.getSecret() != null && !subscription.getSecret().isBlank()) {
                String decryptedSecret = fieldEncryptionService.decrypt(subscription.getSecret());
                if (modelEvent && (decryptedSecret == null || decryptedSecret.isBlank())) {
                    throw new IllegalArgumentException("Published model notifications require a signing secret");
                }
                signature = webhookSignature.sign(decryptedSecret, timestamp, body);
            }

            // Add custom headers
            if (subscription.getHeaders() != null) {
                Map<String, String> customHeaders = objectMapper.readValue(
                        subscription.getHeaders(),
                        objectMapper.getTypeFactory().constructMapType(Map.class, String.class, String.class));
                customHeaders.forEach(requestBuilder::header);
            }

            // Protocol identity and signatures cannot be replaced or duplicated by subscription headers.
            requestBuilder.setHeader("Content-Type", "application/json");
            requestBuilder.setHeader("X-Webhook-Event", subscription.getEventType());
            requestBuilder.setHeader("X-Webhook-Event-Version",
                    String.valueOf(subscription.getEventVersion() == null ? 1 : subscription.getEventVersion()));
            requestBuilder.setHeader("X-Webhook-Timestamp", timestamp);
            requestBuilder.setHeader("X-Webhook-Delivery", delivery.getPid());
            if (signature != null) requestBuilder.setHeader("X-Webhook-Signature", signature);
            if (Boolean.TRUE.equals(delivery.getTestDelivery())) requestBuilder.setHeader("X-Webhook-Test", "true");

            // A subscription header cannot replace the persisted originating ID.
            if (delivery.getRequestId() != null && !delivery.getRequestId().isBlank()) {
                requestBuilder.setHeader("X-Request-Id", delivery.getRequestId());
            }
            requestBuilder.POST(HttpRequest.BodyPublishers.ofString(body, StandardCharsets.UTF_8));

            HttpResponse<String> response = PINNED_HTTP_CLIENT.send(
                    requestBuilder.build(), HttpResponse.BodyHandlers.ofString());

            int status = response.statusCode();
            if (status < 200 || status >= 300) {
                throw new ResponseFailure(status, truncate(response.body()));
            }
            deliveryLogMapper.markSuccess(delivery.getId(), delivery.getLeaseToken(),
                    status, truncate(response.body()));

            log.debug("Webhook delivered: subscription={}, url={}, status={}",
                    subscription.getPid(), subscription.getTargetUrl(), status);

        } catch (org.springframework.security.access.AccessDeniedException exception) {
            deliveryLogMapper.markPermanentFailure(delivery.getId(), delivery.getLeaseToken(),
                    "Published model event authority revoked or unavailable");
        } catch (IllegalArgumentException exception) {
            log.warn("SSRF blocked or invalid URL for webhook: subscription={}, url={}, reason={}",
                    subscription.getPid(), subscription.getTargetUrl(), exception.getMessage());
            deliveryLogMapper.markPermanentFailure(delivery.getId(), delivery.getLeaseToken(),
                    truncate(exception.getMessage()));
        } catch (Exception exception) {
            int retryCount = delivery.getRetryCount() == null ? 0 : delivery.getRetryCount();
            Instant nextRetryAt = Instant.now().plus(retryPolicy.delayForRetry(retryCount));
            Integer status = exception instanceof ResponseFailure failure ? failure.status : null;
            String body = exception instanceof ResponseFailure failure ? failure.body : null;
            deliveryLogMapper.markFailure(delivery.getId(), delivery.getLeaseToken(), status, body,
                    truncate(exception.getMessage()), nextRetryAt);
            log.warn("Webhook delivery attempt failed: delivery={}, retry={}, nextRetryAt={}, error={}",
                    delivery.getPid(), retryCount + 1, nextRetryAt, exception.getMessage());
        }
    }

    private WebhookDispatchResult.Receipt receiptFrom(WebhookSubscription subscription, WebhookDeliveryLog logEntry) {
        if (logEntry == null) {
            return null;
        }
        return new WebhookDispatchResult.Receipt(
                subscription.getPid(),
                logEntry.getPid(),
                logEntry.getEventId(),
                logEntry.getDeliveryStatus(),
                "success".equalsIgnoreCase(logEntry.getDeliveryStatus()),
                logEntry.getErrorMessage()
        );
    }

    private boolean matchesFilter(WebhookSubscription sub, Map<String, Object> payload) {
        String expr = sub.getFilterExpression();
        if (expr == null || expr.isBlank()) {
            return true;
        }
        if (expr.length() > 500 || DANGEROUS_SPEL_PATTERN.matcher(expr).find()) {
            log.warn("Rejected dangerous or oversized filter expression for webhook: subscription={}, expr={}",
                    sub.getPid(), expr);
            return false;
        }
        try {
            SimpleEvaluationContext ctx = SimpleEvaluationContext
                    .forPropertyAccessors(new MapAccessor())
                    .withRootObject(payload).build();
            Object result = SPEL_PARSER.parseExpression(expr).getValue(ctx);
            return Boolean.TRUE.equals(result);
        } catch (Exception e) {
            log.warn("Filter expression evaluation failed for webhook: subscription={}, expr={}, error={}",
                    sub.getPid(), expr, e.getMessage());
            return false;
        }
    }

    private String truncate(String value) {
        if (value == null || value.length() <= 16_384) {
            return value;
        }
        return value.substring(0, 16_384);
    }

    private static final class ResponseFailure extends RuntimeException {
        private final int status;
        private final String body;

        private ResponseFailure(int status, String body) {
            super("Webhook returned error status " + status);
            this.status = status;
            this.body = body;
        }
    }
}
