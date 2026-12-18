package com.auraboot.framework.bi.report.dataset;

import static com.auraboot.framework.bi.report.dataset.DatasetValues.check;

import java.io.*;
import java.math.*;
import java.nio.ByteBuffer;
import java.nio.channels.FileChannel;
import java.nio.file.*;
import java.security.*;
import java.util.*;

import javax.crypto.*;
import javax.crypto.spec.GCMParameterSpec;

/** One snapshot only. Runs are authenticated by position and replayed in first-seen order. */
final class PartialStore implements AutoCloseable {
    private static final int WINDOW = 1024;
    private final Map<BigInteger, SharedRow.Part> delta = new LinkedHashMap<>();
    private final String op;
    private final int limit;
    private FileChannel file;
    private SecretKey key;
    private int runs;
    private long bytes;

    PartialStore(String op, int limit) {
        this.op = op;
        this.limit = limit;
    }

    long bytes() {
        return bytes;
    }

    int runs() {
        return runs;
    }

    void add(BigInteger bucket, SharedRow.Part part) {
        if (delta.size() == WINDOW && !delta.containsKey(bucket)) spill();
        merge(delta, bucket, part);
    }

    private void merge(
            Map<BigInteger, SharedRow.Part> target, BigInteger bucket, SharedRow.Part part) {
        target.computeIfAbsent(bucket, k -> new SharedRow.Part(op)).merge(part);
        check(target.size() <= limit, "PREP_GROUP_LIMIT");
    }

    private byte[] crypt(int mode, int run, byte[] payload) throws GeneralSecurityException {
        var cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(
                mode, key, new GCMParameterSpec(128, ByteBuffer.allocate(12).putInt(run).array()));
        return cipher.doFinal(payload);
    }

    private void spill() {
        try {
            if (file == null) {
                key = KeyGenerator.getInstance("AES").generateKey();
                Path p = Files.createTempFile("report-state-", ".tmp");
                try {
                    file =
                            FileChannel.open(
                                    p,
                                    StandardOpenOption.READ,
                                    StandardOpenOption.WRITE,
                                    StandardOpenOption.DELETE_ON_CLOSE);
                } finally {
                    Files.deleteIfExists(p);
                }
            }
            var buffer = new ByteArrayOutputStream();
            var out = new DataOutputStream(buffer);
            for (var e : delta.entrySet()) {
                var p = e.getValue();
                out.writeUTF(e.getKey().toString());
                out.writeUTF(p.numerator.toString());
                out.writeUTF(p.denominator.toString());
                out.writeUTF(p.bound == null ? "" : p.bound.toString());
            }
            var encrypted = crypt(Cipher.ENCRYPT_MODE, runs++, buffer.toByteArray());
            bytes += 4 + encrypted.length;
            check(bytes <= 128L * 1024 * 1024, "PREP_DISK_LIMIT");
            var block =
                    ByteBuffer.allocate(4 + encrypted.length)
                            .putInt(encrypted.length)
                            .put(encrypted)
                            .flip();
            while (block.hasRemaining()) file.write(block);
            delta.clear();
        } catch (IOException | GeneralSecurityException e) {
            throw new IllegalStateException("Partial spill failed", e);
        }
    }

    Map<BigInteger, SharedRow.Part> finish() {
        if (file == null) return delta;
        var result = new LinkedHashMap<BigInteger, SharedRow.Part>();
        try {
            file.position(0);
            var in = new DataInputStream(java.nio.channels.Channels.newInputStream(file));
            for (int i = 0; i < runs; i++) {
                int length = in.readInt();
                check(length >= 16 && length <= 4194304, "PREP_RUN_SIZE");
                var block =
                        new DataInputStream(
                                new ByteArrayInputStream(
                                        crypt(Cipher.DECRYPT_MODE, i, in.readNBytes(length))));
                for (int j = 0; j < WINDOW; j++) {
                    var bucket = new BigInteger(block.readUTF());
                    var p = new SharedRow.Part(op);
                    p.numerator = new BigDecimal(block.readUTF());
                    p.denominator = new BigDecimal(block.readUTF());
                    var bound = block.readUTF();
                    if (!bound.isEmpty()) p.bound = new BigDecimal(bound);
                    merge(result, bucket, p);
                }
            }
            delta.forEach((k, p) -> merge(result, k, p));
            return result;
        } catch (IOException | GeneralSecurityException e) {
            throw new IllegalStateException("Partial replay failed", e);
        }
    }

    public void close() {
        try {
            if (file != null) file.close();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }
}
