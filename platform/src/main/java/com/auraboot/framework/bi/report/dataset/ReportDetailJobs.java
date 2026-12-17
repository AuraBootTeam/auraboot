package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.dataset.DatasetValues.check;
import static com.auraboot.framework.bi.report.dataset.ReportSpool.*;

import com.auraboot.framework.application.tenant.MetaContext;
import com.fasterxml.jackson.databind.JsonNode;

import jakarta.annotation.PreDestroy;

import lombok.RequiredArgsConstructor;
import lombok.extern.slf4j.Slf4j;

import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Service;

import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.util.*;
import java.util.concurrent.*;
import java.util.function.Consumer;

@Slf4j
@Service
@RequiredArgsConstructor
public class ReportDetailJobs {
    private final ReportDetailSource source;
    private final ReportSpool spool;
    private final Set<Path> busy = ConcurrentHashMap.newKeySet();
    private final Set<Path> paused = ConcurrentHashMap.newKeySet();
    private final ThreadPoolExecutor workers =
            new ThreadPoolExecutor(
                    1,
                    2,
                    30,
                    TimeUnit.SECONDS,
                    new ArrayBlockingQueue<>(8),
                    Thread.ofPlatform().name("report-spool-", 0).factory());

    @PreDestroy
    void stop() {
        workers.shutdownNow();
    }

    @Scheduled(fixedDelay = 300000)
    void cleanup() throws IOException {
        spool.cleanup(busy);
    }

    public boolean enabled() {
        return spool.enabled() && source.allowed();
    }

    public Status submit(String pid, String dataset, Map<String, JsonNode> params)
            throws IOException {
        source.authorize();
        var loc = spool.location(UUID.randomUUID().toString().replace("-", ""));
        var status = new Status(loc.id(), "QUEUED", 0, 0, 0, System.currentTimeMillis() + TTL, 0);
        var manifest = new Manifest(source.bind(pid, dataset, params), status, List.of(), null);
        spool.save(loc, manifest);
        try {
            return schedule(loc, manifest);
        } catch (RejectedExecutionException full) {
            spool.remove(loc);
            throw full;
        }
    }

    public Status status(String id) throws IOException {
        source.authorize();
        var loc = spool.location(id);
        var s = spool.manifest(loc).status();
        if (!busy.contains(loc.path()) && Set.of("RUNNING", "QUEUED").contains(s.state()))
            return new Status(
                    id, "INTERRUPTED", s.rows(), s.parts(), s.bytes(), s.expiresAt(), s.reused());
        return s;
    }

    public Status pause(String id) throws IOException {
        var s = status(id);
        var loc = spool.location(id);
        check(
                busy.contains(loc.path()) && Set.of("RUNNING", "QUEUED").contains(s.state()),
                "NOT_RUNNING");
        paused.add(loc.path());
        return s;
    }

    public Status resume(String id) throws IOException {
        var s = status(id);
        check(Set.of("INTERRUPTED", "PAUSED", "FAILED").contains(s.state()), "NOT_RESUMABLE");
        var loc = spool.location(id);
        return schedule(loc, spool.manifest(loc));
    }

    public void delete(String id) throws IOException {
        var loc = spool.location(id);
        check(busy.add(loc.path()), "JOB_BUSY");
        try {
            spool.remove(loc);
        } finally {
            busy.remove(loc.path());
        }
    }

    private Status schedule(Location loc, Manifest previous) {
        var snapshot = MetaContext.snapshot();
        check(busy.add(loc.path()), "JOB_BUSY");
        try {
            workers.execute(() -> MetaContext.runWithSnapshot(snapshot, () -> run(loc, previous)));
            return previous.status();
        } catch (RejectedExecutionException ex) {
            busy.remove(loc.path());
            throw ex;
        }
    }

    private void run(Location loc, Manifest previous) {
        var writer = new Parts(loc, previous, false);
        try {
            writer.save("RUNNING", null);
            String authorization = source.stream(previous.request(), writer);
            writer.finish();
            writer.save("READY", authorization);
        } catch (RuntimeException | IOException failure) {
            boolean stop = paused.contains(loc.path()) || Thread.currentThread().isInterrupted();
            if (!stop)
                log.warn(
                        "Detail export {} stopped ({})",
                        loc.id(),
                        failure.getClass().getSimpleName());
            try {
                writer.save(stop ? "PAUSED" : "FAILED", null);
            } catch (IOException ex) {
                log.error("Unable to checkpoint report {}", loc.id(), ex);
            }
        } finally {
            paused.remove(loc.path());
            busy.remove(loc.path());
        }
    }

    public void download(String id, OutputStream output) throws IOException {
        var loc = spool.location(id);
        check(busy.add(loc.path()), "JOB_BUSY");
        try {
            var manifest = spool.manifest(loc);
            check("READY".equals(manifest.status().state()), "JOB_NOT_READY");
            // Re-execute the authorized projection, including row scope, before sending any bytes.
            var verify = new Parts(loc, manifest, true);
            String authorization = source.stream(manifest.request(), verify);
            verify.finish();
            check(authorization.equals(manifest.authorization()), "JOB_AUTHORIZATION");
            output.write('[');
            for (var part : manifest.chunks()) {
                if (part.number() > 0) output.write(',');
                output.write(spool.part(loc, part).getBytes(StandardCharsets.UTF_8));
            }
            output.write(']');
        } finally {
            busy.remove(loc.path());
        }
    }

    private final class Parts implements Consumer<String> {
        private final Location loc;
        private final Manifest prior;
        private final boolean verify;
        private final List<Part> committed;
        private final StringBuilder buffer = new StringBuilder();
        private int index;
        private long seen, bytes;

        Parts(Location loc, Manifest prior, boolean verify) {
            this.loc = loc;
            this.prior = prior;
            this.verify = verify;
            committed = new ArrayList<>(prior.chunks());
        }

        void save(String state, String authorization) throws IOException {
            var count = committed.isEmpty() ? 0 : committed.getLast().last();
            var status =
                    new Status(
                            loc.id(),
                            state,
                            count,
                            committed.size(),
                            Math.max(bytes, prior.status().bytes()),
                            prior.status().expiresAt(),
                            Math.min(index, prior.chunks().size()));
            spool.save(loc, new Manifest(prior.request(), status, committed, authorization));
        }

        @Override
        public void accept(String text) {
            check(text.length() <= 262144, "ROW_SIZE");
            if (!buffer.isEmpty()) buffer.append(',');
            buffer.append(text);
            seen++;
            if (seen % 10000 == 0 || buffer.length() >= 1024 * 1024) flush();
        }

        private void flush() {
            if (buffer.isEmpty()) return;
            check(
                    !Thread.currentThread().isInterrupted() && !paused.contains(loc.path()),
                    "PAUSED");
            check(prior.status().expiresAt() > System.currentTimeMillis(), "EXPIRED");
            var body = buffer.toString();
            bytes += body.getBytes(StandardCharsets.UTF_8).length;
            check(bytes <= 512L * 1024 * 1024 && index < 2048, "SPOOL_BUDGET");
            long first = index == 0 ? 1 : committed.get(index - 1).last() + 1;
            var part = new Part(index, first, seen, hash(body));
            try {
                if (index < prior.chunks().size()) {
                    check(
                            part.equals(prior.chunks().get(index))
                                    && spool.part(loc, part).equals(body),
                            "CHECKPOINT_CHANGED");
                } else {
                    check(!verify, "ARTIFACT_CHANGED");
                    spool.write(loc, "part-" + index, body);
                    committed.add(part);
                    save("RUNNING", null);
                }
                index++;
                buffer.setLength(0);
            } catch (IOException e) {
                throw new UncheckedIOException(e);
            }
        }

        void finish() {
            flush();
            check(index == committed.size(), "CHECKPOINT_TRUNCATED");
        }
    }
}
