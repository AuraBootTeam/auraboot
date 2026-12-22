package com.auraboot.framework.meta.service.impl.pipeline.phases;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.plugin.extension.CommandHandlerExtension;

/** Identity only. A grant still requires the bound release, role and native record policy. */
public final class ReleaseHandlerFrame {
    private ReleaseHandlerFrame() {}
    private record Frame(String command, String handler, String root, Long tenant, Long user, Long member) {}
    private static final ThreadLocal<Frame> CURRENT = new ThreadLocal<>();

    static Object invoke(String command, CommandHandlerExtension handler,
                         CommandHandlerExtension.CommandContext context) throws Exception {
        Frame prior = CURRENT.get();
        try {
            CURRENT.remove();
            if (prior == null && !context.dryRun() && MetaContext.isRootAuthorizedCommand()
                    && command.equals(MetaContext.getAuthorizedCommandCode()) && context.tenantId() != null) {
                CURRENT.set(new Frame(command, handler.getCommandType(), context.modelCode(), context.tenantId(),
                        MetaContext.getCurrentUserId(), MetaContext.getCurrentMemberId()));
            }
            return handler.execute(context);
        } finally {
            if (prior == null) CURRENT.remove();
            else CURRENT.set(prior);
        }
    }

    public static String handlerFor(String root) {
        Frame frame = CURRENT.get();
        if (frame == null || root == null || !root.equals(frame.root()) || !MetaContext.isRootAuthorizedCommand()
                || !frame.command().equals(MetaContext.getAuthorizedCommandCode())
                || !frame.tenant().equals(MetaContext.getCurrentTenantId())
                || frame.user() == null || !frame.user().equals(MetaContext.getCurrentUserId())
                || frame.member() == null || !frame.member().equals(MetaContext.getCurrentMemberId())) return null;
        return frame.handler();
    }

    public static boolean active() { return CURRENT.get() != null; }
}
