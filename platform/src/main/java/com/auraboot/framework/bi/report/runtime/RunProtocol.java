package com.auraboot.framework.bi.report.runtime;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.bi.report.layout.PaperLayout;
import com.fasterxml.jackson.databind.JsonNode;

import io.swagger.v3.oas.annotations.media.Schema;

import org.springframework.scheduling.support.CronExpression;

import java.nio.charset.StandardCharsets;
import java.security.*;
import java.time.*;
import java.util.*;

public final class RunProtocol {
    private RunProtocol() {}

    public record Command(
            String pid,
            int revision,
            Map<String, JsonNode> parameters,
            PaperLayout.Options options,
            Integer publication) {}

    public record Schedule(
            Command input,
            String format,
            String zone,
            String cron,
            Instant firstAt,
            boolean weekdaysOnly,
            List<LocalDate> holidays,
            List<UUID> upstreams,
            boolean catchUp,
            String channel,
            String department,
            Policy policy) {}

    public record Policy(
            List<LocalDate> workdays, Integer keep, String cell, String rule, String limit) {}

    public record Envelope(
            MetaContext.Snapshot actor,
            Command input,
            String format,
            Map<String, List<String>> codes,
            String sourceStamp,
            Policy policy) {
        Envelope(
                MetaContext.Snapshot actor,
                Command input,
                String format,
                Map<String, List<String>> codes,
                String sourceStamp) {
            this(actor, input, format, codes, sourceStamp, null);
        }

        Envelope withPolicy(Policy p) {
            return new Envelope(actor, input, format, codes, sourceStamp, p);
        }
    }

    public record Ticket(long tenant, UUID id) {}

    public record Lease(Ticket job, UUID run, String format, int fence, boolean subscription, boolean manual) {}

    public record Seal(PaperLayout.Plan plan, List<String> formats, String analysisHash, ReaderProjection exploration,
                       com.auraboot.framework.bi.report.dataset.InstanceLineage.InstanceSnapshot instances, boolean noData) {}

    @Schema(name = "RunProtocolView")
    public record View(
            UUID runId,
            UUID jobId,
            String pid,
            int revision,
            String state,
            String stage,
            String format,
            int attempts,
            String error,
            Instant createdAt,
            Instant sealedAt,
            Instant expiresAt,
            String digest,
            Integer pages,
            Long bytes,
            String checksum,
            UUID subscriptionId,
            Instant scheduledAt,
            Instant deliveredAt,
            boolean revoked, Long queueMs, Long processingMs) {}

    public record Subscription(
            UUID id,
            String pid,
            int revision,
            String format,
            String zone,
            String cron,
            Instant nextAt,
            boolean paused,
            boolean weekdaysOnly,
            List<String> holidays,
            List<UUID> upstreams,
            boolean catchUp,
            boolean waiting,
            String channel,
            String department) {}

    public record File(String format, byte[] bytes, DownloadTiming timing, String filename) {}

    public record DownloadTiming(long authorize, long connection, long query, long verify, long recheck) {
        static DownloadTiming measure(long start, long checked, long acquired, long read, long verified, long end) {
            return new DownloadTiming((checked-start)/1000, (acquired-checked)/1000,
                    (read-acquired)/1000, (verified-read)/1000, (end-verified)/1000);
        }

        public String header() {
            return String.format(
                    Locale.ROOT,
                    "authorize;dur=%.3f, connection;dur=%.3f, query;dur=%.3f, verify;dur=%.3f,"
                        + " recheck;dur=%.3f",
                    authorize / 1000d,
                    connection / 1000d,
                    query / 1000d,
                    verify / 1000d,
                    recheck / 1000d);
        }
    }

    public static final class Problem extends RuntimeException {
        public final int status;

        public Problem(int status, String code) {
            super(code);
            this.status = status;
        }
    }

    public static void require(boolean valid, int status, String code) {
        if (!valid) throw new Problem(status, code);
    }

    static String key(String key) {
        require(key != null && key.matches("[a-zA-Z0-9_-]{1,100}"), 422, "REQUEST_KEY");
        return key;
    }

    static String format(String format) {
        require("pdf".equals(format) || "xlsx".equals(format), 422, "FORMAT");
        return format;
    }

    static Instant calendar(
            String cron,
            String zone,
            Instant after,
            boolean weekdays,
            Collection<LocalDate> holidays) {
        return calendar(cron, zone, after, weekdays, holidays, null);
    }

    static Instant calendar(
            String cron,
            String zone,
            Instant after,
            boolean weekdays,
            Collection<LocalDate> holidays,
            Policy policy) {
        var work =
                policy == null || policy.workdays() == null
                        ? List.<LocalDate>of()
                        : policy.workdays();
        require(
                work.size() <= 366
                        && work.stream().noneMatch(Objects::isNull)
                        && holidays != null
                        && Collections.disjoint(work, holidays),
                422,
                "WORKDAYS");
        require(
                holidays != null
                        && holidays.size() <= 366
                        && holidays.stream().noneMatch(Objects::isNull),
                422,
                "HOLIDAYS");
        var time = next(cron, zone, after);
        if (time == null) return null;
        var tz = ZoneId.of(zone);
        for (int i = 0; i < 740; i++) {
            var day = time.atZone(tz).toLocalDate();
            if (time.isAfter(after.plus(Duration.ofDays(730)))) break;
            if ((!weekdays || work.contains(day) || day.getDayOfWeek().getValue() <= 5)
                    && !holidays.contains(day)) return time;
            time = next(cron, zone, day.plusDays(1).atStartOfDay(tz).toInstant().minusSeconds(1));
        }
        throw new Problem(422, "NO_BUSINESS_DATE");
    }

    static Instant next(String cron, String zone, Instant after) {
        try {
            var tz = ZoneId.of(zone);
            if (cron == null) return null;
            require(cron.length() <= 100 && cron.startsWith("0 "), 422, "CRON");
            var time = CronExpression.parse(cron).next(after.atZone(tz));
            require(time != null, 422, "CRON");
            return time.toInstant();
        } catch (IllegalArgumentException | DateTimeException | NullPointerException e) {
            throw new Problem(422, "SCHEDULE_TIME");
        }
    }

    static String hash(String value) {
        return hash(value.getBytes(StandardCharsets.UTF_8));
    }

    static String hash(byte[] value) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(value));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    static long env(MetaContext.Snapshot s) {
        return s.envId() == null ? 0 : s.envId();
    }

    static MetaContext.Snapshot actor() {
        var a = MetaContext.snapshot();
        require(
                a != null
                        && a.tenantId() != null
                        && a.memberId() != null
                        && a.userId() != null
                        && (a.sessionContext() == null || !a.sessionContext().impersonation()),
                403,
                "IDENTITY");
        return a;
    }
}
