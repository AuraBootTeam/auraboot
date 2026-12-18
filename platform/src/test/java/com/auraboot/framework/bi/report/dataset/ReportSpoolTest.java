package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.common.crypto.FieldEncryptionService;
import com.auraboot.framework.exception.BusinessException;
import com.fasterxml.jackson.databind.ObjectMapper;

import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.test.util.ReflectionTestUtils;

import java.nio.file.*;
import java.security.SecureRandom;
import java.util.*;

class ReportSpoolTest {
    @TempDir Path directory;
    final FieldEncryptionService cipher = new FieldEncryptionService();
    final ReportSpool spool = new ReportSpool(cipher, new ObjectMapper());

    @BeforeEach
    void configure() {
        ReflectionTestUtils.setField(spool, "directory", directory.toString());
    }

    private void enable() {
        byte[] key = new byte[32];
        new SecureRandom().nextBytes(key);
        ReflectionTestUtils.setField(cipher, "base64Key", Base64.getEncoder().encodeToString(key));
        cipher.init();
    }

    @Test
    void refusesPlaintext() {
        assertFalse(spool.enabled());
        assertThrows(BusinessException.class, () -> spool.location("a".repeat(32)));
    }

    @Test
    void validatesEveryPartAndItsOwnership() throws Exception {
        enable();
        var loc = new ReportSpool.Location(directory, "owner", "job");
        String text = "sensitive-row";
        var p = new ReportSpool.Part(0, 1, 1, ReportSpool.hash(text));
        spool.write(loc, "part-0", text);
        assertFalse(Files.readString(directory.resolve("part-0")).contains(text));
        assertEquals(text, spool.part(loc, p));
        var foreign = new ReportSpool.Location(directory, "foreign", "job");
        assertThrows(BusinessException.class, () -> spool.part(foreign, p));
        assertThrows(
                BusinessException.class,
                () -> spool.part(loc, new ReportSpool.Part(0, 1, 1, "wrong")));
        Files.writeString(directory.resolve("part-0"), text);
        assertThrows(BusinessException.class, () -> spool.part(loc, p));
    }

    @Test
    void expiredManifestCannotBeResumed() throws Exception {
        enable();
        var loc = new ReportSpool.Location(directory, "owner", "job");
        var status =
                new ReportSpool.Status("job", "READY", 0, 0, 0, System.currentTimeMillis() - 1, 0);
        spool.save(loc, new ReportSpool.Manifest(null, status, List.of(), null));
        assertThrows(BusinessException.class, () -> spool.manifest(loc));
    }
}
