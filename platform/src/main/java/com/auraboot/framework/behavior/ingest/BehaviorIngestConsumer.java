package com.auraboot.framework.behavior.ingest;

import com.auraboot.framework.runtime.LocalRuntime;
import com.auraboot.framework.runtime.RuntimeLifecycle;
import static com.auraboot.framework.runtime.RuntimeAdmission.Capability.MESSAGE_CONSUMER;
import static com.auraboot.framework.runtime.RuntimeAdmission.Intent.REGISTER;
import com.auraboot.framework.infrastructure.mq.MqProvider;
import com.auraboot.framework.observability.W3cTraceparent;
import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.micrometer.tracing.Span;
import io.micrometer.tracing.Tracer;
import jakarta.annotation.PostConstruct;
import lombok.extern.slf4j.Slf4j;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.stereotype.Component;

import java.util.Map;

/**
 * Subscribes to {@code aura.behavior.events.v1} and persists each batch via the persister.
 * With the memory MQ provider delivery is synchronous (equivalent to the old in-request path);
 * with the kafka provider it runs asynchronously on a consumer thread.
 *
 * <p>An unparseable envelope (a producer bug) is logged and dropped — retrying cannot help.
 * A transient persistence failure propagates out so the transport (kafka) can retry and, after
 * {@code maxAttempts}, route the message to its dead-letter topic.
 */
@Slf4j
@Component
public class BehaviorIngestConsumer {
    @org.springframework.beans.factory.annotation.Autowired
    private RuntimeLifecycle runtime = new LocalRuntime();

    public static final String CONSUMER_GROUP = "aura-behavior-ingest";

    private final MqProvider mqProvider;
    private final BehaviorEventPersister persister;
    private final ObjectMapper objectMapper;
    private final BehaviorIngestMetrics metrics;
    private final Tracer tracer;
    private final String group;

    @Autowired
    public BehaviorIngestConsumer(MqProvider mqProvider,
                                  BehaviorEventPersister persister,
                                  ObjectMapper objectMapper,
                                  BehaviorIngestMetrics metrics,
                                  ObjectProvider<Tracer> tracerProvider) {
        this(mqProvider, persister, objectMapper, metrics,
                tracerProvider.getIfAvailable(() -> Tracer.NOOP), CONSUMER_GROUP);
    }

    BehaviorIngestConsumer(MqProvider mqProvider,
                           BehaviorEventPersister persister,
                           ObjectMapper objectMapper) {
        this(mqProvider, persister, objectMapper, BehaviorIngestMetrics.noop(), Tracer.NOOP, CONSUMER_GROUP);
    }

    BehaviorIngestConsumer(MqProvider mqProvider,
                           BehaviorEventPersister persister,
                           ObjectMapper objectMapper,
                           String group) {
        this(mqProvider, persister, objectMapper, BehaviorIngestMetrics.noop(), Tracer.NOOP, group);
    }

    BehaviorIngestConsumer(MqProvider mqProvider,
                           BehaviorEventPersister persister,
                           ObjectMapper objectMapper,
                           BehaviorIngestMetrics metrics,
                           Tracer tracer,
                           String group) {
        this.mqProvider = mqProvider;
        this.persister = persister;
        this.objectMapper = objectMapper;
        this.metrics = metrics;
        this.tracer = tracer;
        this.group = group;
    }

    @PostConstruct
    public void subscribe() {
        if (!runtime.evaluate(MESSAGE_CONSUMER, REGISTER).allowed()) return;
        mqProvider.subscribe(BehaviorIngestPublisher.TOPIC_EVENTS, group, this::onMessage);
        metrics.recordConsumerLag(BehaviorIngestPublisher.TOPIC_EVENTS, group, 0);
        log.info("Behavior ingest consumer subscribed: topic={}, group={}",
                BehaviorIngestPublisher.TOPIC_EVENTS, group);
    }

    void onMessage(String topic, String body, Map<String, String> headers) {
        try (var delivery = runtime.begin(MESSAGE_CONSUMER)
                .orElseThrow(() -> new IllegalStateException("Ingest consumer not accepting messages"))) {
            deliver(topic, body, headers);
        }
    }

    private void deliver(String topic, String body, Map<String, String> headers) {
        Span consumerSpan = startConsumerSpan(topic, headers);
        try (Tracer.SpanInScope ignored = tracer.withSpan(consumerSpan)) {
            BehaviorIngestEnvelope env;
            try {
                env = objectMapper.readValue(body, BehaviorIngestEnvelope.class);
            } catch (JsonProcessingException e) {
                consumerSpan.error(e);
                log.error("Dropping unparseable behavior ingest envelope: {}", e.getMessage());
                metrics.recordConsumerLag(topic, group, 0);
                return;
            }
            backfillTraceparent(env, headers);
            persister.persistBatch(env);
            metrics.recordConsumerLag(topic, group, 0);
        } catch (RuntimeException e) {
            consumerSpan.error(e);
            throw e;
        } finally {
            consumerSpan.end();
        }
    }

    private Span startConsumerSpan(String topic, Map<String, String> headers) {
        Span.Builder builder = tracer.spanBuilder()
                .name("behavior.ingest.consume")
                .kind(Span.Kind.CONSUMER)
                .tag("messaging.system", "aura-mq")
                .tag("messaging.destination.name", topic)
                .tag("messaging.consumer.group.name", group);
        W3cTraceparent.TraceIds parent = headers == null
                ? null
                : W3cTraceparent.parse(headers.get(W3cTraceparent.HEADER));
        if (parent != null) {
            builder.setParent(tracer.traceContextBuilder()
                    .traceId(parent.traceId())
                    .spanId(parent.spanId())
                    .sampled(parent.sampled())
                    .build());
        }
        return builder.start();
    }

    private void backfillTraceparent(BehaviorIngestEnvelope env, Map<String, String> headers) {
        if (env == null || env.events() == null || headers == null) {
            return;
        }
        W3cTraceparent.TraceIds ids = W3cTraceparent.parse(headers.get(W3cTraceparent.HEADER));
        if (ids == null) {
            return;
        }
        for (var event : env.events()) {
            if (event == null) {
                continue;
            }
            if (event.getTraceId() == null || event.getTraceId().isBlank()) {
                event.setTraceId(ids.traceId());
            }
            if (event.getSourceSpanId() == null || event.getSourceSpanId().isBlank()) {
                event.setSourceSpanId(ids.spanId());
            }
        }
    }
}
