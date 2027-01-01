package com.auraboot.framework.meta.mapper;

import com.auraboot.framework.meta.entity.IdempotencyRecord;
import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import org.apache.ibatis.annotations.*;

/**
 * Idempotency Record Mapper
 *
 * @author AuraBoot Team
 * @since 2.3.0
 */
@Mapper
public interface IdempotencyRecordMapper extends BaseMapper<IdempotencyRecord> {

    @Select("SELECT * FROM ab_idempotency_record WHERE tenant_id = #{tenantId} AND client_request_id = #{clientRequestId} AND expires_at > NOW()")
    IdempotencyRecord findByClientRequestId(@Param("tenantId") Long tenantId, @Param("clientRequestId") String clientRequestId);

    @Select("""
        SELECT id FROM ab_idempotency_record
        WHERE tenant_id=#{tenantId} AND client_request_id=#{storageKey}
          AND command_code=#{operation} AND status='processing' AND expires_at > NOW()
        """)
    Long processingClaimId(@Param("tenantId") Long tenantId, @Param("storageKey") String storageKey,
                           @Param("operation") String operation);

    @Delete("""
        DELETE FROM ab_idempotency_record
        WHERE tenant_id = #{tenantId}
          AND client_request_id = #{clientRequestId}
          AND expires_at <= NOW()
        """)
    int deleteExpiredByClientRequestId(
            @Param("tenantId") Long tenantId,
            @Param("clientRequestId") String clientRequestId);

    @Insert("""
        INSERT INTO ab_idempotency_record
        (tenant_id, client_request_id, request_hash, command_code, outcome, status, expires_at, created_at)
        VALUES
        (#{tenantId}, #{clientRequestId}, #{requestHash}, #{commandCode},
         #{outcome, typeHandler=com.auraboot.framework.application.database.mybatis.JsonbStringTypeHandler},
         #{status}, #{expiresAt}, #{createdAt})
        ON CONFLICT (tenant_id, client_request_id) DO NOTHING
        """)
    @Options(useGeneratedKeys = true, keyProperty = "id")
    int insertIdempotent(IdempotencyRecord record);

    /** PostgreSQL infinity is an explicit retained replay fence; no schema or artificial date. */
    @Insert("""
        INSERT INTO ab_idempotency_record
        (tenant_id, client_request_id, request_hash, command_code, outcome, status, expires_at, created_at)
        VALUES
        (#{tenantId}, #{clientRequestId}, #{requestHash}, #{commandCode},
         #{outcome, typeHandler=com.auraboot.framework.application.database.mybatis.JsonbStringTypeHandler},
         #{status}, 'infinity'::timestamptz, #{createdAt})
        ON CONFLICT (tenant_id, client_request_id) DO NOTHING
        """)
    @Options(useGeneratedKeys = true, keyProperty = "id")
    int insertRetainedIdempotent(IdempotencyRecord record);

    @Select("SELECT * FROM ab_idempotency_record WHERE tenant_id=#{tenantId} AND client_request_id=#{clientRequestId} AND expires_at='infinity'::timestamptz")
    IdempotencyRecord findRetainedByClientRequestId(@Param("tenantId") Long tenantId,
            @Param("clientRequestId") String clientRequestId);

    @Update("""
        UPDATE ab_idempotency_record
        SET outcome = #{outcome, typeHandler=com.auraboot.framework.application.database.mybatis.JsonbStringTypeHandler},
            status = 'completed'
        WHERE tenant_id = #{tenantId}
          AND client_request_id = #{clientRequestId}
          AND command_code = #{commandCode}
          AND request_hash = #{requestHash}
          AND status = 'processing'
        """)
    int completeClaim(
            @Param("tenantId") Long tenantId,
            @Param("clientRequestId") String clientRequestId,
            @Param("commandCode") String commandCode,
            @Param("requestHash") String requestHash,
            @Param("outcome") String outcome);

    @Delete("DELETE FROM ab_idempotency_record WHERE expires_at < NOW()")
    int deleteExpired();
}
