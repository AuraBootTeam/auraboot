package com.auraboot.framework.iot.tsport.controller;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertNotNull;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.iot.tsport.TDengineFixture;
import com.auraboot.framework.iot.tsport.controller.dto.AggregateQueryResponse;
import com.auraboot.framework.iot.tsport.controller.dto.BatchQueryRequest;
import com.auraboot.framework.iot.tsport.controller.dto.BatchQueryResponse;
import com.auraboot.framework.iot.tsport.controller.dto.LatestQueryResponse;
import com.auraboot.framework.iot.tsport.controller.dto.RangeQueryResponse;
import com.auraboot.framework.iot.tsport.impl.TDengineTimeSeriesPort;
import com.auraboot.framework.plugin.extension.iot.QueryParams;
import com.auraboot.framework.plugin.extension.iot.TimeSeriesPoint;
import java.sql.SQLException;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import java.util.Optional;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;

/** Real TDengine integration tests. See {@link TDengineFixture} for startup options. */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class TimeSeriesQueryControllerIT {

    private static final long TENANT_A = 7001L;
    private static final long TENANT_B = 7002L;

    private final TDengineFixture fixture = new TDengineFixture();
    private TDengineTimeSeriesPort port;
    private TimeSeriesQueryService service;
    private Instant base;

    @BeforeAll
    void startDatabase() throws SQLException {
        port = fixture.start("IOT_TSPORT_IT_REAL");
        service = new TimeSeriesQueryService(Optional.of(port));
        base = seedTenantA();
    }

    @AfterAll
    void stopDatabase() throws SQLException {
        fixture.close();
    }

    @BeforeEach
    void pinTenant() {
        MetaContext.setContext(TENANT_A, 0L, null, "it");
    }

    @AfterEach
    void clearTenant() {
        MetaContext.clear();
    }

    /**
     * Seed 10 devices × 5 datapoints × 100 samples (= 5000 rows) for tenant A.
     * Times are dense (1-second spacing) so range/aggregate windows have
     * deterministic counts.
     */
    private Instant seedTenantA() {
        Instant t0 = Instant.now().minus(1, ChronoUnit.HOURS).truncatedTo(ChronoUnit.MINUTES);
        List<TimeSeriesPoint> batch = new ArrayList<>(5000);
        for (int d = 0; d < 10; d++) {
            String deviceCode = "dev-A-" + d;
            for (int c = 0; c < 5; c++) {
                String code = "dp-" + c;
                for (int s = 0; s < 100; s++) {
                    batch.add(new TimeSeriesPoint(
                            deviceCode,
                            code,
                            t0.plus(s, ChronoUnit.SECONDS),
                            // sine-ish but cheap & deterministic: c offset + s/10
                            (double) c + s / 10.0,
                            "GOOD"));
                }
            }
        }
        port.writeBatch(TENANT_A, batch);
        return t0;
    }

    @Test
    void latest_returns_ts_desc_top_sample() {
        Instant t0 = base;
        LatestQueryResponse r = service.queryLatest(
                "dev-A-3", List.of("dp-2"), 1, null);
        assertEquals(1, r.points().size());
        // last write for s=99 → ts = t0 + 99s, value = 2 + 9.9 = 11.9
        TimeSeriesPoint p = r.points().get(0);
        assertEquals(t0.plus(99, ChronoUnit.SECONDS), p.ts());
        assertEquals(11.9, p.value().doubleValue(), 0.001);
    }

    @Test
    void range_returns_expected_row_count_raw() {
        Instant t0 = base;
        RangeQueryResponse r = service.queryRange(
                "dev-A-1",
                List.of("dp-0"),
                t0,
                t0.plus(60, ChronoUnit.SECONDS),
                null,
                null);
        // 60-second half-open window → expect 60 samples
        assertEquals(60, r.points().size());
    }

    @Test
    void range_with_downsample_collapses_to_buckets() {
        Instant t0 = base;
        RangeQueryResponse r = service.queryRange(
                "dev-A-1",
                List.of("dp-0"),
                t0,
                t0.plus(60, ChronoUnit.SECONDS),
                "PT10S", // 10-second downsample → 6 buckets in 60s
                null);
        assertEquals("PT10S", r.downsampleApplied());
        assertEquals(6, r.points().size());
        for (int i = 0; i < 6; i++) {
            assertEquals(t0.plusSeconds(i * 10L), r.points().get(i).ts());
            assertEquals(i + 0.45, r.points().get(i).value().doubleValue(), 0.0001);
        }
    }

    @Test
    void aggregate_returns_avg_buckets_with_count() {
        Instant t0 = base;
        AggregateQueryResponse r = service.queryAggregate(
                "dev-A-1",
                List.of("dp-0"),
                t0,
                t0.plus(60, ChronoUnit.SECONDS),
                QueryParams.Aggregation.AVG,
                "PT10S",
                null);
        assertEquals("PT10S", r.groupBy());
        assertEquals(QueryParams.Aggregation.AVG, r.aggregation());
        assertEquals(6, r.buckets().size());
        for (int i = 0; i < 6; i++) {
            var bucket = r.buckets().get(i);
            assertEquals(t0.plusSeconds(i * 10L), bucket.bucketStart());
            assertEquals(10L, bucket.pointCount());
            assertEquals(i + 0.45, bucket.value().doubleValue(), 0.0001);
        }
    }

    @Test
    void batch_query_returns_aligned_results_across_types() {
        Instant t0 = base;
        BatchQueryRequest req = new BatchQueryRequest(List.of(
                new BatchQueryRequest.Query(
                        BatchQueryRequest.QueryType.LATEST, "dev-A-0", List.of("dp-0"),
                        1, null, null, null, null, null),
                new BatchQueryRequest.Query(
                        BatchQueryRequest.QueryType.RANGE, "dev-A-1", List.of("dp-0"),
                        null, t0, t0.plus(10, ChronoUnit.SECONDS), null, null, null),
                new BatchQueryRequest.Query(
                        BatchQueryRequest.QueryType.AGGREGATE, "dev-A-2", List.of("dp-0"),
                        null, t0, t0.plus(30, ChronoUnit.SECONDS),
                        null, QueryParams.Aggregation.MAX, "PT10S")));
        BatchQueryResponse r = service.batchQuery(req, null);
        assertEquals(3, r.results().size());
        assertEquals("dev-A-0", r.results().get(0).deviceCode());
        assertNotNull(r.results().get(0).points());
        assertEquals(10, r.results().get(1).points().size());
        assertNotNull(r.results().get(2).buckets());
        // No error in any result
        for (BatchQueryResponse.Result res : r.results()) {
            assertEquals(null, res.errorCode(), () -> "unexpected error: " + res.errorMessage());
        }
    }

    @Test
    void cross_tenant_isolation_strict() {
        Instant t0 = base;
        // Switch context to tenant B (which never wrote anything)
        MetaContext.clear();
        MetaContext.setContext(TENANT_B, 0L, null, "it");
        LatestQueryResponse r = service.queryLatest(
                "dev-A-0", List.of("dp-0"), 1, null);
        assertEquals(0, r.points().size(),
                "tenant B must NOT see any of tenant A's samples");

        RangeQueryResponse rr = service.queryRange(
                "dev-A-0", List.of("dp-0"),
                t0, t0.plus(60, ChronoUnit.SECONDS), null, null);
        assertEquals(0, rr.points().size());
    }
}
