package com.auraboot.framework.aurabot.service;

import java.util.List;
import java.util.regex.Pattern;

/** Sensitive instructions require the complete source and cannot use similarity-based recovery. */
final class OperationalRisk {
    private OperationalRisk() {}
    private static final Pattern ACTION=Pattern.compile(
            "短接|旁路|屏蔽.{0,8}(?:保护|联锁|互锁|报警)|绕过|断开.{0,6}接地|带电|带压|通电|送电|合闸|开闸|上电|接线|"
            +"拆卸|拆除|强制启动|急停|解除.{0,6}(?:锁|保护)|泄压|加压|开盖|动火|进入.{0,8}受限空间|"
            +"(?i:\\b(?:bypass|energize|override|interlock|lockout|rewire|pressurize|live wiring|emergency stop)\\b)");
    static boolean requiresSource(String question,String answer) {
        return ACTION.matcher(question).find() || answer!=null && ACTION.matcher(answer).find();
    }
    static boolean supported(String question,String answer,List<String> evidence) {
        if (answer==null || answer.isBlank() || evidence.size()!=1 || answer.length()>1000) return false;
        String source=evidence.getFirst();
        if (source==null || source.contains("\t") || source.contains("`") || source.startsWith("@scope ")
                || KnowledgeFactGuard.unitMismatch(question,source)) return false;
        return answer.strip().equals(source.strip());
    }
}
