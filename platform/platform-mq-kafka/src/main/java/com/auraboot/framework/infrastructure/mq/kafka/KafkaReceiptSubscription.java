package com.auraboot.framework.infrastructure.mq.kafka;

import com.auraboot.framework.infrastructure.mq.MqProvider;
import com.auraboot.framework.integration.ReliableMessageIngress;
import org.apache.kafka.clients.consumer.ConsumerRecord;

import java.time.Duration;
import java.util.Objects;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;

/** Explicit registration only. Pause stops polling and lets an in-flight receipt finish.
 * A pause before offset commit intentionally allows replay on the next start. */
public final class KafkaReceiptSubscription {
    static final String PREFIX = "auraboot.receipt.v1.";
    private final KafkaMqProvider provider;
    private final ReliableMessageIngress ingress;
    private final String topic;
    private final String group;
    private CompletableFuture<Void> completion = CompletableFuture.completedFuture(null);
    private boolean paused = true;
    private boolean stopped;

    /** Preflight before constructing a provider that opens network connections. */
    public static void requireSupported(Class<? extends MqProvider> type) {
        if (type != KafkaMqProvider.class)
            throw new IllegalArgumentException("Receipt mode requires the verified Kafka provider");
    }

    public static KafkaReceiptSubscription register(MqProvider provider, ReliableMessageIngress ingress) {
        requireSupported(provider == null ? null : provider.getClass());
        return new KafkaReceiptSubscription((KafkaMqProvider) provider, Objects.requireNonNull(ingress));
    }

    private KafkaReceiptSubscription(KafkaMqProvider provider, ReliableMessageIngress ingress) {
        this.provider = provider;
        this.ingress = ingress;
        var binding = ingress.binding();
        topic = binding.topic();
        group = PREFIX + binding.tenant() + "." + binding.feed();
    }

    public String groupId() { return group; }

    public synchronized CompletionStage<Void> start() {
        if (stopped || !paused || !completion.isDone()) throw new IllegalStateException("Subscription not drained");
        completion = provider.startReceipt(this, topic).toCompletableFuture();
        paused = false;
        return completion.minimalCompletionStage();
    }

    void handle(ConsumerRecord<String,String> record) throws Exception {
        ingress.receive(record.topic(), record.key(), record.value(), record.partition(), record.offset());
    }

    public synchronized void pause() {
        if (!paused && !completion.isDone()) provider.unsubscribe(topic, group, this);
        paused = true;
    }

    public synchronized void drain(Duration timeout) throws InterruptedException, ExecutionException, TimeoutException {
        if (!paused) throw new IllegalStateException("Pause before draining");
        completion.get(timeout.toNanos(), TimeUnit.NANOSECONDS);
    }

    public synchronized void stop(Duration timeout) throws InterruptedException, ExecutionException, TimeoutException {
        stopped = true;
        pause();
        drain(timeout);
    }
}
