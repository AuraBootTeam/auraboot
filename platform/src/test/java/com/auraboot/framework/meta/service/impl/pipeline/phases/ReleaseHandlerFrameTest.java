package com.auraboot.framework.meta.service.impl.pipeline.phases;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.plugin.extension.CommandHandlerExtension;
import org.junit.jupiter.api.Test;
import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

class ReleaseHandlerFrameTest {
    @Test void onlyExactRootAndActorUntilExceptionalExit() throws Exception {
        var handler = mock(CommandHandlerExtension.class);
        var context = CommandHandlerExtension.CommandContext.builder()
                .tenantId(1L).modelCode("school").commandType("school:register").build();
        when(handler.getCommandType()).thenReturn("school:register");
        when(handler.execute(context)).thenAnswer(call -> {
            assertEquals("school:register", ReleaseHandlerFrame.handlerFor("school"));
            assertNull(ReleaseHandlerFrame.handlerFor("other"));
            MetaContext.runWithAuthorizedCommandCode("school:register", () -> {
                assertNull(ReleaseHandlerFrame.handlerFor("school"));
            });
            MetaContext.setMemberId(4L);
            assertNull(ReleaseHandlerFrame.handlerFor("school"));
            throw new IllegalStateException("rollback");
        });
        MetaContext.setContext(1L, 2L, "user", "staff");
        MetaContext.setMemberId(3L);
        try {
            MetaContext.runWithCommandPermitPlan("ALL", null, "school", null, () -> {
                MetaContext.runWithAuthorizedCommandCode("school:register", () -> {
                    assertThrows(IllegalStateException.class,
                            () -> ReleaseHandlerFrame.invoke("school:register", handler, context));
                    assertFalse(ReleaseHandlerFrame.active());
                });
            });
        } finally { MetaContext.clear(); }
    }
}
