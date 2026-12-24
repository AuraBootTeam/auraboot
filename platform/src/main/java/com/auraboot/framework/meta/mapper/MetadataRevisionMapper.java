package com.auraboot.framework.meta.mapper;

import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Options;

@Mapper
public interface MetadataRevisionMapper {
    record Entry(String scopeKey, long revision) {}

    @Select("""
            SELECT COALESCE((SELECT revision FROM ab_metadata_scope_revision
                WHERE tenant_id=#{tenant} AND scope_key=#{key}), 0)
            """)
    @Options(useCache = false, flushCache = Options.FlushCachePolicy.TRUE)
    long current(@Param("tenant") long tenant, @Param("key") String key);

    @Select("""
            SELECT scope_key AS "scopeKey", revision FROM ab_metadata_scope_revision
            WHERE tenant_id=#{tenant}
            """)
    @Options(useCache = false, flushCache = Options.FlushCachePolicy.TRUE)
    java.util.List<Entry> catalog(@Param("tenant") long tenant);
}
