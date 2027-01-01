package com.auraboot.framework.infrastructure.mq.redis;

import lombok.extern.slf4j.Slf4j;
import org.springframework.data.redis.connection.stream.Consumer;
import org.springframework.data.redis.connection.stream.ReadOffset;
import org.springframework.data.redis.connection.stream.StreamOffset;
import org.springframework.data.redis.connection.stream.StreamReadOptions;
import org.springframework.data.redis.core.StringRedisTemplate;
import org.springframework.data.redis.core.script.DefaultRedisScript;

import java.time.Duration;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/** One serial consumer. Delivery is at least once, so the handler must tolerate replay. */
@Slf4j
public final class RedisStreamSubscription implements AutoCloseable {
    private static final DefaultRedisScript<Long> CREATE = new DefaultRedisScript<>("""
            local result = redis.pcall('XGROUP','CREATE',KEYS[1],ARGV[1],'0','MKSTREAM')
            if result.err and not string.find(result.err,'BUSYGROUP',1,true) then return result end
            return 1
            """, Long.class);

    // One bounded pending page per turn, then give fresh messages a turn too.
    // XPENDING has inclusive bounds. Skip the last scanned ID even if it is still pending.
    private static final DefaultRedisScript<List> CLAIM = new DefaultRedisScript<>("""
            local page = redis.call('XPENDING',KEYS[1],ARGV[1],ARGV[4],'+',33)
            local cursor = '-'
            for _,p in ipairs(page) do
              cursor = p[1]
              if cursor ~= ARGV[4] and p[3] >= tonumber(ARGV[3]) then
                local rows = redis.call('XCLAIM',KEYS[1],ARGV[1],ARGV[2],ARGV[3],cursor)
                if #rows > 0 then return {cursor,rows[1][2]} end
              end
            end
            if #page < 33 then cursor = '-' end
            return {cursor}
            """, List.class);

    // XACK alone has no owner condition. Check and mutate atomically for both renewal and completion.
    private static final DefaultRedisScript<Long> OWNED = new DefaultRedisScript<>("""
            local row = redis.call('XPENDING',KEYS[1],ARGV[1],ARGV[3],ARGV[3],1)
            if #row ~= 1 or row[1][2] ~= ARGV[2] then return 0 end
            if ARGV[4] == 'ack' then return redis.call('XACK',KEYS[1],ARGV[1],ARGV[3]) end
            return #redis.call('XCLAIM',KEYS[1],ARGV[1],ARGV[2],0,ARGV[3],'IDLE',0,'JUSTID')
            """, Long.class);

    private final StringRedisTemplate redis;
    private final String stream;
    private final String group;
    private final String name = "aura-" + UUID.randomUUID();
    private final long idleMillis;
    private final java.util.function.BiConsumer<String,Map<String,String>> handler;
    private final boolean recoverPending;
    private final AtomicBoolean closed = new AtomicBoolean();
    private final ScheduledThreadPoolExecutor renewals = new ScheduledThreadPoolExecutor(1,
            Thread.ofPlatform().daemon().name("redis-stream-renew").factory());
    private final Thread reader;
    private String cursor = "-";

    public RedisStreamSubscription(StringRedisTemplate redis, String stream, String group, Duration idle,
                                   java.util.function.Consumer<Map<String,String>> handler) {
        this(redis,stream,group,idle,true,adapt(handler));
    }

    private static java.util.function.BiConsumer<String,Map<String,String>> adapt(
            java.util.function.Consumer<Map<String,String>> handler) {
        Objects.requireNonNull(handler);
        return (id,fields) -> handler.accept(fields);
    }

    /** Disable historical claims until all consumers of an existing group support guarded ACK. */
    public RedisStreamSubscription(StringRedisTemplate redis, String stream, String group, Duration idle,
                                   boolean recoverPending, java.util.function.BiConsumer<String,Map<String,String>> handler) {
        this.recoverPending = recoverPending;
        this.redis = Objects.requireNonNull(redis);
        this.stream = Objects.requireNonNull(stream);
        this.group = Objects.requireNonNull(group);
        this.handler = Objects.requireNonNull(handler);
        idleMillis = idle.toMillis();
        if (idleMillis < 300) throw new IllegalArgumentException("Claim idle time too short");
        renewals.setRemoveOnCancelPolicy(true);
        reader = Thread.ofPlatform().daemon().name("redis-stream-reader").unstarted(this::run);
        ensureGroup();
        reader.start();
    }

    private void ensureGroup() {
        if (!Long.valueOf(1).equals(redis.execute(CREATE, List.of(stream), group))) {
            throw new IllegalStateException("Redis group unavailable");
        }
    }

    private void run() {
        var member = Consumer.from(group, name);
        var offset = StreamOffset.create(stream, ReadOffset.lastConsumed());
        var poll = StreamReadOptions.empty().count(1);
        var wait = poll.block(Duration.ofMillis(Math.min(1000, idleMillis / 2)));
        boolean reconnect = false;
        while (!closed.get()) {
            try {
                if (reconnect) {
                    ensureGroup();
                    reconnect = false;
                }
                List<?> page = !recoverPending ? List.of("-") : Objects.requireNonNull(redis.execute(CLAIM, List.of(stream), group, name,
                        Long.toString(idleMillis), cursor));
                cursor = (String) page.getFirst();
                if (page.size() == 2) {
                    var values = (List<?>) page.get(1);
                    var fields = new HashMap<String,String>();
                    for (int i = 0; i < values.size(); i += 2) {
                        fields.put((String) values.get(i), (String) values.get(i + 1));
                    }
                    deliver(cursor, fields);
                }
                if (closed.get()) return;
                var rows = redis.<String,String>opsForStream().read(member, "-".equals(cursor) ? wait : poll, offset);
                if (rows != null) {
                    for (var row : rows) deliver(row.getId().getValue(), row.getValue());
                }
            } catch (RuntimeException unavailable) {
                if (closed.get()) return;
                reconnect = true;
                log.warn("Stream read failed for group {} ({})", group, unavailable.getClass().getSimpleName());
                try {
                    Thread.sleep(1000);
                } catch (InterruptedException stopped) {
                    Thread.currentThread().interrupt();
                    return;
                }
            }
        }
    }

    private boolean owned(String id, String action) {
        return !closed.get() && Long.valueOf(1).equals(redis.execute(OWNED, List.of(stream), group, name, id, action));
    }

    private void deliver(String id, Map<String,String> fields) {
        if (!owned(id, "renew")) return;
        var lost = new AtomicBoolean();
        var heartbeat = renewals.scheduleWithFixedDelay(() -> {
            try {
                if (!lost.get() && !owned(id, "renew")) lost.set(true);
            } catch (RuntimeException unavailable) {
                lost.set(true);
            }
        }, idleMillis / 3, idleMillis / 3, TimeUnit.MILLISECONDS);
        try {
            handler.accept(id,fields);
            if (lost.get() || !owned(id, "ack")) {
                log.warn("Stream ownership lost for group {} record {}", group, id);
            }
        } catch (RuntimeException failed) {
            log.warn("Stream record pending for group {} record {} ({})", group, id, failed.getClass().getSimpleName());
        } finally {
            heartbeat.cancel(false);
        }
    }

    @Override
    public void close() {
        if (closed.compareAndSet(false, true)) {
            renewals.shutdownNow();
            reader.interrupt();
        }
    }
}
