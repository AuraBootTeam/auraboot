package com.auraboot.framework.datasync;

import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.autoconfigure.condition.ConditionalOnExpression;
import org.springframework.data.redis.connection.Message;
import org.springframework.data.redis.connection.MessageListener;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

import java.util.Set;
import java.util.UUID;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;

/** A subscription POST can land on a different node from the long-lived GET. */
@Component
@ConditionalOnExpression("!'${spring.data.redis.host:}'.isEmpty()")
@RequiredArgsConstructor
@Slf4j
final class DataSyncBindingRelay implements MessageListener {
    static final String CHANNEL = "aura:data-sync:bind:v1";
    @com.fasterxml.jackson.annotation.JsonInclude(com.fasterxml.jackson.annotation.JsonInclude.Include.ALWAYS)
    private record Binding(boolean applied, UUID request, Long id, Long tenant, Long user, Set<String> codes, long expires) {}
    private final DataSyncSseRegistry registry;
    private final StringRedisTemplate redis;
    private final ObjectMapper mapper;
    private final Semaphore capacity = new Semaphore(128);
    private final ConcurrentHashMap<UUID,CompletableFuture<Boolean>> waiting = new ConcurrentHashMap<>();

    static boolean valid(Set<String> codes) {
        return codes != null && codes.size() <= 256
                && codes.stream().allMatch(code -> code != null && !code.isBlank() && code.length() <= 256);
    }

    CompletableFuture<Boolean> forward(Long id, Long tenant, Long user, Set<String> codes) {
        if (!capacity.tryAcquire()) return CompletableFuture.completedFuture(false);
        UUID request = UUID.randomUUID();
        var ack = new CompletableFuture<Boolean>();
        waiting.put(request,ack);
        ack.completeOnTimeout(false,2,TimeUnit.SECONDS).whenComplete((ok,failure) -> {
            if (waiting.remove(request,ack)) capacity.release();
        });
        try {
            var signal = new Binding(false,request,id,tenant,user,codes,System.currentTimeMillis()+2000);
            Long count = redis.convertAndSend(CHANNEL,mapper.writeValueAsString(signal));
            if (count == null || count == 0) ack.complete(false);
        } catch (Exception unavailable) {
            ack.complete(false);
        }
        return ack;
    }

    @Override public void onMessage(Message message, byte[] pattern) {
        try {
            Binding binding = mapper.readValue(message.getBody(),Binding.class);
            if (binding.request() == null || binding.expires() < System.currentTimeMillis()) return;
            if (binding.applied()) {
                var ack = waiting.get(binding.request());
                if (ack != null) ack.complete(true);
            } else if (valid(binding.codes()) && registry.bind(binding.id(),binding.tenant(),binding.user(),binding.codes())) {
                redis.convertAndSend(CHANNEL,mapper.writeValueAsString(
                        new Binding(true,binding.request(),null,null,null,null,binding.expires())));
            }
        } catch (Exception failure) {
            log.warn("Data sync binding unavailable ({})",failure.getClass().getSimpleName());
        }
    }
}
