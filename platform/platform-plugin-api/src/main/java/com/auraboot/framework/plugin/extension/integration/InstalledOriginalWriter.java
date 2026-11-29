package com.auraboot.framework.plugin.extension.integration;

import java.io.InputStream;
import java.util.Map;
import java.util.Set;
import java.util.List;

/** Default-off host writer for new, retained originals in one installed process transaction. */
public interface InstalledOriginalWriter {
    String SETTINGS_KEY="__installedOriginalWriter";
    /** Consumes and closes the input. Only the host may assign file, record and tenant identities. */
    Stored store(Original original, Map<String,Object> values, InputStream input);
    /** One new physical original shared by bounded new records; never accepts an existing file identity. */
    default List<Stored> storeShared(Original original,List<Map<String,Object>> values,InputStream input) {
        if(values!=null && values.size()==1)return List.of(store(original,values.getFirst(),input));
        try(input){throw new SecurityException("Shared original writes are unavailable on this host");}
        catch(java.io.IOException failure){throw new java.io.UncheckedIOException(failure);}
    }
    static InstalledOriginalWriter from(Map<String,Object> settings) {
        Object value=settings==null?null:settings.get(SETTINGS_KEY);
        if(value==null)return null;
        if(!(value instanceof InstalledOriginalWriter writer))throw new SecurityException("Invalid installed original writer");
        return writer;
    }
    record Contract(String id,String model,String fileField,String digestField,String sizeField,
                    Set<String> valueFields,long maxBytes,int maxOutputs) {
        public Contract {
            if(id==null || !id.matches("[a-z][a-z0-9.-]{1,99}\\.v[1-9][0-9]*") || maxBytes<1 || maxBytes>(1L<<30)
                    || maxOutputs<1 || maxOutputs>16 || valueFields==null || valueFields.size()>32)throw new IllegalArgumentException("Invalid original writer contract");
            for(String field:new String[]{model,fileField,digestField,sizeField})identifier(field);
            if(Set.of(fileField,digestField,sizeField).size()!=3)throw new IllegalArgumentException("Distinct original fields required");
            valueFields.forEach(InstalledOriginalWriter::identifier);
            if(valueFields.stream().anyMatch(field->Set.of(fileField,digestField,sizeField,"pid","id","tenant_id","created_by","updated_by","row_version","deleted_flag","created_at","updated_at").contains(field)))throw new IllegalArgumentException("Host-owned original fields cannot be supplied");
            valueFields=Set.copyOf(valueFields);
        }
    }
    record Original(String key,String filename,String mediaType,long sizeBytes,String sha256) {
        public Original {
            if(key==null || !key.matches("[a-z][a-z0-9-]{0,63}") || filename==null || !filename.matches("[A-Za-z0-9][A-Za-z0-9_.-]{0,99}")
                    || !Set.of("application/octet-stream","application/gzip","application/json").contains(mediaType==null?"":mediaType)
                    || sizeBytes<1 || sizeBytes>(1L<<30) || sha256==null || !sha256.matches("sha256:[a-f0-9]{64}"))throw new IllegalArgumentException("Exact bounded output original required");
        }
    }
    record Stored(String recordPid,String filePid,String sha256,long sizeBytes) { }
    private static void identifier(String value) {
        if(value==null || !value.matches("[a-z][a-z0-9_]{1,99}"))throw new IllegalArgumentException("Invalid original field");
    }
}
