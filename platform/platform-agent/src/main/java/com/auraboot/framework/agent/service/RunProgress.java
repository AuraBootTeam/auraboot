package com.auraboot.framework.agent.service;

import java.util.Map;

/** Stable channel-neutral view. Never serialize prompts, approval inputs, or internal errors here. */
public record RunProgress(String runPid, String taskPid, State state, int step, boolean pauseRequested) {
    public enum State {
        RUNNING, QUEUED, COMPLETED, PARTIAL, WAITING_APPROVAL, WAITING_USER, BUDGET_EXCEEDED, FAILED, CANCELLED
    }

    public static RunProgress from(Map<String, Object> row) {
        String reason = String.valueOf(row.get("error_message"));
        State state = switch (String.valueOf(row.get("run_status"))) {
            case "running" -> State.RUNNING;
            case "queued" -> State.QUEUED;
            case "success" -> State.COMPLETED;
            case "pending" -> switch (reason) {
                case "WAITING_USER" -> State.WAITING_USER;
                case "RESUME_DISPATCHED" -> State.QUEUED;
                default -> State.WAITING_APPROVAL;
            };
            case "cancelled" -> State.CANCELLED;
            case "failed" -> reason.equals("BUDGET_EXCEEDED") ? State.BUDGET_EXCEEDED
                    : reason.startsWith("PARTIAL") ? State.PARTIAL : State.FAILED;
            default -> State.FAILED;
        };
        return new RunProgress((String)row.get("pid"), (String)row.get("task_id"), state,
                row.get("current_step") instanceof Number n ? n.intValue() : 0,
                state == State.RUNNING && Boolean.TRUE.equals(row.get("pause_requested")));
    }
}
