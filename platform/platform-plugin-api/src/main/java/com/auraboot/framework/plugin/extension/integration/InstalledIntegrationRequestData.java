package com.auraboot.framework.plugin.extension.integration;

import java.util.Map;

/** Current authenticated process's immutable persisted business input, never a read or write grant. */
public interface InstalledIntegrationRequestData {
    String SETTINGS_KEY="__installedIntegrationRequestData";
    Map<String,Object> read();
    static InstalledIntegrationRequestData from(Map<String,Object> settings) {
        Object value=settings==null?null:settings.get(SETTINGS_KEY);
        if(value==null)return null;
        if(!(value instanceof InstalledIntegrationRequestData data))throw new SecurityException("Invalid installed request reader");
        return data;
    }
}
