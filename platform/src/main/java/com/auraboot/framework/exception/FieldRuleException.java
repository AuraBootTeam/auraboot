package com.auraboot.framework.exception;

/** A command pre-action rejected an input field with a localized business reason. */
public final class FieldRuleException extends BusinessException {
    private final String field;

    public FieldRuleException(String reason, String field) {
        super(reason);
        this.field = field;
    }

    public String getField() {
        return field;
    }
}
