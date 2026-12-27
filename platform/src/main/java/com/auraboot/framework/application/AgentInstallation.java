package com.auraboot.framework.application;

import java.util.Optional;

/** Installation fact only. Empty until the application assembly has been verified. */
public interface AgentInstallation {
    Optional<Boolean> installed();
}
