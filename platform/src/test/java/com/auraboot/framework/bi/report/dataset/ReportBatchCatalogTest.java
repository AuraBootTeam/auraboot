package com.auraboot.framework.bi.report.dataset;

import static org.junit.jupiter.api.Assertions.*;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.exception.BusinessException;
import com.auraboot.framework.meta.dto.NamedQueryDTO;
import com.fasterxml.jackson.databind.*;

import org.junit.jupiter.api.*;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.test.util.ReflectionTestUtils;

import java.math.BigDecimal;
import java.nio.file.*;
import java.security.*;
import java.util.*;

class ReportBatchCatalogTest {
    @TempDir Path dir;
    final ObjectMapper json = new ObjectMapper();
    final ReportBatchCatalog catalog = new ReportBatchCatalog(json);
    private JsonNode doc;
    private ReportBatchCatalog.Part part;
    private final NamedQueryDTO query = new NamedQueryDTO();

    @BeforeEach
    void configure() throws Exception {
        MetaContext.setContext(11L, 1L, "test", "test");
        var pair = KeyPairGenerator.getInstance("Ed25519").generateKeyPair();
        ReflectionTestUtils.setField(catalog, "directory", dir.toString());
        ReflectionTestUtils.setField(
                catalog,
                "publicKey",
                Base64.getEncoder().encodeToString(pair.getPublic().getEncoded()));
        doc =
                json.readTree(
                        """
{"datasets":[{"id":"orders","source":{"kind":"dataset","code":"staged","version":"batch1"}}]}
""");
        query.setPid("query");
        query.setCurrentVersion(5);
        part =
                new ReportBatchCatalog.Part(
                        "crm",
                        "query",
                        5,
                        1,
                        1,
                        1,
                        ReportSpool.hash("{\"a\":\"12\",\"b\":\"x\"}\n"));
        var now = System.currentTimeMillis();
        byte[] payload =
                json.writeValueAsBytes(
                        new ReportBatchCatalog.Batch(
                                "batch1", "11", now, now + 60000, Map.of("staged", part)));
        var signer = Signature.getInstance("Ed25519");
        signer.initSign(pair.getPrivate());
        signer.update(payload);
        Files.write(
                dir.resolve("batch1.json"),
                json.writeValueAsBytes(Map.of("payload", payload, "signature", signer.sign())));
    }

    @AfterEach
    void clear() {
        MetaContext.clear();
    }

    @Test
    void normalizeColumnOrderAndScale() {
        assertEquals(part, catalog.open(doc).partitions().get("staged"));
        var proof = catalog.proof();
        proof.accept(Map.of("b", "x", "a", new BigDecimal("12.00")));
        proof.finish(part, query);
    }

    @Test
    void foreignTenantCannotReplayCertificate() {
        MetaContext.setContext(12L, 1L, "other", "other");
        assertThrows(BusinessException.class, () -> catalog.open(doc));
    }

    @Test
    void omittedRowOrChangedValueFails() {
        assertThrows(BusinessException.class, () -> catalog.proof().finish(part, query));
        var proof = catalog.proof();
        proof.accept(Map.of("a", 13, "b", "x"));
        assertThrows(BusinessException.class, () -> proof.finish(part, query));
    }

    @Test
    void malformedAndMismatchedSignaturesReturnSameDiagnostic() throws Exception {
        var file = dir.resolve("batch1.json");
        var original =
                (com.fasterxml.jackson.databind.node.ObjectNode)
                        json.readTree(Files.readAllBytes(file));
        for (int length : List.of(0, 32, 64, 96)) {
            original.put("signature", new byte[length]);
            Files.write(file, json.writeValueAsBytes(original));
            var ex = assertThrows(BusinessException.class, () -> catalog.open(doc));
            assertTrue(ex.getMessage().contains("BATCH_SIGNATURE"));
        }
    }
}
