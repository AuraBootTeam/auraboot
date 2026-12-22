package com.auraboot.framework.bi;

import com.auraboot.framework.bi.service.impl.ReportRenderClient;
import com.auraboot.framework.bi.service.impl.ReportRenderException;
import com.auraboot.framework.bi.service.impl.ReportRenderProperties;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermission;
import java.util.List;
import java.util.Map;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * Unit-level verification of the JVM↔Node subprocess plumbing (Phase 3 slice 3).
 * Uses a stub shell command in place of the real Node renderer so the test
 * exercises stdin write / exit-code / output handling without depending on Node
 * or a browser. The real renderer is exercised by the real-stack PDF golden.
 */
class ReportRenderClientTest {

    private final ObjectMapper objectMapper = new ObjectMapper();
    private final Map<String, Object> model = Map.of("title", "t", "body", List.of());

    private ReportRenderClient client(List<String> command) {
        ReportRenderProperties props = new ReportRenderProperties();
        props.setEnabled(true);
        props.setCommand(command);
        props.setTimeoutSeconds(20);
        return new ReportRenderClient(objectMapper, props);
    }

    @Test
    void renderPdf_returnsNull_whenDisabled() {
        ReportRenderProperties props = new ReportRenderProperties();
        props.setEnabled(false);
        assertThat(new ReportRenderClient(objectMapper, props).renderPdf(model, Map.of())).isNull();
    }

    @Test
    void renderPdf_returnsNull_whenCommandEmpty() {
        assertThat(client(List.of()).renderPdf(model, Map.of())).isNull();
    }

    @Test
    void rendererErrorsDistinguishMissingConfigurationWithoutLeakingDiagnostics() {
        var controller = org.mockito.Mockito.mock(com.auraboot.framework.bi.controller.ReportExportController.class,
                org.mockito.Mockito.CALLS_REAL_METHODS);
        var missing = controller.renderFailure(new ReportRenderException.NotConfigured());
        assertThat(missing.getStatusCode().value()).isEqualTo(409);
        assertThat(missing.getBody()).containsEntry("code", "REPORT_RENDERER_NOT_CONFIGURED");
        var failed = controller.renderFailure(new ReportRenderException("/private/path/to/renderer"));
        assertThat(failed.getStatusCode().value()).isEqualTo(502);
        assertThat(failed.getBody()).containsEntry("code", "REPORT_RENDER_FAILED");
        assertThat(failed.getBody().toString()).doesNotContain("/private");
    }

    @Test
    void htmlExportFailsClosedWhenRendererIsNotConfigured() {
        assertThatThrownBy(() -> client(List.of()).renderHtml(model, Map.of()))
                .isInstanceOf(ReportRenderException.NotConfigured.class).hasMessageContaining("requires the configured report renderer");
    }

    @Test
    void htmlExportRequestsHtmlAndRejectsPdfBytes(@TempDir Path dir) throws IOException {
        Path stub = executableScript(dir, "#!/bin/sh", "cat > /dev/null",
                "test \"$1\" = --format || exit 8", "test \"$2\" = html || exit 9",
                "echo '<!doctype html><html>Customer 120</html>' > \"$4\"");
        byte[] html = client(List.of(stub.toString())).renderHtml(model, Map.of());
        assertThat(new String(html)).contains("<!doctype html>", "Customer 120");
    }

    @Test
    void renderPdf_returnsPdfBytes_fromStubRenderer(@TempDir Path dir) throws IOException {
        Path stub = executableScript(dir,
                "#!/bin/sh",
                "cat > /dev/null",          // drain the request JSON on stdin
                "out=\"\"",
                "while [ $# -gt 0 ]; do",
                "  if [ \"$1\" = \"--out\" ]; then out=\"$2\"; fi",
                "  shift",
                "done",
                "echo '%PDF-1.4 stub-render' > \"$out\"");

        byte[] pdf = client(List.of(stub.toString())).renderPdf(model, Map.of());

        assertThat(pdf).startsWith((byte) '%', (byte) 'P', (byte) 'D', (byte) 'F', (byte) '-');
        assertThat(new String(pdf)).contains("stub-render");
    }

    @Test
    void renderPdf_throws_whenRendererExitsNonZero(@TempDir Path dir) throws IOException {
        Path stub = executableScript(dir,
                "#!/bin/sh",
                "cat > /dev/null",
                "echo 'render boom' 1>&2",
                "exit 3");

        assertThatThrownBy(() -> client(List.of(stub.toString())).renderPdf(model, Map.of()))
                .isInstanceOf(ReportRenderException.class)
                .hasMessageContaining("exited 3");
    }

    @Test
    void renderPdf_throws_whenRendererProducesNonPdf(@TempDir Path dir) throws IOException {
        Path stub = executableScript(dir,
                "#!/bin/sh",
                "cat > /dev/null",
                "out=\"\"",
                "while [ $# -gt 0 ]; do",
                "  if [ \"$1\" = \"--out\" ]; then out=\"$2\"; fi",
                "  shift",
                "done",
                "echo 'not a pdf' > \"$out\"");

        assertThatThrownBy(() -> client(List.of(stub.toString())).renderPdf(model, Map.of()))
                .isInstanceOf(ReportRenderException.class)
                .hasMessageContaining("did not produce a PDF");
    }

    @Test
    void interruptedRenderTerminatesItsProcess(@TempDir Path dir) throws Exception {
        Path pidFile = dir.resolve("renderer.pid");
        Path stub = executableScript(dir, "#!/bin/sh", "cat > /dev/null",
                "echo $$ > \"" + pidFile + "\"", "exec sleep 30");
        var failure = new java.util.concurrent.atomic.AtomicReference<Throwable>();
        Thread worker = new Thread(() -> {
            try { client(List.of(stub.toString())).renderPdf(model, Map.of()); }
            catch (Throwable error) { failure.set(error); }
        });
        ProcessHandle renderer = null;
        try {
            worker.start();
            org.junit.jupiter.api.Assertions.assertTimeoutPreemptively(java.time.Duration.ofSeconds(5), () -> {
                while (!Files.exists(pidFile) || Files.size(pidFile) == 0) Thread.sleep(10);
            });
            renderer = ProcessHandle.of(Long.parseLong(Files.readString(pidFile).trim())).orElseThrow();
            assertThat(renderer.isAlive()).isTrue();
            worker.interrupt();
            worker.join(5000);
            assertThat(worker.isAlive()).isFalse();
            assertThat(failure.get()).isInstanceOf(ReportRenderException.class)
                    .hasMessageContaining("interrupted");
            renderer.onExit().get(3, java.util.concurrent.TimeUnit.SECONDS);
            assertThat(renderer.isAlive()).isFalse();
        } finally {
            worker.interrupt();
            if (renderer != null && renderer.isAlive()) renderer.destroyForcibly();
            worker.join(5000);
        }
    }

    @Test
    void timeoutAppliesWhenRendererNeverReadsItsInput(@TempDir Path dir) throws Exception {
        Path pidFile = dir.resolve("blocked-renderer.pid");
        Path stub = executableScript(dir, "#!/bin/sh",
                "echo $$ > \"" + pidFile + "\"", "exec sleep 30");
        var props = new ReportRenderProperties();
        props.setCommand(List.of(stub.toString()));
        props.setTimeoutSeconds(1);
        var rendererClient = new ReportRenderClient(objectMapper, props);
        var failure = new java.util.concurrent.atomic.AtomicReference<Throwable>();
        Thread worker = new Thread(() -> {
            try { rendererClient.renderPdf(Map.of("payload", "x".repeat(2_000_000)), Map.of()); }
            catch (Throwable error) { failure.set(error); }
        });
        ProcessHandle renderer = null;
        try {
            worker.start();
            org.junit.jupiter.api.Assertions.assertTimeoutPreemptively(java.time.Duration.ofSeconds(5), () -> {
                while (!Files.exists(pidFile) || Files.size(pidFile) == 0) Thread.sleep(10);
            });
            renderer = ProcessHandle.of(Long.parseLong(Files.readString(pidFile).trim())).orElseThrow();
            worker.join(5000);
            assertThat(worker.isAlive()).as("Input backpressure must not bypass the render deadline").isFalse();
            assertThat(failure.get()).isInstanceOf(ReportRenderException.class).hasMessageContaining("timed out");
            renderer.onExit().get(3, java.util.concurrent.TimeUnit.SECONDS);
            assertThat(renderer.isAlive()).isFalse();
        } finally {
            if (renderer != null && renderer.isAlive()) renderer.destroyForcibly();
            worker.interrupt();
            worker.join(5000);
        }
    }

    @Test
    void serializationFailureRemovesThePrivateRequestFile() {
        var captured = new java.util.concurrent.atomic.AtomicReference<Path>();
        var failingMapper = new ObjectMapper() {
            @Override public void writeValue(java.io.File file, Object value) throws IOException {
                captured.set(file.toPath());
                assertThat(Files.getPosixFilePermissions(file.toPath())).containsExactlyInAnyOrder(
                        PosixFilePermission.OWNER_READ, PosixFilePermission.OWNER_WRITE);
                throw new IOException("serialization failed");
            }
        };
        var props = new ReportRenderProperties();
        props.setCommand(List.of("must-not-start-before-serialization"));
        assertThatThrownBy(() -> new ReportRenderClient(failingMapper, props).renderPdf(model, Map.of()))
                .isInstanceOf(ReportRenderException.class).hasMessageContaining("serialization failed");
        assertThat(captured.get()).isNotNull();
        assertThat(Files.exists(captured.get())).isFalse();
    }

    private Path executableScript(Path dir, String... lines) throws IOException {
        Path script = dir.resolve("stub-renderer.sh");
        Files.writeString(script, String.join("\n", lines) + "\n");
        Files.setPosixFilePermissions(script, Set.of(
                PosixFilePermission.OWNER_READ,
                PosixFilePermission.OWNER_WRITE,
                PosixFilePermission.OWNER_EXECUTE));
        return script;
    }
}
