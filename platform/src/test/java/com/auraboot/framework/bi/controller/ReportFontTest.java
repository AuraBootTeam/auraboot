package com.auraboot.framework.bi.controller;

import static org.junit.jupiter.api.Assertions.*;

import java.security.MessageDigest;
import java.util.HexFormat;

import org.junit.jupiter.api.Test;

class ReportFontTest {
    @Test
    void validatorsAreStablePrivateAndSpecificToTheServedFace() throws Exception {
        var controller = org.mockito.Mockito.mock(ReportRuntimeController.class, org.mockito.Mockito.CALLS_REAL_METHODS);
        for (int weight : new int[] {400, 700}) {
            var first = controller.font(weight);
            assertTrue(first.getHeaders().getCacheControl().contains("private"));
            try (var stream = first.getBody().getInputStream()) {
                String hash = HexFormat.of().formatHex(
                        MessageDigest.getInstance("SHA-256").digest(stream.readAllBytes()));
                assertEquals("\"" + hash + "\"", first.getHeaders().getETag());
            }
            try (var stream = first.getBody().getInputStream()) {
                var font = java.awt.Font.createFont(java.awt.Font.TRUETYPE_FONT, stream);
                assertEquals("NotoSansSC-" + (weight == 700 ? "Bold" : "Regular"), font.getPSName());
            }
            assertSame(first.getBody(), controller.font(weight).getBody());
        }
        assertNotEquals(controller.font(400).getHeaders().getETag(),
                controller.font(700).getHeaders().getETag());
    }
}
