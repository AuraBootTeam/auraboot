package com.auraboot.framework.im.pubsub;

import com.auraboot.framework.im.websocket.ImSessionRegistry;
import com.fasterxml.jackson.databind.ObjectMapper;
import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.data.redis.connection.Message;
import org.springframework.data.redis.connection.MessageListener;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.stereotype.Component;

import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;

/** Live hints only. A missing response must never suppress a device notification. */
@Component
@ConditionalOnProperty(prefix = "auraboot.im", name = "broadcaster", havingValue = "redis")
@RequiredArgsConstructor
@Slf4j
public class ImPresenceProbe implements MessageListener {
    static final String REQUEST = "im:presence:v1:query";
    private static final String REPLY = "im:presence:v1:reply:";
    private static final int BATCH = 256;
    private final UUID node = UUID.randomUUID();
    private final ImSessionRegistry sessions;
    private final StringRedisTemplate redis;
    private final ObjectMapper mapper;
    private final Semaphore limit = new Semaphore(64);
    // A stalled publish may outlive its caller. Cap these independently of the reply waiters.
    private final Semaphore publishers = new Semaphore(16);
    private final ConcurrentHashMap<UUID, Pending> pending = new ConcurrentHashMap<>();

    private record Frame(UUID origin, UUID request, long tenant, List<Long> users) {}
    private record Pending(long tenant, Set<Long> candidates, Set<Long> online, CountDownLatch complete) {}

    String replyChannel() {
        return REPLY + node;
    }

    public Set<Long> online(long tenant, List<Long> users) {
        if (users.isEmpty() || tenant <= 0 || !limit.tryAcquire()) return Set.of();
        UUID request = UUID.randomUUID();
        try {
            long deadline = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(100);
            var recipients = List.copyOf(users);
            var state = new Pending(tenant, Set.copyOf(recipients), ConcurrentHashMap.newKeySet(), new CountDownLatch(1));
            pending.put(request, state);
            if (!publishers.tryAcquire()) return Set.of();
            try {
                Thread.startVirtualThread(() -> publish(request, state, recipients, deadline));
            } catch (RuntimeException | Error failed) {
                publishers.release();
                throw failed;
            }
            state.complete.await(Math.max(0, deadline - System.nanoTime()), TimeUnit.NANOSECONDS);
            return Set.copyOf(state.online);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
        } catch (Exception unavailable) {
            log.warn("IM presence unavailable ({})", unavailable.getClass().getSimpleName());
        } finally {
            pending.remove(request);
            limit.release();
        }
        return Set.of();
    }

    private void publish(UUID request, Pending state, List<Long> users, long deadline) {
        try {
            for (int start = 0; start < users.size(); start += BATCH) {
                if (System.nanoTime() >= deadline || !pending.containsKey(request)) return;
                var batch = users.subList(start, Math.min(start + BATCH, users.size()));
                redis.convertAndSend(REQUEST, mapper.writeValueAsString(new Frame(node, request, state.tenant, batch)));
            }
        } catch (Exception unavailable) {
            state.complete.countDown();
            log.warn("IM presence publish failed ({})", unavailable.getClass().getSimpleName());
        } finally {
            publishers.release();
        }
    }

    @Override
    public void onMessage(Message message, byte[] pattern) {
        try {
            if (message.getBody().length > 8192) return;
            Frame frame = mapper.readValue(message.getBody(), Frame.class);
            if (frame.origin == null || frame.request == null || frame.tenant <= 0 || frame.users == null
                    || frame.users.isEmpty() || frame.users.size() > BATCH || frame.users.contains(null)) return;
            String channel = new String(message.getChannel(), StandardCharsets.UTF_8);
            if (REQUEST.equals(channel)) {
                if (node.equals(frame.origin)) return;
                var local = frame.users.stream().filter(id -> sessions.isOnline(frame.tenant, id)).toList();
                if (!local.isEmpty()) {
                    redis.convertAndSend(REPLY + frame.origin, mapper.writeValueAsString(
                            new Frame(frame.origin, frame.request, frame.tenant, local)));
                }
            } else if (replyChannel().equals(channel) && node.equals(frame.origin)) {
                Pending state = pending.get(frame.request);
                if (state == null || state.tenant != frame.tenant || !state.candidates.containsAll(frame.users)) return;
                state.online.addAll(frame.users);
                if (state.online.size() == state.candidates.size()) state.complete.countDown();
            }
        } catch (Exception unavailable) {
            log.warn("IM presence frame unavailable ({})", unavailable.getClass().getSimpleName());
        }
    }
}
