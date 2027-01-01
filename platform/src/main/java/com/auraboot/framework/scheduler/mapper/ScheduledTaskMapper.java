package com.auraboot.framework.scheduler.mapper;

import com.auraboot.framework.scheduler.entity.ScheduledTask;
import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import org.apache.ibatis.annotations.*;

import java.time.Instant;
import java.util.List;

/**
 * Mapper for ScheduledTask entity.
 *
 * @since 5.1.0
 */
@Mapper
public interface ScheduledTaskMapper extends BaseMapper<ScheduledTask> {

    @Select("SELECT * FROM ab_scheduled_task WHERE pid = #{pid}")
    ScheduledTask findByPid(@Param("pid") String pid);

    @Select("SELECT * FROM ab_scheduled_task WHERE enabled = TRUE AND scheduler_type <> 'cluster' ORDER BY created_at")
    List<ScheduledTask> findAllEnabled();

    @Select("SELECT * FROM ab_scheduled_task ORDER BY created_at DESC")
    List<ScheduledTask> findAll();

    @Select("""
        SELECT count(*) FROM ab_scheduled_task WHERE pid=#{pid} AND definition_revision=#{revision}
          AND enabled AND scheduler_type='local' AND external_job_id IS NULL AND NOT sharding_enabled
        """)
    @Options(useCache = false, flushCache = Options.FlushCachePolicy.TRUE)
    int currentLocal(@Param("pid") String pid, @Param("revision") long revision);

    @Update("""
        UPDATE ab_scheduled_task SET name=#{name}, description=#{description}, task_type=#{taskType},
            cron_expression=#{cronExpression}, timezone=#{timezone}, interval_ms=#{intervalMs},
            next_run_at=#{nextRunAt}, handler_bean=#{handlerBean}, handler_method=#{handlerMethod},
            params=CAST(#{params} AS jsonb), max_retries=#{maxRetries}, timeout_ms=#{timeoutMs},
            enabled=#{enabled}, updated_at=clock_timestamp()
        WHERE pid=#{pid} AND definition_revision=#{definitionRevision} AND scheduler_type <> 'cluster'
        """)
    int editDefinition(ScheduledTask task);

    @Update("""
        UPDATE ab_scheduled_task SET enabled=#{enabled}, updated_at=clock_timestamp()
        WHERE pid=#{pid} AND definition_revision=#{revision} AND scheduler_type <> 'cluster'
        """)
    int updateEnabled(@Param("pid") String pid, @Param("enabled") boolean enabled, @Param("revision") long revision);

    @Update("""
        UPDATE ab_scheduled_task SET last_run_at=#{finished}
        WHERE pid=#{pid} AND definition_revision=#{revision}
          AND (last_run_at IS NULL OR last_run_at < #{finished})
        """)
    int recordCompletion(@Param("pid") String pid, @Param("revision") long revision,
                         @Param("finished") Instant finished);

    @Update("""
        UPDATE ab_scheduled_task SET scheduler_type='xxl', external_executor_app=#{app},
            external_sync_status='pending', external_sync_error=NULL
        WHERE pid=#{pid} AND definition_revision=#{revision} AND enabled AND scheduler_type IN ('local','xxl')
        """)
    int bindExternal(@Param("pid") String pid, @Param("revision") long revision, @Param("app") String app);

    @Update("""
        UPDATE ab_scheduled_task SET external_job_id=#{externalJobId},
          external_sync_status=#{externalSyncStatus}, external_sync_error=#{externalSyncError}
        WHERE pid=#{pid} AND definition_revision=#{definitionRevision} AND scheduler_type='xxl'
          AND enabled=#{enabled} AND external_executor_app=#{externalExecutorApp}
        """)
    int recordExternalState(ScheduledTask task);

    @Delete("DELETE FROM ab_scheduled_task WHERE pid=#{pid} AND definition_revision=#{revision} AND scheduler_type <> 'cluster'")
    int deleteDefinition(@Param("pid") String pid, @Param("revision") long revision);

    // System bootstrap only, in an explicitly unfiltered scheduler scope.
    @Insert("""
        INSERT INTO ab_scheduled_task(pid,name,description,task_type,cron_expression,interval_ms,
                                      handler_bean,handler_method,enabled)
        SELECT #{pid},#{name},#{description},#{taskType},#{cronExpression},#{intervalMs},
               #{handlerBean},#{handlerMethod},TRUE
        WHERE NOT EXISTS (SELECT 1 FROM ab_schedule_definition_change WHERE task_pid=#{pid})
        ON CONFLICT (pid) DO NOTHING
        """)
    int initializeSystemTask(ScheduledTask task);
}
