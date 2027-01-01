package com.auraboot.framework.workbench;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.auth.dto.CustomUserDetails;
import com.auraboot.framework.common.util.UniqueIdGenerator;
import com.auraboot.framework.integration.*;
import com.auraboot.framework.meta.mapper.OutboxEventMapper;
import com.auraboot.framework.meta.service.impl.OutboxWorkerImpl;
import com.auraboot.framework.workbench.service.*;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;
import org.springframework.security.authentication.UsernamePasswordAuthenticationToken;
import org.springframework.security.core.authority.AuthorityUtils;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.test.context.TestPropertySource;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

import java.util.*;
import java.util.concurrent.atomic.AtomicInteger;

import static com.auraboot.framework.workbench.service.AnnouncementDeliveryConsumer.*;
import static com.auraboot.framework.workbench.service.AnnouncementReleaseService.RELEASED_EVENT;
import static org.assertj.core.api.Assertions.*;

@Import(AnnouncementPublicationStreamsIT.Configuration.class)
@TestPropertySource(properties={"aura.notification.plugin-delivery.enabled=true",
        "auraboot.announcement.worker-enabled=false","auraboot.announcement.approval.worker-enabled=false"})
@Transactional(propagation=Propagation.NOT_SUPPORTED)
class AnnouncementPublicationStreamsIT extends BaseIntegrationTest {
    @TestConfiguration(proxyBeanMethods=false)
    static class Configuration {
        @Bean AnnouncementPublicationStreams publicationStreams(ReliableIntegrationAccessorImpl codec,
                OutboxEventMapper mapper, JdbcTemplate jdbc) {
            return new AnnouncementPublicationStreams(new StrictOutboxPublisher(codec,mapper,
                    new DataSourceTransactionManager(Objects.requireNonNull(jdbc.getDataSource()))),
                    tenant -> testTenant!=null && testTenant.getId().equals(tenant));
        }
    }
    @Autowired com.auraboot.framework.user.mapper.UserMapper users;
    @Autowired com.auraboot.framework.tenant.service.TenantMemberService members;
    @Autowired JdbcTemplate jdbc;
    @Autowired AnnouncementPublicationStreams streams;
    @Autowired AnnouncementLifecycleService lifecycle;
    @Autowired AnnouncementReleaseService releases;
    @Autowired AnnouncementDeliveryConsumer receiver;
    @Autowired OutboxEventMapper mapper;
    @Autowired ReliableEventDeliveryExecutor executor;
    @Autowired ObjectMapper json;
    @Autowired OutboxWorkerImpl ordinary;

    private final String namespace="strict-announcement-"+UniqueIdGenerator.generate().toLowerCase(Locale.ROOT);
    @Override protected String testFixtureNamespace() {return namespace;}
    @AfterEach void reset() {SecurityContextHolder.clearContext();}
    private long tenant;

    private ReviewedOutboxDelivery delivery(String type) {
        var contract=streams.contract(tenant);
        if (type!=null) {
            assertThat(contract.types()).contains(type);
            contract=new ReviewedOutboxDelivery.Contract(tenant,contract.source(),List.of(type),
                    contract.consumers(),contract.strictPrefix());
        }
        return new ReviewedOutboxDelivery(contract,List.of(receiver),mapper,json,executor,
                new DataSourceTransactionManager(Objects.requireNonNull(jdbc.getDataSource())));
    }
    private void rejectCommit(String type,int phase) {
        var counter=new AtomicInteger();
        assertThatThrownBy(()->delivery(type).poll(UUID.randomUUID(),()->{
            int current=counter.incrementAndGet();
            return ()->{if(current==phase) throw new IllegalStateException("lost publication authority");};
        })).isInstanceOf(IllegalStateException.class).hasMessage("lost publication authority");
        assertThat(counter.get()).isEqualTo(phase);
    }
    private void recover(String type) {
        assertThat(jdbc.update("""
                UPDATE ab_outbox SET lease_until=clock_timestamp()-interval '1 second'
                WHERE tenant_id=? AND event_type=? AND strict_stream_id IS NOT NULL AND status='processing'
                """,tenant,type)).isOne();
        assertThat(delivery(type).poll(UUID.randomUUID(),()->()->{})).isEqualTo(ReviewedOutboxDelivery.Result.DELIVERED);
        assertThat(delivery(type).poll(UUID.randomUUID(),()->()->{})).isEqualTo(ReviewedOutboxDelivery.Result.EMPTY);
    }
    private int rows(String table) {
        return jdbc.queryForObject("SELECT count(*) FROM "+table+" WHERE tenant_id=?",Integer.class,tenant);
    }
    private int effects(String table,String version) {
        return jdbc.queryForObject("SELECT count(*) FROM "+table+
                " WHERE tenant_id=? AND source_type='announcement' AND source_id=?",Integer.class,tenant,version);
    }
    @BeforeEach void authenticate() {
        assertThat(jdbc.queryForObject("SELECT current_database()",String.class))
                .isEqualTo(System.getenv("TEST_EXPECTED_DATABASE"));
        for(String action:List.of("read","edit","publish","publish_all","exempt"))
            grantCommittedPermissionToTestRole("announcement.announcement."+action,"announcement",
                    "announcement:announcement",action,"Announcement "+action);
        applyTestMetaContext();
        tenant=getTestTenant().getId();
        var authorities=AuthorityUtils.createAuthorityList("role_admin");
        var user=new CustomUserDetails(getTestUser().getUserName(),"test-password",getTestUser().getId(),
                getTestUser().getPid(),authorities,true,true,true,true);
        SecurityContextHolder.getContext().setAuthentication(new UsernamePasswordAuthenticationToken(user,null,authorities));
    }
    String publish(List<String> recipients) {
        String operation=UniqueIdGenerator.generate();
        var policy=Map.of("audience",Map.of("kind","selected","userPids",recipients),
                "exemptionReason","Strict receipt trial","acknowledgementRequired",true);
        String pid=(String)lifecycle.execute("announcement:create_announcement",null,Map.of("title","Release "+operation,
                "content","Review this release.","policy",policy),operation,null).get("pid");
        String version=(String)releases.execute("announcement:publish",pid,Map.of(),operation+"-publish",1).get("versionPid");
        MetaContext.clear();
        new AnnouncementReleaseWorker(releases).tick();
        applyTestMetaContext();
        return version;
    }
    @Test void actualPublicationFanoutAndReceiptSurviveBothCommitWindows() {
        String version=publish(List.of(getTestUser().getPid()));
        assertThat(rows("ab_outbox_stream")).isOne();
        assertThat(ordinary.dispatchCurrentTenant("auraboot.announcement",Set.of(RELEASED_EVENT,EXPAND,DELIVER,ACK),20).claimed()).isZero();
        assertThatThrownBy(()->new ReliableMessageIngress.Binding(tenant,"untrusted","orders",
                "auraboot.announcement",RELEASED_EVENT)).isInstanceOf(IllegalArgumentException.class);
        assertThatThrownBy(()->streams.contract(tenant+1)).isInstanceOf(IllegalArgumentException.class);
        assertThat(streams.contract(tenant).types()).containsExactly(RELEASED_EVENT,EXPAND,DELIVER,ACK);
        assertThatThrownBy(()->streams.contract(tenant).type()).isInstanceOf(IllegalStateException.class);
        MetaContext.clear();
        rejectCommit(RELEASED_EVENT,2);
        assertThat(rows("ab_announcement_delivery")).isZero();
        assertThat(rows("ab_integration_receipt")).isZero();
        assertThat(rows("ab_outbox_stream")).isOne();
        recover(RELEASED_EVENT);
        assertThat(rows("ab_announcement_delivery")).isOne();
        assertThat(rows("ab_outbox_stream")).isEqualTo(3);
        assertThat(rows("ab_integration_receipt")).isOne();
        rejectCommit(DELIVER,2);
        assertThat(effects("ab_notification",version)).isZero();
        assertThat(rows("ab_integration_receipt")).isOne();
        rejectCommit(ACK,3);
        assertThat(effects("ab_inbox_item",version)).isOne();
        assertThat(rows("ab_integration_receipt")).isEqualTo(2);
        recover(ACK);
        recover(DELIVER);
        assertThat(effects("ab_notification",version)).isOne();
        assertThat(effects("ab_inbox_item",version)).isOne();
        assertThat(rows("ab_integration_receipt")).isEqualTo(3);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM ab_outbox_stream WHERE tenant_id=? AND committed_tail=1 AND delivered_through=1",
                Integer.class,tenant)).isEqualTo(3);
        assertThat(jdbc.queryForObject("SELECT status FROM ab_announcement_delivery WHERE tenant_id=? AND version_pid=?",
                String.class,tenant,version)).isEqualTo("completed");
    }

    @Test void oneReviewedCatalogDeliversTwoPagesWithoutPickingUpOrdinaryRows() {
        var recipients=new ArrayList<String>();
        String suffix=UUID.randomUUID().toString().substring(0,12);
        for (int i=0;i<51;i++) {
            var user=new com.auraboot.framework.user.dao.entity.User();
            user.setPid(UniqueIdGenerator.generate());
            user.setUserName("strict-"+suffix+"-"+i);
            user.setEmail(user.getUserName()+"@example.com");
            user.setNickName("Member "+i);
            user.setPassword(getTestUser().getPassword());
            assertThat(users.insert(user)).isOne();
            members.addMember(user.getId(),tenant,"active");
            recipients.add(user.getPid());
        }
        String version=publish(recipients);
        MetaContext.clear();
        jdbc.update("""
                INSERT INTO ab_outbox(tenant_id,event_id,event_source,event_type,schema_version,ordering_key,
                    event_sequence,payload,status,next_retry_at,created_at)
                VALUES (?,'ordinary','auraboot.announcement',?,'1.0','announcement:ordinary',1,'{}','pending',now(),now())
                """,tenant,RELEASED_EVENT);
        var catalog=delivery(null);
        for (int i=0;i<104;i++) {
            assertThat(catalog.poll(UUID.randomUUID(),()->()->{})).as("event %s",i)
                    .isEqualTo(ReviewedOutboxDelivery.Result.DELIVERED);
            if (i==0) assertThat(rows("ab_announcement_delivery")).isEqualTo(50);
        }
        assertThat(catalog.poll(UUID.randomUUID(),()->()->{})).isEqualTo(ReviewedOutboxDelivery.Result.EMPTY);
        assertThat(jdbc.queryForObject("SELECT status FROM ab_outbox WHERE tenant_id=? AND event_id='ordinary'",
                String.class,tenant)).isEqualTo("pending");
        assertThat(rows("ab_integration_receipt")).isEqualTo(104);
        for (String table : List.of("ab_notification","ab_inbox_item")) {
            assertThat(jdbc.queryForList("SELECT u.pid FROM "+table+" t JOIN ab_user u ON u.id=t.user_id "+
                    "WHERE t.tenant_id=? AND t.source_type='announcement' AND t.source_id=?",String.class,tenant,version))
                    .containsExactlyInAnyOrderElementsOf(recipients);
        }
        assertThat(rows("ab_announcement_delivery")).isEqualTo(51);
        assertThat(effects("ab_notification",version)).isEqualTo(51);
        assertThat(effects("ab_inbox_item",version)).isEqualTo(51);
        assertThat(jdbc.queryForObject("SELECT count(*) FROM ab_outbox_stream WHERE tenant_id=? AND committed_tail=delivered_through",
                Integer.class,tenant)).isEqualTo(103);
    }
}
