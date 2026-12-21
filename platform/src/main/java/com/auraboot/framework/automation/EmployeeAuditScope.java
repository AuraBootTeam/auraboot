package com.auraboot.framework.automation;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.automation.entity.Automation;
import java.util.Objects;
import java.util.Optional;
import org.springframework.security.access.AccessDeniedException;

/** A synchronous, record-bound scope inside the post-commit worker. Never constructed from rule data. */
public final class EmployeeAuditScope {
    public record Actor(long tenant, long user, long member, String userPid, String employeePid, String agentCode) {}
    public interface Authority {
        Optional<Actor> verified(Long tenant, Long user);
    }
    private record Frame(Authority authority, Actor actor, String model, String recordPid) {}
    private static final ThreadLocal<Frame> CURRENT = new ThreadLocal<>();
    private EmployeeAuditScope() {}

    public static void run(Authority authority, Actor actor, String model, String recordPid, Runnable action) {
        if (CURRENT.get() != null || model == null || model.isBlank() || recordPid == null || recordPid.isBlank())
            throw denied();
        CURRENT.set(new Frame(authority, actor, model, recordPid));
        try {
            current();
            action.run();
        } finally {
            CURRENT.remove();
        }
    }

    public static Actor current() {
        var frame = CURRENT.get();
        if (frame == null) return null;
        var actor = frame.actor();
        if (!Objects.equals(actor.tenant(), MetaContext.getCurrentTenantId())
                || !Objects.equals(actor.user(), MetaContext.getCurrentUserId())
                || !Objects.equals(actor.member(), MetaContext.getCurrentMemberId())
                || !Objects.equals(actor.userPid(), MetaContext.getCurrentUserPid())) throw denied();
        return actor;
    }

    public static boolean matches(Automation rule, String recordPid) {
        var cfg = rule.getTriggerConfig();
        String code = cfg == null ? null : cfg.getDigitalEmployeeCode();
        var actor = current();
        if (actor == null) return code == null;
        var frame = CURRENT.get();
        if (!actor.agentCode().equals(code) || !Objects.equals(rule.getTenantId(), actor.tenant())
                || !frame.model().equals(rule.getModelCode()) || !frame.recordPid().equals(recordPid)
                || !"on_record_create".equals(rule.getTriggerType()) || !Boolean.TRUE.equals(rule.getEnabled())
                || Boolean.TRUE.equals(rule.getDeletedFlag()) || rule.getActions() == null || rule.getActions().size() != 1
                || rule.getFlowConfig() != null && !rule.getFlowConfig().isEmpty()) return false;
        var action = rule.getActions().get(0);
        return action != null && "write_audit".equals(action.getType());
    }

    public static boolean verify(Automation rule, String recordPid) {
        if (!matches(rule, recordPid)) throw denied();
        var frame = CURRENT.get();
        if (frame == null) return false;
        var actor = frame.actor();
        if (!frame.authority().verified(actor.tenant(), actor.user()).filter(actor::equals).isPresent()) throw denied();
        return true;
    }

    private static AccessDeniedException denied() {
        return new AccessDeniedException("Employee audit requires the original committed record and active actor");
    }
}
