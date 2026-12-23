package com.auraboot.framework.meta.mapper;

import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Options;

@Mapper
public interface MetadataRevisionMapper {
    @Select("SELECT COALESCE((SELECT revision FROM ab_metadata_cache_revision WHERE tenant_id=#{tenant}), 0)")
    @Options(useCache = false, flushCache = Options.FlushCachePolicy.TRUE)
    long current(@Param("tenant") long tenant);
}
