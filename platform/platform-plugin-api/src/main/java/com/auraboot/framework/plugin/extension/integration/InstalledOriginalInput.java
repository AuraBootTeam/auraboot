package com.auraboot.framework.plugin.extension.integration;

import java.io.InputStream;
import java.util.Map;

/** Exact uploaded originals, reopenable only inside the current installed process. */
public interface InstalledOriginalInput {
    String SETTINGS_KEY="__installedOriginalInput";

    InstalledOriginalWriter.Original describe(String key);
    InputStream open(String key);

    static InstalledOriginalInput from(Map<String,Object> settings) {
        Object value=settings==null?null:settings.get(SETTINGS_KEY);
        if(value==null)return null;
        if(!(value instanceof InstalledOriginalInput input))throw new SecurityException("Invalid installed original input");
        return input;
    }

    record Contract(String id,Map<String,Long> maximumBytes) {
        public Contract {
            if(id==null || !id.matches("[a-z][a-z0-9.-]{1,99}\\.v[1-9][0-9]*")
                    || maximumBytes==null || maximumBytes.isEmpty() || maximumBytes.size()>4)
                throw new IllegalArgumentException("Invalid original submission contract");
            maximumBytes.forEach((key,limit)->{
                if(key==null || !key.matches("[a-z][a-z0-9-]{0,63}")
                        || limit==null || limit<1 || limit>(1L<<30))
                    throw new IllegalArgumentException("Invalid original submission key or bound");
            });
            maximumBytes=Map.copyOf(maximumBytes);
        }
    }
}
