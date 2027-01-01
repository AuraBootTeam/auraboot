package com.auraboot.framework.integration;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.plugin.extension.integration.IntegrationEventEnvelope;
import com.fasterxml.jackson.core.JsonParser;
import com.fasterxml.jackson.databind.DeserializationFeature;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.transaction.support.TransactionSynchronizationManager;
import org.springframework.transaction.support.TransactionTemplate;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Instant;
import java.util.HexFormat;
import java.util.Map;
import java.util.Objects;
import java.util.function.Supplier;

/**
 * Explicit, host-bound handoff from a trusted, tenant-specific feed to the business outbox.
 * One binding per logical feed, independent of broker offsets, process and release. Only
 * pre-reviewed producers with exclusive write access to this topic may be admitted.
 */
public final class ReliableMessageIngress {
    private static final ObjectMapper JSON = new ObjectMapper()
            .enable(JsonParser.Feature.STRICT_DUPLICATE_DETECTION)
            .enable(DeserializationFeature.FAIL_ON_TRAILING_TOKENS)
            .enable(DeserializationFeature.USE_BIG_DECIMAL_FOR_FLOATS);

    public record Binding(long tenant, String feed, String topic, String source, String eventType) {
        public Binding {
            if (tenant <= 0 || !feed.matches("[a-z][a-z0-9_-]{0,47}")
                    || !topic.matches("[a-zA-Z0-9_-][a-zA-Z0-9._-]{0,127}")
                    || !source.matches("[a-z][a-z0-9._-]{0,63}")
                    || !eventType.matches("[a-z][a-z0-9._-]{0,95}")
                    || "auraboot.announcement".equals(source)
                    || InventoryReceiptEnqueueProvenance.EVENT.equals(eventType))
                throw new IllegalArgumentException("Invalid or privileged ingress contract");
        }
    }

    private final JdbcTemplate database;
    private final Binding binding;
    private final StrictOutboxPublisher publisher;
    private final TransactionTemplate transaction;
    private final Supplier<Runnable> prepareCommit;

    public ReliableMessageIngress(Binding binding, StrictOutboxPublisher publisher,
                                  DataSourceTransactionManager manager, Supplier<Runnable> prepareCommit) {
        this.binding = Objects.requireNonNull(binding);
        this.publisher = Objects.requireNonNull(publisher);
        transaction = new TransactionTemplate(Objects.requireNonNull(manager));
        database = new JdbcTemplate(Objects.requireNonNull(manager.getDataSource()));
        this.prepareCommit = Objects.requireNonNull(prepareCommit);
    }

    public Binding binding() { return binding; }

    /** Caller may acknowledge only after this method returns normally. */
    public void receive(String topic, String key, String body) throws Exception {
        receive(topic, key, body, -1, -1);
    }

    /** Coordinates come from the broker, never from the untrusted body. */
    public void receive(String topic, String key, String body, int partition, long offset) throws Exception {
        if (TransactionSynchronizationManager.isActualTransactionActive())
            throw new IllegalStateException("Ingress must own the receipt transaction");
        if (!binding.topic().equals(topic) || key == null || !key.matches("[A-Za-z0-9._-]{1,96}")
                || body == null || body.length() > 262144)
            throw new IllegalArgumentException("Invalid ingress record");
        var data = JSON.readTree(body);
        if (!data.isObject()
                || !data.path("tenant").isIntegralNumber()
                || !data.path("tenant").canConvertToLong() || data.path("tenant").longValue() != binding.tenant()
                || !binding.source().equals(data.path("source").textValue())
                || !binding.eventType().equals(data.path("type").textValue())
                || !key.equals(data.path("stream").textValue())
                || !data.path("version").isTextual())
            throw new IllegalArgumentException("Ingress binding mismatch");
        // Optional metadata never changes identity or business payload. New semantics require a new version.
        // A producer may explicitly require the existing JSON object contract. Every other
        // requirement (including additional keys) must stop delivery, even if payload looks valid.
        var required = data.path("required");
        boolean supported = required.isMissingNode() || (required.isObject() && required.size() == 1
                && "json-object".equals(required.path("payloadFormat").textValue()));
        if (!"1.0".equals(data.get("version").textValue()) || !supported || !data.path("payload").isObject()) {
            String reason = !"1.0".equals(data.get("version").textValue())
                    ? "UNSUPPORTED_VERSION" : "UNSUPPORTED_REQUIREMENT";
            if (partition < 0 || offset < 0) throw new IllegalArgumentException(reason);
            byte[] original = body.getBytes(StandardCharsets.UTF_8);
            byte[] digest = MessageDigest.getInstance("SHA-256").digest(original);
            commit(() -> database.update("""
                    INSERT INTO public.ab_receipt_quarantine
                        (tenant_id,feed,topic,partition_id,broker_offset,stream_key,reason,original_body,body_sha256)
                    VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING
                    """, binding.tenant(), binding.feed(), topic, partition, offset, key, reason, original, digest));
            // Surface only a safe locator. Never ACK or synthesize a strict-stream predecessor.
            throw new IllegalStateException("RECEIPT_QUARANTINED " + reason + " tenant=" + binding.tenant()
                    + " feed=" + binding.feed() + " partition=" + partition + " offset=" + offset);
        }
        if (data.size() != 9 + (data.has("optional") ? 1 : 0) + (data.has("required") ? 1 : 0)
                || (data.has("optional") && !data.get("optional").isObject())
                || !data.path("id").isTextual() || !data.path("id").textValue().matches("[A-Za-z0-9._:-]{1,128}")
                || !data.path("sequence").isIntegralNumber() || !data.path("sequence").canConvertToLong()
                || data.path("sequence").longValue() < 1 || !data.path("occurredAt").isTextual())
            throw new IllegalArgumentException("Ingress contract mismatch");

        String id = identity(binding.feed(), data.get("id").textValue());
        Instant time = Instant.parse(data.get("occurredAt").textValue());
        if (time.getNano() % 1000 != 0) throw new IllegalArgumentException("Require microsecond precision");
        Map<String,Object> payload = JSON.convertValue(data.get("payload"), new com.fasterxml.jackson.core.type.TypeReference<>() {});
        var event = new IntegrationEventEnvelope("1.0", id, binding.eventType(), binding.source(), key,
                time, binding.tenant(), id, null, "ab-strict/v1/mq/" + binding.feed() + "/" + key,
                data.get("sequence").longValue(), payload, Map.of());
        commit(() -> publisher.append(event, StrictOutboxPublisher.Mode.UPSTREAM));
    }

    private void commit(Runnable write) {
        MetaContext.runWithSnapshot(null, () -> {
            MetaContext.setContext(binding.tenant(), 0L, "integration-runtime", "integration-runtime");
            Runnable fence = Objects.requireNonNull(prepareCommit.get());
            transaction.executeWithoutResult(status -> {
                write.run();
                fence.run();
                if (status.isRollbackOnly()) throw new IllegalStateException("Receipt marked for rollback");
            });
        });
    }

    // Tenant is already part of the outbox unique key. Include feed, never partition/offset.
    private static String identity(String feed, String id) {
        try {
            return "mq-" + HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest((feed + "/" + id).getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException impossible) {
            throw new IllegalStateException(impossible);
        }
    }
}
