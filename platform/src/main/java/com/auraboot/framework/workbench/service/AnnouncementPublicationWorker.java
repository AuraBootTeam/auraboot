package com.auraboot.framework.workbench.service;

import com.auraboot.framework.inbox.mapper.InboxItemMapper;
import com.auraboot.framework.inbox.service.InboxServiceImpl;
import com.auraboot.framework.integration.*;
import com.auraboot.framework.meta.mapper.OutboxEventMapper;
import com.auraboot.framework.notification.mapper.NotificationMapper;
import com.auraboot.framework.notification.service.NotificationSseService;
import com.auraboot.framework.notification.service.impl.StrictInAppDeliveryWriter;
import com.auraboot.framework.workbench.mapper.AnnouncementDeliveryMapper;
import com.baomidou.mybatisplus.core.MybatisConfiguration;
import com.baomidou.mybatisplus.spring.MybatisSqlSessionFactoryBean;
import com.fasterxml.jackson.databind.ObjectMapper;
import io.micrometer.core.instrument.MeterRegistry;
import org.mybatis.spring.SqlSessionTemplate;
import org.springframework.jdbc.datasource.DataSourceTransactionManager;

import javax.sql.DataSource;
import java.util.List;
import java.util.Objects;

/** Explicit worker assembly. No web application, permission bootstrap, reminders or background polling.
 * All four mappers share the receipt executor's transaction-bound connection. */
public final class AnnouncementPublicationWorker {
    private AnnouncementPublicationWorker() {}

    public static ReviewedOutboxDelivery bind(long tenant, DataSource writer, ObjectMapper json,
                                               MeterRegistry registry, NotificationSseService hints) throws Exception {
        if (tenant <= 0) throw new IllegalArgumentException("Missing publication tenant");
        var manager = new DataSourceTransactionManager(writer);
        var configuration = new MybatisConfiguration();
        configuration.setMapUnderscoreToCamelCase(true);
        configuration.addMapper(OutboxEventMapper.class);
        configuration.addMapper(AnnouncementDeliveryMapper.class);
        configuration.addMapper(NotificationMapper.class);
        configuration.addMapper(InboxItemMapper.class);
        var factory = new MybatisSqlSessionFactoryBean();
        factory.setDataSource(writer);
        factory.setConfiguration(configuration);
        var sessions = new SqlSessionTemplate(Objects.requireNonNull(factory.getObject()));
        var mapper = sessions.getMapper(OutboxEventMapper.class);
        var metrics = new ReliableIntegrationMetrics(registry,mapper);
        var codec = new ReliableIntegrationAccessorImpl(mapper,json,metrics,null,
                event -> { throw new IllegalStateException("Ordinary event publication denied"); });
        var streams = new AnnouncementPublicationStreams(new StrictOutboxPublisher(codec,mapper,manager),
                candidate -> candidate == tenant);
        var consumer = AnnouncementDeliveryConsumer.publicationOnly(
                sessions.getMapper(AnnouncementDeliveryMapper.class), new AnnouncementCodec(json),
                new StrictInAppDeliveryWriter(sessions.getMapper(NotificationMapper.class),Objects.requireNonNull(hints)),
                new InboxServiceImpl(sessions.getMapper(InboxItemMapper.class)),streams);
        return new ReviewedOutboxDelivery(streams.contract(tenant),List.of(consumer),mapper,json,
                new ReliableEventDeliveryExecutor(mapper,metrics,manager),manager);
    }
}
