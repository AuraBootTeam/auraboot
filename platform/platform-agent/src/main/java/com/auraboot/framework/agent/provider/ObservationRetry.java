package com.auraboot.framework.agent.provider;

import java.sql.SQLException;
import java.util.concurrent.ThreadLocalRandom;

/** Use only after leaving the failed transaction. Never replay a business command. */
public final class ObservationRetry {
    private ObservationRetry() {}

    public static boolean backoff(int attempt) {
        if (attempt >= 5 || Thread.currentThread().isInterrupted()) return false;
        long delay = 50L << (attempt - 1);
        try {
            Thread.sleep(ThreadLocalRandom.current().nextLong(delay, delay * 2));
            return true;
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            return false;
        }
    }

    public static boolean aborted(Throwable failure) {
        for (Throwable cause = failure; cause != null; cause = cause.getCause()) {
            if (cause instanceof SQLException sql && "40001".equals(sql.getSQLState())) return true;
        }
        return false;
    }
}
