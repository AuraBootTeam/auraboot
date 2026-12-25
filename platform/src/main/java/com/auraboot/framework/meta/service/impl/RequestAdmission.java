package com.auraboot.framework.meta.service.impl;

import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.function.Supplier;
import java.util.stream.Stream;
import org.springframework.dao.CannotAcquireLockException;
import org.springframework.transaction.support.TransactionSynchronizationManager;

/** Bounded local scheduling hint only. Untrusted payloads never establish ownership or authorization. */
final class RequestAdmission {
    private final Map<String, List<String>> fields = new HashMap<>();
    private final Semaphore[] lanes;
    private final int waitMillis;

    RequestAdmission(String spec, int waitMillis) {
        if (waitMillis < 1 || waitMillis > 2000) throw new IllegalArgumentException("Invalid admission wait");
        this.waitMillis = waitMillis;
        if (!spec.isBlank()) {
            for (String entry : spec.split(",", -1)) {
                String[] pair = entry.trim().split("=", -1);
                if (pair.length != 2 || pair[0].isBlank() || !pair[1].matches("[A-Za-z0-9_]+(\\|[A-Za-z0-9_]+)*")
                        || fields.putIfAbsent(pair[0], List.of(pair[1].split("\\|"))) != null) {
                    throw new IllegalArgumentException("Expected unique command=field|fallback entries");
                }
            }
        }
        lanes = Stream.generate(() -> new Semaphore(1, true)).limit(fields.isEmpty() ? 0 : 1024)
                .toArray(Semaphore[]::new);
    }

    boolean enabled(String command) { return fields.containsKey(command); }

    <T> T call(String command, Long tenant, Map<String, Object> payload, Supplier<T> action) {
        if (tenant == null || payload == null || !enabled(command)
                || TransactionSynchronizationManager.isActualTransactionActive()) return action.get();
        for (String field : fields.get(command)) {
            if (!(payload.get(field) instanceof String raw) || raw.isBlank()) continue;
            Semaphore lane = lanes[Math.floorMod(Objects.hash(tenant, raw.trim()), lanes.length)];
            try {
                // On saturation, rely on the normal transactional guards without touching another permit.
                if (!lane.tryAcquire(waitMillis, TimeUnit.MILLISECONDS)) return action.get();
            } catch (InterruptedException ex) {
                Thread.currentThread().interrupt();
                throw new CannotAcquireLockException("Interrupted before request transaction", ex);
            }
            try {
                return action.get();
            } finally {
                lane.release();
            }
        }
        return action.get();
    }
}
