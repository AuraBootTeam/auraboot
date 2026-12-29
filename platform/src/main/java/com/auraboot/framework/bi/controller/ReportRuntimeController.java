package com.auraboot.framework.bi.controller;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.*;
import static com.auraboot.framework.permission.constants.MetaPermission.*;

import com.auraboot.framework.bi.report.compiler.ResultLineage;
import com.auraboot.framework.bi.report.dataset.DatasetEngine;
import com.auraboot.framework.bi.report.dataset.RunDrill;
import com.auraboot.framework.bi.report.layout.PaperLayout;
import com.auraboot.framework.bi.report.runtime.*;
import com.auraboot.framework.bi.report.runtime.ReaderProjection;
import com.auraboot.framework.common.dto.ApiResponse;
import com.auraboot.framework.permission.annotation.RequirePermission;

import lombok.RequiredArgsConstructor;

import org.springframework.http.*;
import org.springframework.web.bind.annotation.*;

import java.util.*;

@RestController
@RequiredArgsConstructor
public class ReportRuntimeController {
    private final RunAnalysis analysis;
    private final RunLedger ledger;
    private final ReportStatistics statistics;
    private final ReportJobQueue queue;

    @GetMapping("/api/report-operations/jobs")
    @RequirePermission(REPORT_DEFINITION_MANAGE)
    public ResponseEntity<ApiResponse<List<ReportJobQueue.ActiveJob>>> queue() {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.success(queue.active()));
    }

    @PostMapping("/api/report-operations/jobs")
    @RequirePermission(REPORT_DEFINITION_MANAGE)
    public ApiResponse<List<ReportJobQueue.JobOutcome>> operate(
            @RequestBody ReportJobQueue.Batch request) {
        return ApiResponse.success(queue.apply(request));
    }


    // Cache only immutable metadata. The 10 MiB faces remain streamed resources.
    private record Face(org.springframework.core.io.ClassPathResource resource, String tag) {
        static Face load(String weight) {
            var resource = new org.springframework.core.io.ClassPathResource(
                    "fonts/report/NotoSansSC-" + weight + ".ttf");
            try (var input = resource.getInputStream()) {
                var digest = java.security.MessageDigest.getInstance("SHA-256");
                var buffer = new byte[16384];
                for (int n; (n = input.read(buffer)) != -1; ) digest.update(buffer, 0, n);
                return new Face(resource, HexFormat.of().formatHex(digest.digest()));
            } catch (java.io.IOException | java.security.NoSuchAlgorithmException e) {
                throw new IllegalStateException("Cannot identify report font " + weight, e);
            }
        }
    }

    private static final Map<Integer, Face> FACES = new java.util.concurrent.ConcurrentHashMap<>();

    @GetMapping(value = "/api/report-runs/fonts/{weight:400|700}", produces = "font/ttf")
    @RequirePermission(REPORT_DEFINITION_VIEW)
    public ResponseEntity<org.springframework.core.io.Resource> font(@PathVariable int weight) {
        var face = FACES.computeIfAbsent(weight, w -> Face.load(w == 700 ? "Bold" : "Regular"));
        return ResponseEntity.ok()
                .cacheControl(CacheControl.maxAge(java.time.Duration.ofDays(7)).cachePrivate())
                .eTag(face.tag())
                .body(face.resource());
    }

    @GetMapping("/api/report-runs/statistics")
    @RequirePermission(REPORT_DEFINITION_VIEW)
    public ResponseEntity<ApiResponse<Map<String, Object>>> statistics(@RequestParam String pid) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.success(statistics.runs(pid)));
    }

    @GetMapping("/api/report-operations")
    @RequirePermission(REPORT_DEFINITION_MANAGE)
    public ResponseEntity<ApiResponse<Map<String, Object>>> operations() {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.success(statistics.operations()));
    }

    @DeleteMapping("/api/report-operations/failures/{id}")
    @RequirePermission(REPORT_DEFINITION_MANAGE)
    public ApiResponse<Boolean> discardFailure(@PathVariable UUID id) {
        return ApiResponse.success(statistics.discardFailure(id));
    }

    private final ReportDispatch dispatch;

    @GetMapping("/api/report-schedules/runtime/delivery")
    @RequirePermission(REPORT_SCHEDULE_MANAGE)
    public ResponseEntity<ApiResponse<Map<String, Object>>> channels(@RequestParam String pid) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.success(dispatch.options(pid)));
    }

    private final ReportReview reviews;

    @GetMapping("/api/report-reviews/{pid}")
    @RequirePermission(REPORT_DEFINITION_MANAGE)
    public ResponseEntity<ApiResponse<Map<String, Object>>> reviewInfo(
            @PathVariable String pid,
            @RequestParam(required = false) Integer from,
            @RequestParam(required = false) Integer to) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.success(reviews.overview(pid, from, to)));
    }

    @PostMapping("/api/report-reviews/{pid}")
    @RequirePermission(REPORT_DEFINITION_MANAGE)
    public ResponseEntity<ApiResponse<UUID>> review(
            @PathVariable String pid, @RequestBody ReportReview.Action action) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.success(reviews.execute(pid, action)));
    }

    @PostMapping("/api/report-runs/{id}/analysis")
    @RequirePermission(REPORT_DEFINITION_VIEW)
    public ResponseEntity<ApiResponse<RunAnalysis.Output>> analyze(
            @PathVariable UUID id,
            @RequestBody com.auraboot.framework.bi.report.dataset.GridAnalysis.Query query) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.success(analysis.query(id, query)));
    }

    @PostMapping("/api/report-runs/{id}/analysis/export")
    @RequirePermission(REPORT_EXPORT_EXECUTE)
    public ResponseEntity<ApiResponse<com.auraboot.framework.bi.report.dataset.GridAnalysis.Result>>
            exportDetails(
                    @PathVariable UUID id,
                    @RequestBody com.auraboot.framework.bi.report.dataset.GridAnalysis.Query query) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.success(analysis.exportDetails(id, query)));
    }

    @GetMapping("/api/report-runs/{id}/lineage")
    @RequirePermission(REPORT_DEFINITION_VIEW)
    public ResponseEntity<ApiResponse<ResultLineage.LineageGraph>> runLineage(@PathVariable UUID id) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.success(analysis.lineage(id)));
    }

    @GetMapping("/api/report-runs/{id}/metrics")
    @RequirePermission(REPORT_DEFINITION_VIEW)
    public ResponseEntity<ApiResponse<java.util.List<RunDrill.RunMetric>>> runMetrics(
            @PathVariable UUID id) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.success(analysis.metrics(id)));
    }

    @PostMapping("/api/report-runs/{id}/metrics/drill")
    @RequirePermission(REPORT_DEFINITION_VIEW)
    public ResponseEntity<ApiResponse<RunDrill.RunDrillResult>> drillMetric(
            @PathVariable UUID id, @RequestBody RunDrill.RunDrillQuery query) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.success(analysis.drill(id, query)));
    }

    @GetMapping("/api/report-runs/{id}/charts")
    @RequirePermission(REPORT_DEFINITION_VIEW)
    public ResponseEntity<
                    ApiResponse<com.auraboot.framework.bi.report.dataset.ChartProjection.Board>>
            charts(@PathVariable UUID id) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.success(analysis.charts(id)));
    }

    private final RuntimeWorker worker;
    private final ReportPublications publications;
    private final WorkbookArchive archives;

    @PostMapping("/api/report-workbooks")
    @RequirePermission(REPORT_DEFINITION_MANAGE)
    public ApiResponse<WorkbookArchive.Receipt> archiveWorkbook(@RequestBody WorkbookArchive.Upload input) {
        return ApiResponse.success(archives.store(input));
    }

    @GetMapping("/api/report-workbooks/mappings/{structure}")
    @RequirePermission(REPORT_DEFINITION_MANAGE)
    public ResponseEntity<ApiResponse<List<WorkbookArchive.Mapping>>> workbookMappings(@PathVariable String structure) {
        return ResponseEntity.ok().cacheControl(CacheControl.noStore()).body(ApiResponse.success(archives.mappings(structure)));
    }

    public record LookupInput(Command report, DatasetEngine.Lookup query) {}

    @PostMapping("/api/report-library/options")
    @RequirePermission(REPORT_DEFINITION_VIEW)
    public ResponseEntity<ApiResponse<DatasetEngine.Options>> options(
            @RequestBody LookupInput input) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.success(analysis.options(input.report, input.query, false)));
    }

    @PostMapping("/api/report-definitions/options")
    @RequirePermission(REPORT_DEFINITION_MANAGE)
    public ResponseEntity<ApiResponse<DatasetEngine.Options>> draftOptions(
            @RequestBody LookupInput input) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.success(analysis.options(input.report, input.query, true)));
    }

    @GetMapping("/api/report-library/embed")
    @RequirePermission(REPORT_DEFINITION_VIEW)
    public ResponseEntity<ApiResponse<ReportPublications.Embed>> embed(@RequestParam String pid) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.success(publications.embed(pid)));
    }

    @GetMapping("/api/report-library/page")
    @RequirePermission(REPORT_DEFINITION_VIEW)
    public ApiResponse<ReportPublications.LibraryPage> libraryPage(
            @RequestParam(defaultValue = "all") String section,
            @RequestParam(defaultValue = "") String query,
            @RequestParam(defaultValue = "") String folder,
            @RequestParam(defaultValue = "false") boolean period,
            @RequestParam(defaultValue = "false") boolean currentOnly,
            @RequestParam(defaultValue = "") String cursor,
            @RequestParam(defaultValue = "24") int size) {
        return ApiResponse.success(
                publications.page(section, query, folder, period, currentOnly, cursor, size));
    }

    @GetMapping("/api/report-library")
    @RequirePermission(REPORT_DEFINITION_VIEW)
    public ApiResponse<List<ReportPublications.Reader>> catalog(
            @RequestParam(required = false) String pid) {
        return ApiResponse.success(publications.catalog(pid));
    }

    @GetMapping("/api/report-publications/{pid}")
    @RequirePermission(REPORT_DEFINITION_MANAGE)
    public ApiResponse<List<ReportPublications.Entry>> historyOf(@PathVariable String pid) {
        return ApiResponse.success(publications.history(pid));
    }

    @PostMapping("/api/report-publications/{pid}/simulate")
    @RequirePermission(REPORT_DEFINITION_MANAGE)
    public ApiResponse<ReportPublications.ReaderDecision> simulateReportReader(
            @PathVariable String pid, @RequestBody ReportPublications.ReaderCheck check) {
        return ApiResponse.success(publications.simulate(pid, check));
    }

    @PostMapping("/api/report-publications/{pid}")
    @RequirePermission(REPORT_DEFINITION_MANAGE)
    public ApiResponse<ReportPublications.Entry> change(
            @PathVariable String pid, @RequestBody ReportPublications.Change change) {
        return ApiResponse.success(publications.change(pid, change));
    }

    @ExceptionHandler(Problem.class)
    ResponseEntity<ApiResponse<Void>> problem(Problem error) {
        return ResponseEntity.status(error.status)
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.error(error.status, error.getMessage()));
    }

    @PostMapping("/api/report-runs")
    @RequirePermission(REPORT_DEFINITION_VIEW)
    public ResponseEntity<ApiResponse<View>> submit(
            @RequestBody Command command,
            @RequestHeader("Idempotency-Key") String key,
            @RequestParam(defaultValue = "false") boolean reuse,
            @RequestHeader(value = "Prefer", defaultValue = "") String prefer) {
        boolean opening = Arrays.stream(prefer.split(",")).map(String::strip)
                .anyMatch("coalesce-open"::equalsIgnoreCase);
        var id = ledger.submit(command, key, reuse, opening);
        // The same durable queue and idempotency key back both response modes.
        var view = Arrays.stream(prefer.split(",")).map(String::strip)
                        .anyMatch("respond-async"::equalsIgnoreCase)
                ? ledger.status(id)
                : worker.preview(id);
        return ResponseEntity.status(
                        Set.of("QUEUED", "RUNNING", "WAIT_RETRY").contains(view.state())
                                ? 202
                                : 200)
                .body(ApiResponse.success(view));
    }

    @GetMapping("/api/report-runs")
    @RequirePermission(REPORT_DEFINITION_VIEW)
    public ApiResponse<List<View>> history(@RequestParam String pid) {
        return ApiResponse.success(ledger.history(pid));
    }

    @GetMapping({"/api/report-runs/{id}", "/api/report-jobs/{id}"})
    @RequirePermission(REPORT_DEFINITION_VIEW)
    public ApiResponse<View> job(@PathVariable UUID id) {
        return ApiResponse.success(ledger.detail(id));
    }

    @GetMapping("/api/report-runs/{id}/access")
    @RequirePermission(REPORT_DEFINITION_VIEW)
    public ResponseEntity<ApiResponse<Boolean>> verify(@PathVariable UUID id) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.success(ledger.verify(id)));
    }

    @GetMapping("/api/report-runs/{id}/exploration")
    @RequirePermission(REPORT_DEFINITION_VIEW)
    public ResponseEntity<ApiResponse<ReaderProjection>> exploration(@PathVariable UUID id) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.success(ledger.exploration(id)));
    }

    @GetMapping("/api/report-runs/{id}/pages/{number}")
    @RequirePermission(REPORT_DEFINITION_VIEW)
    public ResponseEntity<ApiResponse<PaperLayout.Plan>> page(
            @PathVariable UUID id, @PathVariable int number) {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .body(ApiResponse.success(ledger.page(id, number)));
    }

    @GetMapping("/api/report-runs/{id}/print")
    @RequirePermission(REPORT_EXPORT_EXECUTE)
    public ResponseEntity<byte[]> print(@PathVariable UUID id) throws java.io.IOException {
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .contentType(MediaType.APPLICATION_PDF)
                .header(HttpHeaders.CONTENT_DISPOSITION, "inline; filename=print-" + id + ".pdf")
                .body(ledger.print(id));
    }

    @PostMapping("/api/report-runs/{id}/exports")
    @RequirePermission(REPORT_EXPORT_EXECUTE)
    public ResponseEntity<ApiResponse<View>> export(
            @PathVariable UUID id,
            @RequestParam String format,
            @RequestHeader("Idempotency-Key") String key) {
        var job = ledger.export(id, format, key);
        worker.expedite(job);
        return ResponseEntity.accepted().body(ApiResponse.success(job));
    }

    @PostMapping("/api/report-jobs/{id}/cancel")
    @RequirePermission(REPORT_DEFINITION_VIEW)
    public ApiResponse<View> cancel(@PathVariable UUID id, @RequestParam int fence) {
        return ApiResponse.success(ledger.cancel(id, fence));
    }

    @PostMapping("/api/report-runs/{id}/revoke")
    @RequirePermission(REPORT_DEFINITION_VIEW)
    public ApiResponse<Boolean> revoke(@PathVariable UUID id) {
        ledger.revoke(id);
        return ApiResponse.success(true);
    }

    @PostMapping("/api/report-jobs/{id}/discussion")
    @RequirePermission(REPORT_DEFINITION_VIEW)
    public ApiResponse<java.util.List<RunLedger.Comment>> reportDiscussion(
            @PathVariable UUID id, @RequestBody(required = false) RunLedger.Annotation input) {
        return ApiResponse.success(ledger.discussion(id, input));
    }

    @PostMapping("/api/report-jobs/{id}/follow")
    @RequirePermission(REPORT_EXPORT_EXECUTE)
    public ApiResponse<com.auraboot.framework.bi.report.runtime.MetricWatch.Observation>
            followReportSignal(@PathVariable UUID id, @RequestBody RunLedger.Follow input) {
        return ApiResponse.success(ledger.follow(id, input));
    }

    @GetMapping("/api/report-jobs/{id}/observation")
    @RequirePermission(REPORT_EXPORT_EXECUTE)
    public ApiResponse<com.auraboot.framework.bi.report.runtime.MetricWatch.Observation>
            reportObservation(@PathVariable UUID id) {
        return ApiResponse.success(ledger.observation(id));
    }

    @GetMapping("/api/report-artifacts/{id}/content")
    @RequirePermission(REPORT_EXPORT_EXECUTE)
    public ResponseEntity<org.springframework.core.io.ByteArrayResource> download(@PathVariable UUID id) {
        var file = ledger.download(id);
        return ResponseEntity.ok()
                .cacheControl(CacheControl.noStore())
                .contentType(
                        switch (file.format()) {
                            case "pdf" -> MediaType.APPLICATION_PDF;
                            case "json" -> MediaType.APPLICATION_JSON;
                            case "xlsx" ->
                                    MediaType.parseMediaType(
                                            "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
                            default ->
                                    throw new IllegalArgumentException("Unsupported report output");
                        })
                .header(
                        HttpHeaders.CONTENT_DISPOSITION,
                        org.springframework.http.ContentDisposition.attachment()
                                .filename(file.filename(), java.nio.charset.StandardCharsets.UTF_8)
                                .build()
                                .toString())
                .header("Server-Timing", file.timing().header())
                .header("X-Report-Job", id.toString())
                .body(
                        new org.springframework.core.io.ByteArrayResource(
                                file.bytes(), "Report artifact"));
    }

    @PostMapping("/api/report-schedules/runtime")
    @RequirePermission(REPORT_SCHEDULE_MANAGE)
    public ApiResponse<UUID> schedule(
            @RequestBody Schedule input, @RequestHeader("Idempotency-Key") String key) {
        dispatch.validate(input);
        return ApiResponse.success(ledger.schedule(input, key));
    }

    @GetMapping("/api/report-schedules/runtime")
    @RequirePermission(REPORT_SCHEDULE_MANAGE)
    public ApiResponse<List<Subscription>> schedules(@RequestParam String pid) {
        return ApiResponse.success(ledger.subscriptions(pid));
    }

    @PostMapping("/api/report-schedules/runtime/{id}/compensate")
    @RequirePermission(REPORT_SCHEDULE_MANAGE)
    public ApiResponse<UUID> compensate(
            @PathVariable UUID id, @RequestHeader("Idempotency-Key") String key) {
        return ApiResponse.success(ledger.compensate(id, key));
    }

    @PostMapping("/api/report-schedules/runtime/{id}/pause")
    @RequirePermission(REPORT_SCHEDULE_MANAGE)
    public ApiResponse<Boolean> pause(@PathVariable UUID id, @RequestParam boolean paused) {
        ledger.pause(id, paused);
        return ApiResponse.success(true);
    }

    @GetMapping("/api/report-jobs/{id}/attempts")
    @RequirePermission(REPORT_DEFINITION_VIEW)
    public ApiResponse<List<RunLedger.Attempt>> attempts(@PathVariable UUID id) {
        return ApiResponse.success(ledger.attempts(id));
    }

    @DeleteMapping("/api/report-schedules/runtime/{id}")
    @RequirePermission(REPORT_SCHEDULE_MANAGE)
    public ApiResponse<Boolean> unsubscribe(@PathVariable UUID id) {
        ledger.unsubscribe(id);
        return ApiResponse.success(true);
    }
}
