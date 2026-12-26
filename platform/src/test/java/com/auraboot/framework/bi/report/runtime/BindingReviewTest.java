package com.auraboot.framework.bi.report.runtime;

import static org.junit.jupiter.api.Assertions.*;

import com.fasterxml.jackson.databind.ObjectMapper;

import org.junit.jupiter.api.Test;

import java.util.*;

class BindingReviewTest {
    @Test
    void requireDistinctCompleteCases() throws Exception {
        var json = new ObjectMapper();
        var doc = json.readTree("{\"parameters\":[{\"id\":\"month\",\"required\":true}]}");
        var values = Map.of("month", json.readTree("1"));
        assertThrows(RuntimeException.class, () -> BindingReview.validate(doc, List.of(Map.of())));
        assertThrows(
                RuntimeException.class, () -> BindingReview.validate(doc, List.of(values, values)));
        assertThrows(
                RuntimeException.class,
                () -> BindingReview.validate(doc, List.of(Map.of("unknown", json.readTree("2")))));
        BindingReview.validate(doc, List.of(values, Map.of("month", json.readTree("2"))));
        BindingReview.validate(
                json.readTree(
                        "{\"parameters\":[{\"id\":\"month\",\"required\":true,\"default\":1}]}"),
                List.of(Map.of()));
    }
}
