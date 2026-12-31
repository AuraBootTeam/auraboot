package com.auraboot.framework.rag.service;


import java.util.List;
import java.util.Optional;
import java.util.regex.Pattern;

/** Return only verbatim evidence when generated prose fails validation. Never upgrade the raw answer. */
public final class EvidenceRecovery {
    private EvidenceRecovery() {}

    private static final Pattern ABSTAIN = Pattern.compile(
            "未找到|无法(?![^，。；！？\\n]{1,16}时[，,])|不确定|没有提供|抱歉|没有明确|未提及|未说明|暂无|(?i:cannot|sorry|insufficient|not found)");
    public static Optional<String> find(String question, String answer, List<String> sources) {
        if (answer == null || answer.length()<6 || answer.length()>1500 || ABSTAIN.matcher(answer).find()
                || question.contains("\n")) return Optional.empty();
        return PassageAlignment.locate(question,answer,sources)
                .map(span -> "生成回答未通过校验，以下仅展示匹配的原文，请核对适用条件。\n\n`"+span+"`");
    }
}
