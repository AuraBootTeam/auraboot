package com.auraboot.framework.bi.report.runtime;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.ObjectMapper;

import org.junit.jupiter.api.Test;

import java.util.List;

class DependencyReviewTest {
    private final ObjectMapper json = new ObjectMapper();

    @Test
    void deduplicateOnlyIdenticalRevisions() throws Exception {
        var doc =
                json.readTree(
                        """
                {"datasets":[{"source":{"kind":"shared","code":"sales","version":1}},
                             {"source":{"kind":"shared","code":"sales","version":2}},
                             {"source":{"kind":"shared","code":"sales","version":1}},
                             {"source":{"kind":"model","modelCode":"orders"}}]}
                """);
        assertEquals(
                List.of(
                        new DependencyReview.DependencyRef("sales", "1"),
                        new DependencyReview.DependencyRef("sales", "2")),
                DependencyReview.extract(doc));
    }

    @Test
    void malformedOrUnknownDependenciesCannotBeRepaired() throws Exception {
        for (var src :
                List.of(
                        "{}",
                        "{\"kind\":\"unknown\"}",
                        "{\"kind\":\"shared\",\"code\":\"orders\",\"version\":0}"))
            assertNull(
                    DependencyReview.extract(
                            json.readTree("{\"datasets\":[{\"source\":" + src + "}]}")));
        assertNull(DependencyReview.extract(json.readTree("{}")));
    }
}
