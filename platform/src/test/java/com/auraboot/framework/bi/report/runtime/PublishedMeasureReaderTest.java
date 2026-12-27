package com.auraboot.framework.bi.report.runtime;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import org.junit.jupiter.api.Test;

import java.util.Set;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class PublishedMeasureReaderTest {
    @Test void onlyTheExposedSingleMeasureOnTheAuthorizedModelIsEligible() throws Exception {
        var reader = mock(ReportPublications.Reader.class);
        when(reader.title()).thenReturn("Approved source");
        ObjectNode doc = (ObjectNode) new ObjectMapper().readTree("""
                {"datasets":[{"source":{"kind":"model","modelCode":"invoice"},"fields":[{"id":"amount"}]}],
                "measures":[{"id":"total","label":"Amount","field":"amount","kind":"aggregate","op":"sum"}],
                "layout":{"kind":"cellGrid","cells":[{"content":{"kind":"measure","measure":"total"}}]}}
                """);
        var visible = Set.of("amount");
        assertEquals("Amount", PublishedMeasureReader.describe(reader, doc, "invoice", visible).label());
        assertNull(PublishedMeasureReader.describe(reader, doc, "lead", visible));
        assertNull(PublishedMeasureReader.describe(reader, doc, "invoice", Set.of()));
        doc.putArray("parameters").addObject().put("id", "month");
        assertNull(PublishedMeasureReader.describe(reader, doc, "invoice", visible));
        doc.remove("parameters");
        ((ObjectNode) doc.at("/layout/cells/0/content")).put("measure", "another");
        assertNull(PublishedMeasureReader.describe(reader, doc, "invoice", visible));
    }
}
