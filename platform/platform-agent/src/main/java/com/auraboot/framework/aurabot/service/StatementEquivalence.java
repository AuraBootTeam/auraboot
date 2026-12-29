package com.auraboot.framework.aurabot.service;

import java.math.BigDecimal;
import java.text.Normalizer;
import java.util.List;
import java.util.regex.Pattern;

/** A conservative equivalence relation over complete statements. Never drop qualifiers or convert units. */
final class StatementEquivalence {
    private static final Pattern INTRO = Pattern.compile(
            "^(?:根据|依据)(?:所提供的|提供的|上述|检索到的)?(?:检索结果|资料|信息|记录|文档|原文|知识库)[，,:：]\\s*");
    private static final Pattern NUMBER = Pattern.compile("(?<![A-Za-z0-9_.+/-])([0-9]{1,12}[.][0-9]{1,9})(?=mm|cm|kg|ml|ms|MPa|kPa|mA|mV|MHz|kHz|Hz|V|A|Ω|μF|℃|%|分钟|小时|天|件|次|箱|米|克)");
    private static final Pattern NOUN = Pattern.compile("(?<=[\\p{IsHan}A-Za-z0-9])的(?=时长|间隔|数量|期限|周期|温度|重量)");
    private static final Pattern SENSITIVE_CONTEXT = Pattern.compile("例外|仅在|前置|适用|限制|只要|后方可|但|除|如|条件|一旦|当|须|仅|限于|不|无|否则|前提|例外|若|禁止|未|\\b(?:if|when|unless|except|only|not|must|never)\\b",Pattern.CASE_INSENSITIVE);

    private StatementEquivalence() {}

    static boolean contains(String text, String expected) {
        String key = canonical(expected);
        return key.length() >= 2 && canonical(text).contains(key);
    }

    static boolean supported(String answer, List<String> evidence) {
        String target = canonical(answer);
        if (target.length() < 4 || target.length() > 1200) return false;
        for (String raw : evidence) {
            String body = raw.startsWith("@scope ") ? raw.substring(raw.indexOf('\n')+1) : raw;
            if (body.startsWith("# Sheet:") || body.indexOf('\t') >= 0) continue;
            if (canonical(body).equals(target)) return true;
            // Allow an intact independent fact, never an isolated fragment of a conditional rule.
            if (SENSITIVE_CONTEXT.matcher(body).find()) continue;
            if (StatementClaims.supported(answer,body)) return true;

        }
        return false;
    }

    static String canonical(String text) {
        String s = INTRO.matcher(Normalizer.normalize(text.strip(), Normalizer.Form.NFC)).replaceFirst("");
        s = s.replaceAll("[。；，]\\s*(?=但(?:是|若|在|有|不|仅|如))", "。");
        s = s.replaceAll("[。.]$", "").replaceAll("(?<=[\\p{IsHan}])\\s{1,256}|\\s{1,256}(?=[\\p{IsHan}])", "")
                .replaceAll("(?<=[0-9]) {1,256}(?=mm|cm|kg|ml|ms|MPa|kPa|mA|mV|MHz|kHz|Hz|V|A|Ω|Ω|µF|μF|℃|°C|%)","")
                .replace("不允许","禁止").replace("不得","禁止").replace("严禁","禁止")
                .replace("°C","℃").replace("摄氏度","℃").replace('％','%').replace('−','-');
        s = s.replace('Ω','Ω').replace("µF","μF")
                .replaceAll("(?<=[0-9])毫安","mA").replaceAll("(?<=[0-9])毫伏","mV")
                .replaceAll("(?<=[0-9])兆赫兹?","MHz").replaceAll("(?<=[0-9])欧姆","Ω");
        s = FactLanguage.normalize(s);
        s = NOUN.matcher(s).replaceAll("").replaceAll("(?<=[\\p{IsHan}])(?:是|为|等于)(?=[0-9一二三四五六七八九十])","为");
        s = Pattern.compile("(?<=[0-9])(毫米|厘米|千克|公斤|毫升|毫秒)").matcher(s)
                .replaceAll(m -> KnowledgeFactGuard.unit(m.group()));
        s = NUMBER.matcher(s).replaceAll(m -> new BigDecimal(m.group()).stripTrailingZeros().toPlainString());
        return s;
    }
}
