package com.auraboot.framework.bi.report.runtime;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.List;

class ReportPersonalTest {
    @Test
    void joinsOnlyVisibleCurrentPublicationsInMemberVisitOrder() {
        var date = Instant.parse("2026-12-01T00:00:00Z");
        var visits =
                List.of(
                        new ReportPortal.Visit("revoked", true, date),
                        new ReportPortal.Visit("b", false, date),
                        new ReportPortal.Visit("a", true, null));
        var place = new ReportDirectory.Place("East", 5, true, false, false, false, false);
        var catalog =
                List.of(
                        new ReportPublications.Reader(
                                "a",
                                9,
                                4,
                                "Revenue",
                                null,
                                null,
                                false,
                                true,
                                place,
                                "UNVERIFIED",
                                null,
                                null,
                                false),
                        new ReportPublications.Reader(
                                "b",
                                7,
                                3,
                                "Costs",
                                null,
                                null,
                                false,
                                false,
                                place,
                                "UNVERIFIED",
                                null,
                                null,
                                false));
        assertEquals(
                List.of(
                        new ReportPortal.Personal("b", false, date, "Costs", 3, "East"),
                        new ReportPortal.Personal("a", true, null, "Revenue", 4, "East")),
                ReportPortal.visibleVisits(visits, catalog));
        assertEquals(List.of(), ReportPortal.visibleVisits(visits, List.of()));
    }
}
