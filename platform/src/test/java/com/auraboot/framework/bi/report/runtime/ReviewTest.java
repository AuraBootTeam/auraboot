package com.auraboot.framework.bi.report.runtime;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.ObjectMapper;

import org.junit.jupiter.api.Test;

import java.util.*;

class ReviewTest {
    @Test
    void changesAreEscapedBoundedAndNeverReturnValues() throws Exception {
        var m = new ObjectMapper();
        var out = new ArrayList<ReportReview.Delta>();
        ReportReview.compare(
                m.readTree("{\"a/b\":1,\"b~c\":2,\"c\":[1]}"),
                m.readTree("{\"a/b\":\"sensitive\",\"c\":[1,2]}"),
                "",
                out);
        assertEquals(
                List.of(
                        new ReportReview.Delta("/a~1b", "CHANGE"),
                        new ReportReview.Delta("/b~0c", "REMOVE"),
                        new ReportReview.Delta("/c/1", "ADD")),
                out);
        out.clear();
        ReportReview.compare(
                m.createArrayNode(), m.valueToTree(Collections.nCopies(1000, 1)), "", out);
        assertEquals(201, out.size());
    }

    @Test
    void candidateIncludesAudienceAndStoredDocument() {
        var original = new ReportPublications.Candidate(1, 1L, "{}", "A", "x", "stamp");
        assertNotEquals(
                original.fingerprint(),
                new ReportPublications.Candidate(1, 2L, "{}", "A", "x", "stamp").fingerprint());
        assertNotEquals(
                original.fingerprint(),
                new ReportPublications.Candidate(1, 1L, "{\"x\":1}", "A", "x", "stamp")
                        .fingerprint());
    }
}
