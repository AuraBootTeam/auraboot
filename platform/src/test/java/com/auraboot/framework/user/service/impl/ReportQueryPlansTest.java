package com.auraboot.framework.user.service.impl;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.exception.BusinessException;
import com.fasterxml.jackson.databind.node.*;

import org.junit.jupiter.api.Test;

class ReportQueryPlansTest {
    private final String key = "report.plans.monthly.2.1";

    private ObjectNode sample() {
        var plan = JsonNodeFactory.instance.objectNode().put("version", 1);
        plan.putArray("items")
                .addObject()
                .put("name", "East")
                .put("pinned", false)
                .putObject("values")
                .putArray("cities")
                .add("Tokyo");
        return plan;
    }

    @Test
    void rejectsStaleVersionsAndInvalidScope() {
        var v1 = sample();
        ReportQueryPlans.validate(key, v1, null);
        ReportQueryPlans.validate(key, sample().put("version", 2), v1);
        assertThrows(BusinessException.class, () -> ReportQueryPlans.validate(key, sample(), v1));
        assertThrows(
                BusinessException.class,
                () -> ReportQueryPlans.validate("report.plans.monthly", v1, null));
    }

    @Test
    void enforcesUniqueNamesAndBoundedInputShape() {
        var doc = sample();
        doc.withArray("items").add(doc.at("/items/0").deepCopy());
        assertThrows(BusinessException.class, () -> ReportQueryPlans.validate(key, doc, null));
        var bad = sample();
        ((ObjectNode) bad.at("/items/0/values")).putObject("rule").put("script", "ignored");
        assertThrows(BusinessException.class, () -> ReportQueryPlans.validate(key, bad, null));
        var large = sample();
        for (int i = 0; i < 70; i++)
            ((ObjectNode) large.at("/items/0/values")).put("note" + i, "a".repeat(2000));
        assertThrows(BusinessException.class, () -> ReportQueryPlans.validate(key, large, null));
    }
}
