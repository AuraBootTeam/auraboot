package com.auraboot.framework.automation;

import com.auraboot.framework.application.tenant.MetaContext;
import com.auraboot.framework.automation.entity.Automation;
import com.auraboot.framework.automation.entity.AutomationAction;
import java.util.Objects;
import java.util.Optional;
import org.springframework.security.access.AccessDeniedException;

/** A synchronous, record-bound scope inside the post-commit worker. Never constructed from rule data. */
public final class EmployeeAuditScope {
    public record Actor(long tenant, long user, long member, String userPid, String employeePid, String agentCode) {}
    public interface Authority {
        Optional<Actor> verified(Long tenant, Long user);
    }
    public record Recovery(String failurePid, String receiptPid, String initiator, String member, String environment) {}
    private record Frame(Authority authority, Actor actor, String model, String recordPid, Recovery recovery) {}

    public static Recovery recovery() {
        return current() == null ? null : CURRENT.get().recovery();
    }
    private static final ThreadLocal<Frame> CURRENT = new ThreadLocal<>();
    private EmployeeAuditScope() {}

    public static void run(Authority authority, Actor actor, String model, String recordPid, Runnable action) {
        run(authority, actor, model, recordPid, null, action);
    }

    public static void run(Authority authority, Actor actor, String model, String recordPid,
                           Recovery recovery, Runnable action) {
        if (CURRENT.get() != null || model == null || model.isBlank() || recordPid == null || recordPid.isBlank())
            throw denied();
        CURRENT.set(new Frame(authority, actor, model, recordPid, recovery));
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
                || Boolean.TRUE.equals(rule.getDeletedFlag()) || rule.getActions() == null || rule.getActions().isEmpty()
                || rule.getFlowConfig() != null && !rule.getFlowConfig().isEmpty()) return false;
        if (rule.getActions().size() != 1) return handoff(rule);
        var action = rule.getActions().get(0);
        return action != null && "write_audit".equals(action.getType());
    }

    // Only a literal, mention-free note on the original record may precede the receipt.
    public static boolean handoff(Automation rule) {
        var actions = rule.getActions();
        if (actions == null || actions.size() != 2) return false;
        var note = actions.get(0);
        var receipt = actions.get(1);
        return strict(note, 0, "add_comment") && strict(receipt, 1, "write_audit")
                && note.getConfig() != null && note.getConfig().size() == 1
                && note.getConfig().get("content") instanceof String text
                && !text.isBlank() && text.length() <= 240 && !text.matches("(?s).*[$@<>{}].*");
    }

    private static boolean strict(AutomationAction action, int sequence, String type) {
        return action != null && type.equals(action.getType()) && Objects.equals(sequence, action.getSequence())
                && action.getRetry() == null && !Boolean.TRUE.equals(action.getContinueOnError());
    }

    public static String originalModel() {
        if (current() == null) throw denied();
        return CURRENT.get().model();
    }

    public static String originalRecord(String model) {
        if (current() == null || !CURRENT.get().model().equals(model)) throw denied();
        return CURRENT.get().recordPid();
    }

    public static boolean retryable(Automation rule, Throwable failure) {
        if (current() == null || !handoff(rule)) return false;
        // PostgreSQL guarantees these transactions aborted. Never retry an ambiguous commit.
        for (Throwable cause = failure; cause != null; cause = cause.getCause()) {
            if (cause instanceof java.sql.SQLException sql)
                return "40001".equals(sql.getSQLState()) || "40P01".equals(sql.getSQLState());
        }
        return false;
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
