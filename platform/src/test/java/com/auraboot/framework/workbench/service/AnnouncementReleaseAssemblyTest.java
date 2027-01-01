package com.auraboot.framework.workbench.service;

import org.junit.jupiter.api.Test;
import org.springframework.context.annotation.AnnotationConfigApplicationContext;
import org.springframework.core.env.MapPropertySource;
import java.util.Map;

import static org.assertj.core.api.Assertions.*;
import static org.mockito.Mockito.mock;

class AnnouncementReleaseAssemblyTest {
    private AnnotationConfigApplicationContext context(boolean required,boolean gate,boolean streams) {
        var context=new AnnotationConfigApplicationContext();
        if (required) context.getEnvironment().getPropertySources().addFirst(new MapPropertySource("test",
                Map.of("auraboot.announcement.require-release-admission","true")));
        // Isolate Spring field binding and initialization. No business dependency is called.
        context.registerBean(AnnouncementReleaseService.class,()->new AnnouncementReleaseService(
                null,null,null,null,null,null,null,null,null,null,null,null,null));
        if (gate) context.registerBean(AnnouncementReleaseAdmission.class,()->()->{
            throw new AssertionError("Startup cannot acquire a lease");
        });
        if (streams) context.registerBean(AnnouncementPublicationStreams.class,()->mock(AnnouncementPublicationStreams.class));
        return context;
    }

    @Test void standaloneStillStartsWithoutAnAdmissionProvider() {
        try (var ctx=context(false,false,false)) { ctx.refresh(); assertThat(ctx.isActive()).isTrue(); }
    }
    @Test void requiredAdmissionCannotFallBackToLocalClaim() {
        try (var ctx=context(true,false,true)) {
            assertThatThrownBy(ctx::refresh).hasRootCauseMessage("Release admission required");
        }
    }
    @Test void admissionCannotPublishIntoTheOrdinaryStream() {
        try (var ctx=context(true,true,false)) {
            assertThatThrownBy(ctx::refresh).hasRootCauseMessage("Release admission requires strict publication streams");
        }
    }
    @Test void strictAssemblyStartsWithoutAcquiringARelease() {
        try (var ctx=context(true,true,true)) { ctx.refresh(); assertThat(ctx.isActive()).isTrue(); }
    }
}
