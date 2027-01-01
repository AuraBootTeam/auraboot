package com.auraboot.framework.meta.mapper;

import com.auraboot.framework.meta.entity.AsyncTask;
import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import org.apache.ibatis.annotations.Delete;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Options;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

import java.util.List;

/**
 * Mapper for ab_async_task table.
 */
@Mapper
public interface AsyncTaskMapper extends BaseMapper<AsyncTask> {

    @Select("SELECT * FROM ab_async_task WHERE task_code = #{taskCode}")
    AsyncTask findByTaskCode(@Param("taskCode") String taskCode);

    @Select("SELECT * FROM ab_async_task WHERE status = 'pending' ORDER BY priority ASC, created_at ASC LIMIT #{limit}")
    List<AsyncTask> findPendingTasks(@Param("limit") int limit);

    @Update("""
            UPDATE ab_async_task SET status='running', started_at=clock_timestamp(),
              execution_token=#{token}, lease_until=clock_timestamp() + interval '90 seconds'
            WHERE id=#{id} AND tenant_id=#{tenantId} AND status='pending'
            """)
    int claimPending(@Param("id") Long id, @Param("tenantId") Long tenantId, @Param("token") String token);

    /**
     * Replace a single expired attempt after the caller reconciles the effect and
     * authorizes replay. Never use this as a discovery query or to reclaim unknown effects.
     * Compare the observed input, actor, retry budget and attempt in the same write.
     */
    @Options(timeout=1)
    @Update("""
            UPDATE ab_async_task SET execution_token=#{replacement}, started_at=clock_timestamp(),
                lease_until=clock_timestamp()+interval '90 seconds', retry_count=retry_count+1
            WHERE tenant_id=#{seen.tenantId} AND id=#{seen.id} AND task_code=#{seen.taskCode}
              AND task_type=#{seen.taskType} AND created_by=#{seen.createdBy}
              AND input_params IS NOT DISTINCT FROM CAST(#{seen.inputParams,typeHandler=com.auraboot.framework.application.typehandler.JsonNodeTypeHandler,jdbcType=OTHER} AS jsonb)
              AND status='running' AND execution_token=#{seen.executionToken}
              AND execution_token<>#{replacement} AND length(trim(#{replacement}))>0
              AND lease_until=#{seen.leaseUntil} AND lease_until<=clock_timestamp()
              AND retry_count=#{seen.retryCount}
              AND max_retries=#{seen.maxRetries} AND retry_count<max_retries
            """)
    int replaceExpiredAttempt(@Param("seen") AsyncTask seen, @Param("replacement") String replacement);

    @Select("""
            SELECT created_by=#{actor} AND task_type='command-handler' AND
                   input_params=CAST(#{input,typeHandler=com.auraboot.framework.application.typehandler.JsonNodeTypeHandler,jdbcType=OTHER} AS jsonb)
            FROM ab_async_task WHERE tenant_id=#{tenant} AND task_code=#{code}
            """)
    @Options(useCache=false, flushCache=Options.FlushCachePolicy.TRUE)
    Boolean matchesChild(@Param("tenant") Long tenant, @Param("actor") Long actor,
            @Param("code") String code, @Param("input") com.fasterxml.jackson.databind.JsonNode input);

    @Select("""
            SELECT EXISTS (SELECT 1 FROM ab_async_task_archive WHERE tenant_id=#{tenant} AND task_code=#{code})
            """)
    boolean archived(@Param("tenant") Long tenant,@Param("code") String code);

    String RECLAIMABLE = """
            status IN ('completed','failed','cancelled') AND execution_token IS NULL AND lease_until IS NULL
            AND checkpoint_at IS NULL AND input_params->'checkpointParent' IS NULL
            AND NOT EXISTS (SELECT 1 FROM ab_async_task child WHERE child.tenant_id=ab_async_task.tenant_id
                    AND child.task_type='command-handler'
                    AND child.input_params->'checkpointParent'->>'taskCode'=ab_async_task.task_code)
            """;

    @Delete("DELETE FROM ab_async_task WHERE id=#{id} AND tenant_id=#{tenant} AND task_code=#{code} AND " + RECLAIMABLE)
    int deleteUnprotected(@Param("id") Long id,@Param("tenant") Long tenant,@Param("code") String code);

    @Delete("DELETE FROM ab_async_task WHERE created_at < clock_timestamp()-interval '7 days' AND " + RECLAIMABLE)
    int cleanupUnprotected();

    /** A token-filtered UPDATE alone can miss an in-flight claim under READ COMMITTED.
     * Lock by identity first. A busy row must not block the scheduler that renews other leases. */
    @Options(useCache = false, flushCache = Options.FlushCachePolicy.TRUE)
    @Select("""
            SELECT id FROM ab_async_task WHERE id=#{id} AND tenant_id=#{tenantId} FOR UPDATE NOWAIT
            """)
    Long probeClaim(@Param("id") Long id, @Param("tenantId") Long tenantId);

    /** Only a claim whose handler never started may be handed back. */
    @Update("""
            UPDATE ab_async_task SET status='pending', started_at=NULL, execution_token=NULL, lease_until=NULL
            WHERE id=#{id} AND tenant_id=#{tenantId} AND execution_token=#{token} AND status='running'
            """)
    int releaseUnstarted(@Param("id") Long id, @Param("tenantId") Long tenantId, @Param("token") String token);

    @Update("""
            UPDATE ab_async_task SET lease_until=clock_timestamp() + interval '90 seconds'
            WHERE id=#{id} AND tenant_id=#{tenantId} AND execution_token=#{token}
              AND status='running' AND lease_until > clock_timestamp()
            """)
    @Options(timeout=1)
    int renewLease(@Param("id") Long id, @Param("tenantId") Long tenantId, @Param("token") String token);

    @Update("""
            UPDATE ab_async_task SET status='pending', started_at=NULL, execution_token=NULL, lease_until=NULL
            WHERE status='running' AND execution_token IS NOT NULL AND lease_until <= clock_timestamp()
              AND task_type IN ('command-handler','domain-export') AND input_params->>'resumeOnRestart'='true'
            """)
    int requeueExpiredResumableTasks();

    @Select("SELECT * FROM ab_async_task WHERE status='pending' AND task_type IN ('command-handler','domain-export') AND input_params->>'resumeOnRestart'='true' ORDER BY priority, created_at LIMIT #{limit}")
    List<AsyncTask> findResumablePendingTasks(@Param("limit") int limit);

    @Update("""
            UPDATE ab_async_task SET progress=#{progress}, progress_message=#{message}
            WHERE id=#{id} AND tenant_id=#{tenantId} AND execution_token=#{token}
              AND status='running' AND lease_until > clock_timestamp()
            """)
    int updateOwnedProgress(@Param("id") Long id, @Param("tenantId") Long tenantId,
                            @Param("token") String token, @Param("progress") int progress,
                            @Param("message") String message);

    /** Short joined command only. The input used for authorization must still be the claimed row. */
    @Select("""
            SELECT id FROM ab_async_task WHERE id=#{id} AND tenant_id=#{tenant} AND created_by=#{actor}
              AND task_type='command-handler' AND task_code=#{code} AND execution_token=#{token}
              AND status='running' AND lease_until>clock_timestamp()+interval '21 seconds'
              AND input_params=CAST(#{input,typeHandler=com.auraboot.framework.application.typehandler.JsonNodeTypeHandler,jdbcType=OTHER} AS jsonb)
              FOR UPDATE
            """)
    @Options(useCache=false, flushCache=Options.FlushCachePolicy.TRUE, timeout=1)
    Long lockPipelineExecution(@Param("id") Long id,@Param("tenant") Long tenant,@Param("actor") Long actor,
                               @Param("code") String code,@Param("token") String token,
                               @Param("input") com.fasterxml.jackson.databind.JsonNode input);

    @Select("""
            SELECT id FROM ab_async_task WHERE id=#{id} AND tenant_id=#{tenantId} AND execution_token=#{token}
                AND status='running' AND lease_until>clock_timestamp() FOR UPDATE
            """)
    @Options(useCache=false, flushCache=Options.FlushCachePolicy.TRUE, timeout=1)
    Long lockOwnedExecution(@Param("id") Long id,@Param("tenantId") Long tenantId,@Param("token") String token);

    @Select("""
            SELECT id FROM ab_async_task WHERE id=#{id} AND tenant_id=#{tenantId} AND execution_token=#{token}
              AND status='running' AND lease_until>clock_timestamp()
            """)
    @Options(useCache=false, flushCache=Options.FlushCachePolicy.TRUE, timeout=1)
    Long liveExecution(@Param("id") Long id,@Param("tenantId") Long tenantId,@Param("token") String token);

    @Update("""
            UPDATE ab_async_task SET status=#{task.status}, progress=#{task.progress},
              progress_message=#{task.progressMessage}, error_message=#{task.errorMessage},
              result_data=#{task.resultData,typeHandler=com.auraboot.framework.application.typehandler.JsonNodeTypeHandler,jdbcType=OTHER},
              retry_count=GREATEST(retry_count,#{task.retryCount}), completed_at=#{task.completedAt}, cancelled_at=#{task.cancelledAt},
              execution_token=NULL, lease_until=NULL
            WHERE id=#{task.id} AND tenant_id=#{task.tenantId} AND execution_token=#{task.executionToken}
              AND status='running' AND lease_until > clock_timestamp()
            """)
    int finishOwned(@Param("task") AsyncTask task);

    @Update("""
            UPDATE ab_async_task SET status='cancelled', cancelled_at=clock_timestamp(),
              execution_token=NULL, lease_until=NULL
            WHERE id=#{id} AND tenant_id=#{tenantId} AND status=#{status}
              AND ((status='pending' AND execution_token IS NULL AND CAST(#{token} AS text) IS NULL)
                OR (status='running' AND execution_token=#{token}))
            """)
    int cancelActive(@Param("id") Long id, @Param("tenantId") Long tenantId,
                     @Param("status") String status, @Param("token") String token);

    @Update("""
            UPDATE ab_async_task SET checkpoint_at=clock_timestamp()
            WHERE id=#{id} AND tenant_id=#{tenantId} AND execution_token=#{token}
              AND status='running' AND lease_until>clock_timestamp()
            """)
    int checkpointOwned(@Param("id") Long id, @Param("tenantId") Long tenantId, @Param("token") String token);

    @Update("""
            UPDATE ab_async_task SET status='failed', completed_at=clock_timestamp(),
              error_message='Execution lease expired; explicit retry required', execution_token=NULL, lease_until=NULL
            WHERE status='running' AND execution_token IS NOT NULL AND lease_until <= clock_timestamp()
              AND NOT (task_type IN ('command-handler','domain-export') AND COALESCE(input_params->>'resumeOnRestart','false')='true')
            """)
    int failExpiredTasks();
}
