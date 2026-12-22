package com.auraboot.framework.iot.tsport.impl;

import static org.assertj.core.api.Assertions.assertThat;

import com.auraboot.framework.iot.tsport.TDengineFixture;
import com.auraboot.framework.plugin.extension.iot.AggregatedPoint;
import com.auraboot.framework.plugin.extension.iot.QueryParams;
import com.auraboot.framework.plugin.extension.iot.TimeSeriesPoint;
import java.sql.SQLException;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.TestInstance;

/** Real TDengine integration tests. See {@link TDengineFixture} for startup options. */
@TestInstance(TestInstance.Lifecycle.PER_CLASS)
class TDengineTimeSeriesPortIT {

    private static final long TENANT_A = 9001L;
    private static final long TENANT_B = 9002L;

    private final TDengineFixture fixture = new TDengineFixture();
    private TDengineTimeSeriesPort port;

    @BeforeAll
    void startDatabase() throws SQLException {
        port = fixture.start("IOT_TDENGINE_IT_TESTCONTAINERS");
    }

    @AfterAll
    void stopDatabase() throws SQLException {
        fixture.close();
    }

    @Test
    void writeBatchScaleAndQueryRoundTrip() {
        Instant base = Instant.now().minus(Duration.ofHours(2)).truncatedTo(ChronoUnit.HOURS);

        // 100 devices × 10 datapoints × 10 samples = 10,000 points. (The
        // 1000×100 target in the spec is rate-tested in M1.B harness; here
        // the cap is bounded by Testcontainers + REST-protocol latency.)
        int devices = 100;
        int datapoints = 10;
        int samplesPer = 10;
        List<TimeSeriesPoint> batch = new ArrayList<>(devices * datapoints * samplesPer);
        for (int d = 0; d < devices; d++) {
            String dev = "dev-" + d;
            for (int dp = 0; dp < datapoints; dp++) {
                String code = "dp-" + dp;
                for (int s = 0; s < samplesPer; s++) {
                    batch.add(
                            new TimeSeriesPoint(
                                    dev,
                                    code,
                                    base.plusSeconds(s),
                                    (double) (d * 1000 + dp * 100 + s),
                                    "GOOD"));
                }
            }
        }
        port.writeBatch(TENANT_A, batch);

        // queryLatest on dev-0 / dp-0: 10 samples, latest first.
        List<TimeSeriesPoint> latest =
                port.queryLatest(TENANT_A, "dev-0", List.of("dp-0"), 1);
        assertThat(latest).hasSize(1);
        assertThat(latest.get(0).value().doubleValue()).isEqualTo(9.0);

        // queryRange 1h window on dev-50 / dp-5.
        List<TimeSeriesPoint> range =
                port.queryRange(
                        TENANT_A,
                        new QueryParams.Range(
                                "dev-50",
                                List.of("dp-5"),
                                base,
                                base.plus(Duration.ofHours(1)),
                                null));
        assertThat(range).hasSize(samplesPer);

        // queryAggregate AVG with 5-minute groupBy — 10 samples 1s apart fall
        // into a single bucket. expected avg = (d*1000 + dp*100 + 0..9) / 10
        List<AggregatedPoint> agg =
                port.queryAggregate(
                        TENANT_A,
                        new QueryParams.Aggregate(
                                "dev-50",
                                List.of("dp-5"),
                                base,
                                base.plus(Duration.ofMinutes(5)),
                                QueryParams.Aggregation.AVG,
                                Duration.ofMinutes(5)));
        assertThat(agg).hasSize(1);
        double expected = (50.0 * 1000 + 5 * 100) + (0 + 1 + 2 + 3 + 4 + 5 + 6 + 7 + 8 + 9) / 10.0;
        assertThat(agg.get(0).value().doubleValue()).isEqualTo(expected);
        assertThat(agg.get(0).pointCount()).isEqualTo(10L);
    }

    @Test
    void crossTenantWriteAReadBStrictIsolation() {
        Instant t0 = Instant.now().minus(Duration.ofHours(2)).truncatedTo(ChronoUnit.HOURS);
        port.writeBatch(
                TENANT_A,
                List.of(new TimeSeriesPoint("d1", "temp", t0, 42.0, "GOOD")));

        // Same device code in tenant B's namespace MUST resolve to empty.
        assertThat(port.queryLatest(TENANT_B, "d1", List.of("temp"), 10)).isEmpty();
        assertThat(
                        port.queryRange(
                                TENANT_B,
                                new QueryParams.Range(
                                        "d1",
                                        List.of("temp"),
                                        t0.minusSeconds(60),
                                        t0.plusSeconds(60),
                                        null)))
                .isEmpty();
        assertThat(
                        port.queryAggregate(
                                TENANT_B,
                                new QueryParams.Aggregate(
                                        "d1",
                                        List.of("temp"),
                                        t0.minusSeconds(60),
                                        t0.plusSeconds(60),
                                        QueryParams.Aggregation.AVG,
                                        Duration.ofSeconds(10))))
                .isEmpty();

        // And tenant A still sees its own write.
        assertThat(
                        port.queryLatest(TENANT_A, "d1", List.of("temp"), 1)
                                .get(0)
                                .value()
                                .doubleValue())
                .isEqualTo(42.0);
    }
}
