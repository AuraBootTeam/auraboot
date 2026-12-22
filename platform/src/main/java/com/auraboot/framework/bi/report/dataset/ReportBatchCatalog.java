package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.dataset.DatasetValues.*;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.common.constant.ResponseCode;
import com.auraboot.framework.exception.BusinessException;
import com.auraboot.framework.meta.dto.NamedQueryDTO;
import com.fasterxml.jackson.databind.*;

import lombok.RequiredArgsConstructor;

import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.math.BigDecimal;
import java.nio.file.*;
import java.security.*;
import java.security.spec.X509EncodedKeySpec;
import java.util.*;

/**
 * Certified, independently staged upstream snapshots. Only the upstream publisher holds the signing
 * key. The online query must reproduce the certified projection under the current reader's
 * permissions.
 */
@Component
@RequiredArgsConstructor
final class ReportBatchCatalog {
    private final ObjectMapper json;

    @Value("${report.batch.directory:}")
    private String directory;

    @Value("${report.batch.public-key:}")
    private String publicKey;

    record Part(
            String origin,
            String queryPid,
            int revision,
            long low,
            long high,
            long rows,
            String sha256) {}

    record Batch(
            String version,
            String tenant,
            long issuedAt,
            long expiresAt,
            Map<String, Part> partitions) {
        void valid() {
            long now = System.currentTimeMillis();
            check(
                    issuedAt > 0
                            && issuedAt <= now
                            && expiresAt > now
                            && expiresAt - issuedAt <= 86400000L,
                    "BATCH_EXPIRED");
        }
    }

    Batch open(JsonNode doc) {
        var codes = new HashSet<String>();
        var versions = new HashSet<String>();
        for (var ds : doc.path("datasets")) {
            if (!"dataset".equals(ds.at("/source/kind").asText())) continue;
            for (var measure : doc.path("measures"))
                check(
                        !ds.path("id").equals(measure.path("dataset"))
                                || !measure.has("metricCode"),
                        "NO_DETAIL_FALLBACK");
            codes.add(ds.at("/source/code").asText());
            versions.add(ds.at("/source/version").asText());
        }
        if (versions.isEmpty()) return null;
        check(versions.size() == 1 && codes.size() == doc.path("datasets").size(), "BATCH_MIXED");
        String id = versions.iterator().next();
        check(
                !directory.isBlank() && !publicKey.isBlank() && id.matches("[a-zA-Z0-9_-]{1,100}"),
                "SNAPSHOT_DOMAIN");
        var file = Path.of(directory).resolve(id + ".json");
        check(Files.isRegularFile(file, LinkOption.NOFOLLOW_LINKS), "SNAPSHOT_DOMAIN");
        try {
            check(Files.size(file) <= 262144, "BATCH_LIMIT");
            var envelope = json.readTree(Files.readAllBytes(file));
            byte[] payload = Base64.getDecoder().decode(envelope.path("payload").asText());
            byte[] sig = Base64.getDecoder().decode(envelope.path("signature").asText());
            var verifier = Signature.getInstance("Ed25519");
            verifier.initVerify(
                    KeyFactory.getInstance("Ed25519")
                            .generatePublic(
                                    new X509EncodedKeySpec(Base64.getDecoder().decode(publicKey))));
            verifier.update(payload);
            check(verifier.verify(sig), "BATCH_SIGNATURE");
            Batch batch = json.readValue(payload, Batch.class);
            check(
                    batch != null
                            && id.equals(batch.version())
                            && String.valueOf(MetaContext.getCurrentTenantId())
                                    .equals(batch.tenant()),
                    "BATCH_OWNER");
            batch.valid();
            check(
                    batch.partitions() != null && batch.partitions().keySet().equals(codes),
                    "BATCH_SOURCES");
            for (var p : batch.partitions().values()) {
                check(
                        p != null
                                && p.origin() != null
                                && !p.origin().isBlank()
                                && p.low() >= 0
                                && p.high() >= p.low()
                                && p.rows() >= 0
                                && p.rows() <= DatasetReader.ROW_CAP
                                && p.sha256() != null
                                && p.sha256().matches("[a-f0-9]{64}"),
                        "BATCH_PARTITION");
            }
            return batch;
        } catch (SignatureException invalidSignature) {
            // Malformed points and non-matching signatures must have the same public diagnostic.
            throw new BusinessException(ResponseCode.BadParam, "BATCH_SIGNATURE");
        } catch (IOException | IllegalArgumentException | GeneralSecurityException e) {
            throw new BusinessException(ResponseCode.BadParam, "BATCH_INVALID");
        }
    }

    static class Proof {
        private final ObjectMapper json;
        private final MessageDigest digest;
        private long count;

        Proof(ObjectMapper json) {
            this.json = json;
            try {
                digest = MessageDigest.getInstance("SHA-256");
            } catch (NoSuchAlgorithmException e) {
                throw new IllegalStateException(e);
            }
        }

        void accept(Map<String, Object> row) {
            var normalized = new TreeMap<String, String>();
            row.forEach(
                    (key, value) ->
                            normalized.put(
                                    key,
                                    value instanceof BigDecimal d
                                            ? ReportCalendar.decimal(d)
                                            : Objects.toString(value, null)));
            try {
                digest.update(json.writeValueAsBytes(normalized));
            } catch (IOException e) {
                throw new IllegalStateException(e);
            }
            digest.update((byte) 10);
            count++;
        }

        void finish(Part p, NamedQueryDTO query) {
            check(
                    Objects.equals(query.getPid(), p.queryPid())
                            && Objects.equals(query.getCurrentVersion(), p.revision()),
                    "BATCH_REVISION");
            check(
                    count == p.rows()
                            && HexFormat.of().formatHex(digest.digest()).equals(p.sha256()),
                    "BATCH_DIGEST");
        }
    }

    Proof proof() {
        return new Proof(json);
    }
}
