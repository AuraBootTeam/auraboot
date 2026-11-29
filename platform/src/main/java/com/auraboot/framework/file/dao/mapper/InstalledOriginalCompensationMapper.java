package com.auraboot.framework.file.dao.mapper;

import com.auraboot.framework.file.service.InstalledOriginalCompensation.Ticket;
import com.auraboot.framework.file.service.InstalledOriginalCompensation.Relation;
import com.baomidou.mybatisplus.annotation.InterceptorIgnore;
import java.util.List;
import java.util.Map;
import org.apache.ibatis.annotations.*;

/** Infrastructure journal. Entry mutations carry tenant predicates; bounded maintenance inventory is host-only. */
@Mapper
@InterceptorIgnore(tenantLine="true")
public interface InstalledOriginalCompensationMapper {
    String TABLE="public.ab_installed_original_compensation";
    String COLUMNS="file_pid,tenant_id,installation_pid,root_model,root_pid,contract_id,output_key,"
            +"owner_xid::text AS owner_xid,cluster_id,database_oid::text AS database_oid,storage_type,storage_namespace,"
            +"storage_key,expected_sha256,expected_size,relation_model,relation_record,relation_field,relation_witnesses::text AS relation_witnesses,state";
    @Options(useCache=false,flushCache=Options.FlushCachePolicy.TRUE)
    @Select("SELECT pg_current_xact_id()::text AS xid,system_identifier::text AS cluster,"
            +"(SELECT oid::text FROM pg_database WHERE datname=current_database()) AS \"databaseOid\","
            +"pg_current_xact_id()::text || ':' || system_identifier::text || ':' || "
            +"(SELECT oid::text FROM pg_database WHERE datname=current_database()) || ':' || pg_backend_pid()::text AS connection FROM pg_control_system()")
    Map<String,Object> physicalOwner();
    @Options(useCache=false,flushCache=Options.FlushCachePolicy.TRUE)
    @Select("SELECT system_identifier::text AS cluster_id,(SELECT oid::text FROM pg_database WHERE datname=current_database()) AS database_oid FROM pg_control_system()")
    Map<String,Object> databaseIdentity();
    @Options(useCache=false,flushCache=Options.FlushCachePolicy.TRUE)
    @Select("SELECT count(*) FROM public.ab_file WHERE pid=#{filePid} OR file_name=#{key}")
    Long fileReferences(@Param("filePid")String filePid,@Param("key")String key);
    @Insert("INSERT INTO "+TABLE+" (file_pid,tenant_id,installation_pid,root_model,root_pid,contract_id,output_key,"
            +"owner_xid,cluster_id,database_oid,storage_type,storage_namespace,storage_key,expected_sha256,expected_size) "
            +"VALUES (#{t.filePid},#{t.ownership.tenantId},#{t.ownership.installationPid},#{t.ownership.rootModel},#{t.ownership.rootPid},"
            +"#{t.ownership.contractId},#{t.ownership.outputKey},CAST(#{t.owner.xid} AS xid8),#{t.owner.cluster},CAST(#{t.owner.databaseOid} AS oid),"
            +"#{t.storageType},#{t.namespace},#{t.key},#{t.ownership.sha256},#{t.ownership.sizeBytes})")
    int reserve(@Param("t")Ticket ticket);
    @Options(useCache=false,flushCache=Options.FlushCachePolicy.TRUE)
    @Select({"<script>SELECT "+COLUMNS+" FROM "+TABLE+" WHERE tenant_id=#{tenant} AND file_pid=#{filePid} FOR UPDATE",
            "<if test='skipLocked'> SKIP LOCKED</if></script>"})
    Map<String,Object> lock(@Param("tenant")long tenant,@Param("filePid")String filePid,@Param("skipLocked")boolean skipLocked);
    @Update("UPDATE "+TABLE+" SET relation_model=COALESCE(relation_model,#{r.model}),relation_record=COALESCE(relation_record,#{r.recordPid}),"
            +"relation_field=COALESCE(relation_field,#{r.field}),relation_witnesses=relation_witnesses || "
            +"jsonb_build_array(jsonb_build_object('model',CAST(#{r.model} AS text),'recordPid',CAST(#{r.recordPid} AS text),'field',CAST(#{r.field} AS text))),updated_at=clock_timestamp() "
            +"WHERE file_pid=#{t.filePid} AND tenant_id=#{t.ownership.tenantId} AND state='pending' AND jsonb_array_length(relation_witnesses)<16 "
            +"AND NOT relation_witnesses @> jsonb_build_array(jsonb_build_object('model',CAST(#{r.model} AS text),'recordPid',CAST(#{r.recordPid} AS text),'field',CAST(#{r.field} AS text)))")
    int attach(@Param("t")Ticket ticket,@Param("r")Relation relation);
    @Options(useCache=false,flushCache=Options.FlushCachePolicy.TRUE)
    @Select("SELECT "+COLUMNS+" FROM "+TABLE+" WHERE state='pending' AND file_pid>#{after} ORDER BY file_pid LIMIT #{limit}")
    List<Map<String,Object>> pending(@Param("after")String after,@Param("limit")int limit);
    @Options(useCache=false,flushCache=Options.FlushCachePolicy.TRUE)
    @Select("SELECT CASE WHEN CAST(#{xid} AS xid8) >= pg_snapshot_xmax(pg_current_snapshot()) THEN NULL ELSE pg_xact_status(CAST(#{xid} AS xid8)) END")
    String transactionStatus(@Param("xid")String xid);
    @Options(useCache=false,flushCache=Options.FlushCachePolicy.TRUE)
    @Select("SELECT count(*) FROM public.ab_file f WHERE f.tenant_id=#{t.ownership.tenantId} AND f.pid=#{t.filePid} AND f.file_name=#{t.key} "
            +"AND f.storage_type=#{t.storageType} AND f.file_size=#{t.ownership.sizeBytes} AND f.created_by=0 AND f.status='success' AND f.retention_locked=true AND f.deleted_flag=false "
            +"AND EXISTS (SELECT 1 FROM public.ab_file_relation r WHERE r.tenant_id=f.tenant_id AND r.file_id=f.id::text "
            +"AND r.entity_type=#{model} AND r.entity_id=#{record} AND r.field_name=#{field} AND r.deleted_flag=false)")
    Long retainedWitness(@Param("t")Ticket ticket,@Param("model")String model,@Param("record")String record,@Param("field")String field);
    @Update("UPDATE "+TABLE+" SET state=#{state},last_result=#{result},attempts=attempts+1,updated_at=clock_timestamp() "
            +"WHERE tenant_id=#{t.ownership.tenantId} AND file_pid=#{t.filePid} AND state='pending'")
    int outcome(@Param("t")Ticket ticket,@Param("state")String state,@Param("result")String result);
}
