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
    void memberAndDepartmentGrantsAreDistinctAndFailClosed() {
        var subjects = new HashMap<>(Map.of("user", Set.of("alice"), "department", Set.of("east"),
                "department_tree", Set.of("east", "sales")));
        assertTrue(ReportPublications.matches(null, "@user:bob,alice", 1, subjects));
        assertFalse(ReportPublications.matches(null, "@user:alice2", 1, subjects));
        assertFalse(ReportPublications.matches(null, "@department:sales", 1, subjects));
        assertTrue(ReportPublications.matches(null, "@department_tree:sales", 1, subjects));
        assertFalse(ReportPublications.matches(null, "@other:alice", 1, subjects));
        assertFalse(ReportPublications.matches(null, "@user:", 1, subjects));
    }

    @Test
    void candidateIncludesAudienceAndStoredDocument() {
        var original = new ReportPublications.Candidate(1, "1", "{}", "A", "x", "stamp");
        assertNotEquals(
                original.fingerprint(),
                new ReportPublications.Candidate(1, "2", "{}", "A", "x", "stamp").fingerprint());
        assertNotEquals(
                original.fingerprint(),
                new ReportPublications.Candidate(1, "1", "{\"x\":1}", "A", "x", "stamp")
                        .fingerprint());
    }
}
