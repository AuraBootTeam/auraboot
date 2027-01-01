package com.auraboot.framework.webhook.service;

import com.auraboot.framework.common.crypto.FieldEncryptionService;
import com.auraboot.framework.openplatform.service.OpenApiEventCatalog;
import com.auraboot.framework.webhook.entity.WebhookDeliveryLog;
import com.auraboot.framework.webhook.mapper.WebhookDeliveryLogMapper;
import com.auraboot.framework.webhook.mapper.WebhookSubscriptionMapper;
import com.auraboot.framework.webhook.service.impl.WebhookDispatcherImpl;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.spring.MybatisSqlSessionFactoryBean;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;
import org.junit.jupiter.api.*;
import org.junit.jupiter.api.condition.EnabledIfEnvironmentVariable;
import org.mybatis.spring.SqlSessionTemplate;
import org.springframework.dao.DataAccessException;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DriverManagerDataSource;

import java.net.InetSocketAddress;
import java.time.Instant;
import java.util.*;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CyclicBarrier;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.mock;

/** Disposable, migrated PostgreSQL and a real loopback receiver. No public table writes. */
@EnabledIfEnvironmentVariable(named="WEBHOOK_LEASE_PG", matches="true")
class WebhookLeasePostgresTest {
    private final String schema="hook_"+UUID.randomUUID().toString().replace("-","");
    private final List<String> received=new CopyOnWriteArrayList<>();
    private final String oldAllowlist=System.getProperty("AURA_SSRF_ALLOWED_PRIVATE_HOSTS");
    private HttpServer server;
    private JdbcTemplate db;
    private WebhookDeliveryLogMapper deliveries;
    private WebhookDispatcherImpl dispatcher;
    private WebhookSubscriptionMapper subscriptions;
    private volatile int status=204;
    private volatile Runnable atReceiver=()->{};

    @BeforeEach void start() throws Exception {
        String url=System.getenv("TEST_DATABASE_URL");
        assertThat(url).matches("jdbc:postgresql://127[.]0[.]0[.]1:[0-9]+/business");
        var writer=new DriverManagerDataSource(url,System.getenv("TEST_DATABASE_USERNAME"),
                System.getenv("TEST_DATABASE_PASSWORD"));
        new JdbcTemplate(writer).execute("CREATE SCHEMA "+schema);
        var properties=new Properties();
        properties.setProperty("currentSchema",schema);
        writer.setConnectionProperties(properties);
        db=new JdbcTemplate(writer);
        for (String table:List.of("ab_webhook_subscription","ab_webhook_delivery_log","ab_webhook_receiver_lane")) {
            db.execute("CREATE TABLE "+table+" (LIKE public."+table+" INCLUDING ALL)");
        }
        var configuration=new MybatisConfiguration();
        configuration.setMapUnderscoreToCamelCase(true);
        configuration.addMapper(WebhookDeliveryLogMapper.class);
        configuration.addMapper(WebhookSubscriptionMapper.class);
        var factory=new MybatisSqlSessionFactoryBean();
        factory.setConfiguration(configuration);
        factory.setDataSource(writer);
        var sessions=new SqlSessionTemplate(Objects.requireNonNull(factory.getObject()));
        deliveries=sessions.getMapper(WebhookDeliveryLogMapper.class);
        subscriptions=sessions.getMapper(WebhookSubscriptionMapper.class);
        dispatcher=new WebhookDispatcherImpl(subscriptions,deliveries,
                new ObjectMapper(),mock(FieldEncryptionService.class),new WebhookSignature(),new OpenApiEventCatalog());
        System.setProperty("AURA_SSRF_ALLOWED_PRIVATE_HOSTS","127.0.0.1");
        server=HttpServer.create(new InetSocketAddress("127.0.0.1",0),0);
        server.createContext("/",exchange->{
            try (exchange) {
                exchange.getRequestBody().readAllBytes();
                received.add(exchange.getRequestHeaders().getFirst("X-Webhook-Delivery"));
                atReceiver.run();
                if (status!=0) exchange.sendResponseHeaders(status,-1);
            }
        });
        server.start();
        String target="http://127.0.0.1:"+server.getAddress().getPort()+"/";
        String key=WebhookReceiverKey.of(target,"sub");
        db.update("""
                INSERT INTO ab_webhook_subscription(id,pid,name,tenant_id,event_type,target_url)
                VALUES (1,'sub','test',42,'assets.assignment.changed',?)
                """,target);
        deliveries.registerReceiver(42L,key);
        db.update("""
                INSERT INTO ab_webhook_delivery_log(id,tenant_id,pid,subscription_pid,request_url,
                    receiver_key,request_body,delivery_status,next_retry_at)
                VALUES (1,42,'stable','sub',?,?,'{}','pending',clock_timestamp())
                """,target,key);
    }

    @AfterEach void stop() {
        if (server!=null) server.stop(0);
        if (oldAllowlist==null) System.clearProperty("AURA_SSRF_ALLOWED_PRIVATE_HOSTS");
        else System.setProperty("AURA_SSRF_ALLOWED_PRIVATE_HOSTS",oldAllowlist);
        if (db!=null) db.execute("DROP SCHEMA "+schema+" CASCADE");
    }

    private WebhookDeliveryLog claim(String token) {
        var rows=deliveries.claimReady(1,"worker-"+token,token,null);
        deliveries.releaseUnusedReceivers(token);
        assertThat(rows).hasSize(1);
        return rows.getFirst();
    }

    private void expire() {
        db.update("UPDATE ab_webhook_delivery_log SET lease_until=clock_timestamp()-interval '1 second'");
        db.update("UPDATE ab_webhook_receiver_lane SET lease_until=clock_timestamp()-interval '1 second'");
    }

    private String state() {
        return db.queryForObject("SELECT delivery_status||'/'||retry_count FROM ab_webhook_delivery_log",String.class);
    }

    @Test void subscriptionChangeAfterPreparationFencesTransport() {
        var row=claim("first");
        var previous=subscriptions.findByPid(42L,"sub");
        assertThat(deliveries.maySend(row,previous)).isTrue();
        db.update("UPDATE ab_webhook_subscription SET enabled=false");
        assertThat(deliveries.maySend(row,previous)).isFalse();
        dispatcher.processClaimed(row);
        assertThat(received).isEmpty();
        assertThat(state()).isEqualTo("dead_letter/1");
    }

    @Test void retryAndLaneUseOneDatabaseDeadlineAndRedirectIsNotSuccess() {
        status=302;
        var row=claim("first");
        var before=deliveries.writerTime();
        dispatcher.processClaimed(row);
        assertThat(state()).isEqualTo("pending/1");
        assertThat(db.queryForObject("""
                SELECT d.next_retry_at=l.ready_at AND d.next_retry_at>=?::timestamptz+interval '500 milliseconds'
                    AND d.next_retry_at<clock_timestamp()+interval '1 second'
                FROM ab_webhook_delivery_log d JOIN ab_webhook_receiver_lane l USING(tenant_id,receiver_key)
                """,Boolean.class,before.toString())).isTrue();
        assertThat(received).containsExactly("stable");
    }

    @Test void concurrentClaimsHaveOneOwnerAndLateCallbacksCannotReleaseTheWinner() throws Exception {
        var initial=claim("original");
        expire();
        var start=new CyclicBarrier(2);
        var winners=new ArrayList<WebhookDeliveryLog>();
        try (var executor=Executors.newFixedThreadPool(2)) {
            var attempts=List.of("left","right").stream().map(token->executor.submit(()->{
                start.await(5,TimeUnit.SECONDS);
                var rows=deliveries.claimReady(1,"worker-"+token,token,null);
                deliveries.releaseUnusedReceivers(token);
                return rows;
            })).toList();
            for (var attempt:attempts) winners.addAll(attempt.get(10,TimeUnit.SECONDS));
        }
        assertThat(winners).hasSize(1);
        var winner=winners.getFirst();
        assertThat(winner.getRetryCount()).isEqualTo(1);
        dispatcher.processClaimed(initial);
        assertThat(deliveries.markFailureAfter(1L,"original",503,null,"stale",2000)).isZero();
        assertThat(deliveries.markSuccess(1L,"original",204,"")).isZero();
        assertThat(received).isEmpty();
        assertThat(deliveries.maySend(winner,subscriptions.findByPid(42L,"sub"))).isTrue();
        dispatcher.processClaimed(winner);
        assertThat(received).containsExactly("stable");
        assertThat(state()).isEqualTo("success/1");
    }

    @Test void changedReceiverMustAcquireItsNewLane() {
        var row=claim("first");
        String url="http://localhost:"+server.getAddress().getPort()+"/other";
        db.update("UPDATE ab_webhook_subscription SET target_url=?, updated_at=clock_timestamp()",url);
        dispatcher.processClaimed(row);
        assertThat(received).isEmpty();
        assertThat(state()).isEqualTo("pending/0");
        assertThat(db.queryForObject("SELECT count(*) FROM ab_webhook_receiver_lane WHERE lease_token IS NOT NULL",
                Long.class)).isZero();
        var rebound=claim("rebound");
        assertThat(rebound.getReceiverKey()).isEqualTo(WebhookReceiverKey.of(url,"sub"));
        assertThat(rebound.getRequestUrl()).isEqualTo(url);
        assertThat(rebound.getPid()).isEqualTo(row.getPid());
    }

    @Test void staleLaneCannotSendOrModifyAnyOutcome() {
        var row=claim("old");
        db.update("UPDATE ab_webhook_receiver_lane SET lease_token='replacement'");
        dispatcher.processClaimed(row);
        assertThat(received).isEmpty();
        assertThat(deliveries.markSuccess(1L,"old",200,"ok")).isZero();
        assertThat(deliveries.markFailure(1L,"old",500,null,"error",Instant.now())).isZero();
        assertThat(deliveries.markPermanentFailure(1L,"old","disabled")).isZero();
        assertThat(deliveries.rebindReceiver(1L,"old",row.getReceiverKey(),"x","https://invalid")).isZero();
        assertThat(state()).isEqualTo("processing/0");
        assertThat(db.queryForObject("SELECT lease_token FROM ab_webhook_receiver_lane",String.class))
                .isEqualTo("replacement");
    }

    @Test void expiredAttemptWithoutReplacementCannotPublishOrCompleteAndCrashesAreBounded() {
        var old=claim("old");
        assertThat(deliveries.maySend(old,subscriptions.findByPid(42L,"sub"))).isTrue();
        expire();
        dispatcher.processClaimed(old);
        assertThat(deliveries.markSuccess(1L,"old",200,"ok")).isZero();
        assertThat(claim("second").getRetryCount()).isEqualTo(1);
        expire();
        assertThat(claim("third").getRetryCount()).isEqualTo(2);
        expire();
        assertThat(deliveries.claimReady(1,"fourth","last",null)).isEmpty();
        assertThat(deliveries.releaseUnusedReceivers("last")).isEqualTo(1);
        assertThat(state()).isEqualTo("dead_letter/3");
        assertThat(received).isEmpty();
        assertThat(deliveries.replayForSubscription(42L,"other","stable","reviewer")).isZero();
        assertThat(deliveries.replayForSubscription(42L,"sub","stable","reviewer")).isOne();
        assertThat(deliveries.replayForSubscription(42L,"sub","stable","reviewer")).isZero();
        var replay=claim("replay");
        assertThat(replay.getReplayCount()).isOne();
        assertThat(replay.getLastReplayedByPid()).isEqualTo("reviewer");
        dispatcher.processClaimed(replay);
        assertThat(received).containsExactly("stable");
        assertThat(state()).isEqualTo("success/0");
    }

    @Test void lostLeaseDuringHttpRejectsLateSuccessAndReusesDeliveryIdentity() {
        var old=claim("old");
        atReceiver=this::expire;
        dispatcher.processClaimed(old);
        assertThat(state()).isEqualTo("processing/0");
        atReceiver=()->{};
        dispatcher.processClaimed(claim("new"));
        assertThat(state()).isEqualTo("success/1");
        assertThat(received).containsExactly("stable","stable");
    }

    @Test void droppedResponseRetriesWithStableReceiverKey() {
        status=0;
        dispatcher.processClaimed(claim("first"));
        assertThat(state()).isEqualTo("pending/1");
        db.update("UPDATE ab_webhook_receiver_lane SET ready_at=clock_timestamp()");
        db.update("UPDATE ab_webhook_delivery_log SET next_retry_at=clock_timestamp()");
        status=204;
        dispatcher.processClaimed(claim("retry"));
        assertThat(state()).isEqualTo("success/1");
        assertThat(received).containsExactly("stable","stable");
    }

    @Test void databaseFailureAfterSuccessDoesNotScheduleAnotherAttempt() {
        db.execute("""
                CREATE FUNCTION abort_hook() RETURNS trigger LANGUAGE plpgsql AS $$
                BEGIN RAISE EXCEPTION 'reject success'; END $$;
                CREATE TRIGGER fail_success BEFORE UPDATE ON ab_webhook_delivery_log
                FOR EACH ROW WHEN (NEW.delivery_status='success') EXECUTE FUNCTION abort_hook()
                """);
        var row=claim("sent");
        assertThatThrownBy(()->dispatcher.processClaimed(row)).isInstanceOf(DataAccessException.class)
                .hasStackTraceContaining("reject success");
        assertThat(state()).isEqualTo("processing/0");
        assertThat(received).containsExactly("stable");
    }
}
