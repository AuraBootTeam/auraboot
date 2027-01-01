package com.auraboot.framework.webhook.mapper;

import com.auraboot.framework.webhook.entity.WebhookDeliveryLog;
import com.auraboot.framework.webhook.entity.WebhookSubscription;
import com.baomidou.mybatisplus.annotation.InterceptorIgnore;
import com.baomidou.mybatisplus.core.mapper.BaseMapper;
import org.apache.ibatis.annotations.Mapper;
import org.apache.ibatis.annotations.Param;
import org.apache.ibatis.annotations.Select;
import org.apache.ibatis.annotations.Update;

import java.time.Instant;
import java.util.List;

/**
 * Mapper for WebhookDeliveryLog entity.
 *
 * @since 5.1.0
 */
@Mapper
@InterceptorIgnore(tenantLine = "true")
public interface WebhookDeliveryLogMapper extends BaseMapper<WebhookDeliveryLog> {
    @org.apache.ibatis.annotations.Insert("""
            INSERT INTO ab_webhook_receiver_lane(tenant_id, receiver_key)
            VALUES(#{tenantId}, #{receiverKey}) ON CONFLICT DO NOTHING
            """)
    int registerReceiver(@Param("tenantId") Long tenantId, @Param("receiverKey") String receiverKey);

    @Select("SELECT clock_timestamp()")
    @org.apache.ibatis.annotations.Options(useCache = false,
            flushCache = org.apache.ibatis.annotations.Options.FlushCachePolicy.TRUE)
    Instant writerTime();

    // All workers use the writer clock. Keep the explicit deadline for callers that supply a shorter lease.
    @org.apache.ibatis.annotations.Options(flushCache = org.apache.ibatis.annotations.Options.FlushCachePolicy.TRUE,
            useCache = false)
    @Select(value = """
            WITH candidates AS MATERIALIZED (
                SELECT l.tenant_id, l.receiver_key FROM ab_webhook_receiver_lane l
                WHERE (l.lease_until IS NULL OR l.lease_until < clock_timestamp())
                  AND l.ready_at <= clock_timestamp()
                  AND EXISTS (SELECT 1 FROM ab_webhook_delivery_log d
                      WHERE d.tenant_id=l.tenant_id AND d.receiver_key=l.receiver_key
                        AND ((d.delivery_status='pending' AND d.next_retry_at<=clock_timestamp())
                          OR (d.delivery_status='processing' AND d.lease_until<clock_timestamp())))
                ORDER BY l.last_claimed_at, l.tenant_id, l.receiver_key
                FOR UPDATE OF l SKIP LOCKED LIMIT #{limit}
            ), lanes AS (
                UPDATE ab_webhook_receiver_lane l
                SET lease_token=#{leaseToken}, lease_until=least(#{leaseUntil}::timestamptz,
                    clock_timestamp()+interval '90 seconds'), last_claimed_at=clock_timestamp()
                FROM candidates c WHERE l.tenant_id=c.tenant_id AND l.receiver_key=c.receiver_key
                  AND (l.lease_until IS NULL OR l.lease_until<clock_timestamp())
                RETURNING l.tenant_id,l.receiver_key,l.lease_until
            ), attempts AS (
                SELECT selected.id,l.lease_until FROM lanes l CROSS JOIN LATERAL (
                    SELECT d.id FROM ab_webhook_delivery_log d
                    WHERE d.tenant_id=l.tenant_id AND d.receiver_key=l.receiver_key
                      AND ((d.delivery_status='pending' AND d.next_retry_at<=clock_timestamp())
                        OR (d.delivery_status='processing' AND d.lease_until<clock_timestamp()))
                    ORDER BY d.created_at,d.id FOR UPDATE OF d SKIP LOCKED LIMIT 1
                ) selected
            ), charged AS (
                SELECT a.id,a.lease_until,
                    CASE WHEN d.delivery_status='processing' THEN least(d.retry_count::bigint+1,2147483647)::int
                         ELSE d.retry_count END AS retries
                FROM attempts a JOIN ab_webhook_delivery_log d ON d.id=a.id
            ), claimed AS (
                UPDATE ab_webhook_delivery_log d
                SET delivery_status=CASE WHEN c.retries>=greatest(1,d.max_retries) THEN 'dead_letter' ELSE 'processing' END,
                    retry_count=c.retries,
                    lease_owner=CASE WHEN c.retries<greatest(1,d.max_retries) THEN #{leaseOwner} END,
                    lease_token=CASE WHEN c.retries<greatest(1,d.max_retries) THEN #{leaseToken} END,
                    lease_until=CASE WHEN c.retries<greatest(1,d.max_retries) THEN c.lease_until END,
                    error_message=CASE WHEN d.delivery_status='processing' THEN 'Expired attempt, delivery outcome unknown'
                                       ELSE d.error_message END,
                    last_attempt_at=clock_timestamp(),updated_at=clock_timestamp()
                FROM charged c WHERE d.id=c.id AND c.lease_until>clock_timestamp()
                  AND ((d.delivery_status='pending' AND d.next_retry_at<=clock_timestamp())
                    OR (d.delivery_status='processing' AND d.lease_until<clock_timestamp()))
                RETURNING d.*
            )
            SELECT * FROM claimed WHERE delivery_status='processing'
            """, affectData = true)
    List<WebhookDeliveryLog> claimReady(@Param("limit") int limit,
                                        @Param("leaseOwner") String leaseOwner,
                                        @Param("leaseToken") String leaseToken,
                                        @Param("leaseUntil") Instant leaseUntil);

    @Update("""
            UPDATE ab_webhook_receiver_lane l SET lease_token=NULL,lease_until=NULL
            WHERE l.lease_token=#{leaseToken} AND l.lease_until>clock_timestamp() AND NOT EXISTS (
                SELECT 1 FROM ab_webhook_delivery_log d WHERE d.tenant_id=l.tenant_id
                  AND d.receiver_key=l.receiver_key AND d.delivery_status='processing'
                  AND d.lease_token=#{leaseToken})
            """)
    int releaseUnusedReceivers(@Param("leaseToken") String leaseToken);

    // Lock the lane and delivery together, then recheck deadlines against wall time, before updating.
    String OWNED = """
            WITH held AS MATERIALIZED (
                SELECT d.id,least(d.lease_until,l.lease_until) AS deadline
                FROM ab_webhook_delivery_log d JOIN ab_webhook_receiver_lane l
                  ON l.tenant_id=d.tenant_id AND l.receiver_key=d.receiver_key
                WHERE d.id=#{id} AND d.delivery_status='processing'
                  AND d.lease_token=#{leaseToken} AND l.lease_token=#{leaseToken}
                  AND d.lease_until>clock_timestamp() AND l.lease_until>clock_timestamp()
                FOR UPDATE OF l,d SKIP LOCKED
            ),
            """;
    String STILL_OWNED = """
            WHERE id IN (SELECT id FROM held WHERE deadline>clock_timestamp())
              AND delivery_status='processing' AND lease_token=#{leaseToken} AND lease_until>clock_timestamp()
            """;

    /** Last check before handing the request to the transport. No database lock spans network I/O. */
    @org.apache.ibatis.annotations.Options(useCache = false,
            flushCache = org.apache.ibatis.annotations.Options.FlushCachePolicy.TRUE)
    @Select("""
            SELECT EXISTS (
                SELECT 1 FROM ab_webhook_delivery_log d JOIN ab_webhook_receiver_lane l
                  ON l.tenant_id=d.tenant_id AND l.receiver_key=d.receiver_key
                JOIN ab_webhook_subscription s ON s.tenant_id=d.tenant_id AND s.pid=d.subscription_pid
                WHERE s.enabled AND s.id=#{subscription.id} AND s.updated_at=#{subscription.updatedAt}
                  AND s.target_url=#{subscription.targetUrl} AND s.event_type=#{subscription.eventType}
                  AND d.id=#{row.id} AND d.pid=#{row.pid} AND d.tenant_id=#{row.tenantId}
                  AND d.subscription_pid=#{row.subscriptionPid} AND d.receiver_key=#{row.receiverKey}
                  AND d.delivery_status='processing' AND d.lease_token=#{row.leaseToken}
                  AND l.lease_token=#{row.leaseToken} AND d.lease_owner=#{row.leaseOwner}
                  AND d.lease_until>clock_timestamp() AND l.lease_until>clock_timestamp()
                FOR UPDATE OF l,d SKIP LOCKED)
            """)
    boolean maySend(@Param("row") WebhookDeliveryLog row,
                    @Param("subscription") WebhookSubscription subscription);

    @Update(OWNED + """
            completed AS (UPDATE ab_webhook_delivery_log
            SET delivery_status = 'success', response_status = #{responseStatus},
                response_body = #{responseBody}, delivered_at = NOW(), error_message = NULL,
                lease_owner = NULL, lease_token = NULL, lease_until = NULL, updated_at = NOW()
            """ + STILL_OWNED + """
            RETURNING tenant_id,receiver_key)
            UPDATE ab_webhook_receiver_lane l SET lease_token=NULL,lease_until=NULL
            FROM completed c WHERE l.tenant_id=c.tenant_id AND l.receiver_key=c.receiver_key
                AND l.lease_token=#{leaseToken}
            """)
    int markSuccess(@Param("id") Long id, @Param("leaseToken") String leaseToken,
                    @Param("responseStatus") int responseStatus,
                    @Param("responseBody") String responseBody);

    @Update(OWNED + """
            completed AS (UPDATE ab_webhook_delivery_log
            SET retry_count = retry_count + 1,
                delivery_status = CASE WHEN retry_count + 1 >= max_retries
                    THEN 'dead_letter' ELSE 'pending' END,
                response_status = #{responseStatus}, response_body = #{responseBody},
                error_message = #{errorMessage}, next_retry_at = coalesce(#{nextRetryAt}::timestamptz,
                    clock_timestamp() + #{delayMillis} * interval '1 millisecond'),
                lease_owner = NULL, lease_token = NULL, lease_until = NULL, updated_at = NOW()
            """ + STILL_OWNED + """
            RETURNING tenant_id,receiver_key,next_retry_at)
            UPDATE ab_webhook_receiver_lane l SET lease_token=NULL,lease_until=NULL,
                ready_at=c.next_retry_at
            FROM completed c WHERE l.tenant_id=c.tenant_id AND l.receiver_key=c.receiver_key
                AND l.lease_token=#{leaseToken}
            """)
    int finishFailure(@Param("id") Long id, @Param("leaseToken") String leaseToken,
                    @Param("responseStatus") Integer responseStatus,
                    @Param("responseBody") String responseBody,
                    @Param("errorMessage") String errorMessage,
                    @Param("nextRetryAt") Instant nextRetryAt, @Param("delayMillis") long delayMillis);

    default int markFailure(Long id, String token, Integer status, String body, String error, Instant nextRetryAt) {
        return finishFailure(id, token, status, body, error, nextRetryAt, 0);
    }

    default int markFailureAfter(Long id, String token, Integer status, String body, String error, long delayMillis) {
        if (delayMillis < 0) throw new IllegalArgumentException("Negative webhook retry delay");
        return finishFailure(id, token, status, body, error, null, delayMillis);
    }

    @Update(OWNED + """
            completed AS (UPDATE ab_webhook_delivery_log
            SET retry_count = retry_count + 1, delivery_status = 'dead_letter',
                error_message = #{errorMessage}, lease_owner = NULL, lease_token = NULL,
                lease_until = NULL, updated_at = NOW()
            """ + STILL_OWNED + """
            RETURNING tenant_id,receiver_key)
            UPDATE ab_webhook_receiver_lane l SET lease_token=NULL,lease_until=NULL
            FROM completed c WHERE l.tenant_id=c.tenant_id AND l.receiver_key=c.receiver_key
                AND l.lease_token=#{leaseToken}
            """)
    int markPermanentFailure(@Param("id") Long id, @Param("leaseToken") String leaseToken,
                             @Param("errorMessage") String errorMessage);

    @Update(OWNED + """
            rebound AS (UPDATE ab_webhook_delivery_log
                SET receiver_key=#{receiverKey},request_url=#{targetUrl},delivery_status='pending',
                    lease_owner=NULL,lease_token=NULL,lease_until=NULL,next_retry_at=clock_timestamp()
                """ + STILL_OWNED + """
                AND receiver_key=#{oldReceiverKey}
                RETURNING tenant_id)
            UPDATE ab_webhook_receiver_lane l SET lease_token=NULL,lease_until=NULL
            FROM rebound r WHERE l.tenant_id=r.tenant_id AND l.receiver_key=#{oldReceiverKey}
                AND l.lease_token=#{leaseToken}
            """)
    int rebindReceiver(@Param("id") Long id,@Param("leaseToken") String leaseToken,
                      @Param("oldReceiverKey") String oldReceiverKey,@Param("receiverKey") String receiverKey,
                      @Param("targetUrl") String targetUrl);

    @Select(value = """
            WITH replayed AS (UPDATE ab_webhook_delivery_log
            SET delivery_status = 'pending', retry_count = 0, next_retry_at = NOW(),
                response_status = NULL, response_body = NULL, error_message = NULL,
                delivered_at = NULL, lease_owner = NULL, lease_token = NULL, lease_until = NULL,
                replay_count = replay_count + 1, last_replayed_at = NOW(),
                last_replayed_by_pid = #{actorPid}, updated_at = NOW()
            WHERE tenant_id = #{tenantId} AND pid = #{pid}
              AND delivery_status IN ('dead_letter', 'failed')
            RETURNING tenant_id,receiver_key), awakened AS (
                UPDATE ab_webhook_receiver_lane l SET ready_at=clock_timestamp()
                FROM replayed r WHERE l.tenant_id=r.tenant_id AND l.receiver_key=r.receiver_key
                RETURNING l.receiver_key)
            SELECT COUNT(*) FROM replayed
            """, affectData = true)
    @org.apache.ibatis.annotations.Options(flushCache = org.apache.ibatis.annotations.Options.FlushCachePolicy.TRUE,
            useCache = false)
    int replay(@Param("tenantId") Long tenantId, @Param("pid") String pid,
               @Param("actorPid") String actorPid);

    @Select(value = """
            WITH replayed AS (UPDATE ab_webhook_delivery_log
            SET delivery_status = 'pending', retry_count = 0, next_retry_at = NOW(),
                response_status = NULL, response_body = NULL, error_message = NULL,
                delivered_at = NULL, lease_owner = NULL, lease_token = NULL, lease_until = NULL,
                replay_count = replay_count + 1, last_replayed_at = NOW(),
                last_replayed_by_pid = #{actorPid}, updated_at = NOW()
            WHERE tenant_id = #{tenantId} AND subscription_pid = #{subscriptionPid} AND pid = #{pid}
              AND delivery_status IN ('dead_letter', 'failed')
            RETURNING tenant_id,receiver_key), awakened AS (
                UPDATE ab_webhook_receiver_lane l SET ready_at=clock_timestamp()
                FROM replayed r WHERE l.tenant_id=r.tenant_id AND l.receiver_key=r.receiver_key
                RETURNING l.receiver_key)
            SELECT COUNT(*) FROM replayed
            """, affectData = true)
    @org.apache.ibatis.annotations.Options(flushCache = org.apache.ibatis.annotations.Options.FlushCachePolicy.TRUE,
            useCache = false)
    int replayForSubscription(@Param("tenantId") Long tenantId,
               @Param("subscriptionPid") String subscriptionPid, @Param("pid") String pid,
               @Param("actorPid") String actorPid);

    @Select("""
            SELECT d.pid, d.subscription_pid, s.name AS subscription_name,
                   d.event_id, d.request_id, d.delivery_status, d.retry_count, d.max_retries,
                   d.response_status, d.next_retry_at, d.last_attempt_at, d.delivered_at,
                   d.replay_count, d.last_replayed_at, d.created_at, d.error_message
            FROM ab_webhook_delivery_log d
            LEFT JOIN ab_webhook_subscription s
              ON s.tenant_id = d.tenant_id AND s.pid = d.subscription_pid
            WHERE d.tenant_id = #{tenantId} AND d.installation_pid = #{installationPid}
              AND (CAST(#{status} AS varchar) IS NULL OR d.delivery_status = #{status})
            ORDER BY d.created_at DESC, d.id DESC LIMIT #{limit}
            """)
    List<OperationsDelivery> findForOperations(@Param("tenantId") Long tenantId,
                                                @Param("installationPid") String installationPid,
                                                @Param("status") String status,
                                                @Param("limit") int limit);

    @Select("""
            SELECT COUNT(*) FROM ab_webhook_delivery_log
            WHERE tenant_id = #{tenantId} AND installation_pid = #{installationPid}
              AND delivery_status = 'dead_letter' AND created_at >= #{since}
            """)
    long countDeadLetters(@Param("tenantId") Long tenantId,
                          @Param("installationPid") String installationPid,
                          @Param("since") Instant since);

    @Select(value = """
            WITH replayed AS (UPDATE ab_webhook_delivery_log
            SET delivery_status = 'pending', retry_count = 0, next_retry_at = NOW(),
                response_status = NULL, response_body = NULL, error_message = NULL,
                delivered_at = NULL, lease_owner = NULL, lease_token = NULL, lease_until = NULL,
                replay_count = replay_count + 1, last_replayed_at = NOW(),
                last_replayed_by_pid = #{actorPid}, updated_at = NOW()
            WHERE tenant_id = #{tenantId} AND installation_pid = #{installationPid} AND pid = #{pid}
              AND delivery_status IN ('dead_letter', 'failed')
            RETURNING tenant_id,receiver_key), awakened AS (
                UPDATE ab_webhook_receiver_lane l SET ready_at=clock_timestamp()
                FROM replayed r WHERE l.tenant_id=r.tenant_id AND l.receiver_key=r.receiver_key
                RETURNING l.receiver_key)
            SELECT COUNT(*) FROM replayed
            """, affectData = true)
    @org.apache.ibatis.annotations.Options(flushCache = org.apache.ibatis.annotations.Options.FlushCachePolicy.TRUE,
            useCache = false)
    int replayForInstallation(@Param("tenantId") Long tenantId,
                              @Param("installationPid") String installationPid,
                              @Param("pid") String pid,
                              @Param("actorPid") String actorPid);

    record OperationsDelivery(String pid, String subscriptionPid, String subscriptionName,
                              String eventId, String requestId, String deliveryStatus, Integer retryCount,
                              Integer maxRetries, Integer responseStatus, Instant nextRetryAt,
                              Instant lastAttemptAt, Instant deliveredAt,
                              Integer replayCount, Instant lastReplayedAt, Instant createdAt, String errorMessage) { }
}
