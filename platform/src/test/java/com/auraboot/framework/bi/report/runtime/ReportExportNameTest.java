package com.auraboot.framework.bi.report.runtime;

import static org.junit.jupiter.api.Assertions.*;

import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.Test;

class ReportExportNameTest {
    private static String name(String title, UUID id) {
        var job = new RunProtocol.View(
                id, id, "report", 7, "SUCCEEDED", "complete", "xlsx", 1, null,
                Instant.parse("2026-03-03T09:08:07Z"), null, null, null, null, null, null,
                null, null, null, false, null, null);
        return RunLedger.exportName(title, job);
    }

    @Test
    void preservesBusinessTitleAndDistinguishesSimultaneousExports() {
        var id = UUID.fromString("01234567-abcd-4000-8000-123456789012");
        var file = name("财务月报", id);
        assertEquals("财务月报_v7_20260303-090807Z_01234567abcd.xlsx", file);
        assertEquals(file, name("财务月报", id));
        assertNotEquals(file, name("财务月报", UUID.randomUUID()));
    }

    @Test
    void removesPathsControlsAndArbitraryExtensions() {
        var id = UUID.randomUUID();
        assertTrue(name(null, id).startsWith("Report_v7_"));
        assertTrue(name("../../\r\n", id).startsWith("Report_v7_"));
        var file = name("x/\\evil.exe\r\n\";:带".repeat(40), id);
        assertTrue(file.matches("[\\p{L}\\p{N}_-]+\\.xlsx"));
        assertTrue(file.length() < 100);
    }
}
