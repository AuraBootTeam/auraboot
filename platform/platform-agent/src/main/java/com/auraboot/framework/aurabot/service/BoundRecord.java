package com.auraboot.framework.aurabot.service;

import java.util.regex.Pattern;

/** A single identified record may contain a measurement and an independent disposition rule. */
final class BoundRecord {
    private BoundRecord() {}
    private static final Pattern RECORD=Pattern.compile(
            "^([一-龥]{0,12})([A-Za-z]{1,12}[-_]?[0-9]{1,12}[A-Za-z]{0,4})的?"
            +"([一-龥]{2,12})为([0-9]{1,8}(?:[.][0-9]{1,6})?[一-龥A-Za-z℃%]{1,6})。"
            +"([一-龥]{1,12}时)(允许|禁止)([一-龥]{2,10})$");
    private static final Pattern QUALIFIER=Pattern.compile("除|若|但|仅|否则|特别|条件|前提|超出|以上|以下|达到|不足|不满|适用|超过|例外");
    private static final Pattern ID=Pattern.compile("(?i)(?<![a-z0-9_/-])[a-z][a-z_/-]{0,298}[0-9][a-z0-9_/-]{0,298}(?![a-z0-9_/-])");

    static boolean supported(String question,String answer,String body) {
        if (question.length()>300 || QUALIFIER.matcher(body).find() || QUALIFIER.matcher(question).find()) return false;
        var record=RECORD.matcher(StatementEquivalence.canonical(body));
        if (!record.matches()) return false;
        String noun=record.group(1),id=record.group(2),field=record.group(3);
        var ids=ID.matcher(question).results().map(r->r.group()).distinct().toList();
        if (!ids.equals(java.util.List.of(id))) return false;
        String point=record.group(5),verdict=record.group(6),action=record.group(7);
        String q=question.replace(" ","");
        String candidate=StatementEquivalence.canonical(answer);
        String prefix="(?:"+Pattern.quote(noun+id)+"|"+Pattern.quote(id+noun)+"|"+Pattern.quote(id)+")";
        String measurement=Pattern.quote(field+"为"+record.group(4));
        String policy=Pattern.quote(point+verdict+action);
        if (q.contains(point) && q.contains(action) && !q.contains(field)) {
            if (!q.matches(prefix+"在?"+Pattern.quote(point)+"(?:能不能|可否|能否|是否可以|可以|是否允许)"+Pattern.quote(action)+"吗?[?？]?"))
                return false;
            String affirmation=verdict.equals("允许")?"(?:是的，)?":"";
            return candidate.matches(affirmation+"(?:"+prefix+")?在?"+policy);
        }
        if (!q.contains(field) || q.contains(point) || q.contains(action) || field.contains(action)) return false;
        return q.matches(prefix+"的?"+Pattern.quote(field)+"(?:是|为)?(?:多少|多久|多长)[？?]?")
                && candidate.matches(prefix+"的?"+measurement+"(?:。"+policy+")?");
    }
}
