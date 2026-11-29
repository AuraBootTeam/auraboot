package com.auraboot.framework.plugin.extension.integration;

import java.util.Map;
import java.util.Objects;

/** Host-owned, one-original response. No response stream, arbitrary URL or storage path is exposed. */
public interface InstalledOriginalTransfer {
    String SETTINGS_KEY = "__installedOriginalTransfer";
    Request request();
    void write(Original original);

    static InstalledOriginalTransfer from(Map<String,Object> settings) {
        Object value = settings == null ? null : settings.get(SETTINGS_KEY);
        if (value == null) return null;
        if (!(value instanceof InstalledOriginalTransfer transfer)) throw new SecurityException("Invalid original transfer capability");
        return transfer;
    }

    enum SelectorType { PUBLIC_PID, NAME }

    record Contract(String id, Map<String,SelectorType> selectors, long maxBytes) {
        public Contract {
            if (id == null || !id.matches("[a-z][a-z0-9.-]{1,99}\\.v[1-9][0-9]*")
                    || selectors == null || selectors.isEmpty() || selectors.size() > 8
                    || maxBytes < 1 || maxBytes > (1L << 30)) throw new IllegalArgumentException("Invalid original transfer contract");
            selectors.forEach((key,type)->{
                if (key == null || !key.matches("[a-z][a-zA-Z0-9]{0,63}") || type == null)
                    throw new IllegalArgumentException("Invalid original selector declaration");
            });
            selectors = Map.copyOf(selectors);
        }
        public Map<String,String> validate(Map<String,String> values) {
            if (values == null || !values.keySet().equals(selectors.keySet())) throw new SecurityException("Exact original selectors required");
            values.forEach((key,value)->{
                String pattern = selectors.get(key) == SelectorType.PUBLIC_PID
                        ? "[0-7][0-9A-HJKMNP-TV-Z]{25}" : "[A-Za-z][A-Za-z0-9_.-]{0,127}";
                if (value == null || !value.matches(pattern)) throw new SecurityException("Invalid original selector");
            });
            return Map.copyOf(values);
        }
    }
    record Request(String contractId, String recordPid, Map<String,String> selectors) {
        public Request { Objects.requireNonNull(contractId); Objects.requireNonNull(recordPid); selectors = Map.copyOf(selectors); }
    }
    record Original(String recordPid, String filePid, String sha256, long sizeBytes, String filename, String mediaType) {
        public Original {
            if (recordPid == null || !recordPid.matches("[A-Za-z0-9_-]{1,100}")
                    || filePid == null || !filePid.matches("[0-7][0-9A-HJKMNP-TV-Z]{25}")
                    || sha256 == null || !sha256.matches("sha256:[0-9a-f]{64}")
                    || sizeBytes < 1 || sizeBytes > (1L << 30)
                    || filename == null || !filename.matches("[A-Za-z0-9][A-Za-z0-9_.-]{0,99}")
                    || mediaType == null || !java.util.Set.of("application/octet-stream","application/gzip","application/json").contains(mediaType))
                throw new IllegalArgumentException("Invalid retained original response");
        }
    }
}
