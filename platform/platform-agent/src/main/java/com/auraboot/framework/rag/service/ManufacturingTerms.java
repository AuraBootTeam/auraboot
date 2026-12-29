package com.auraboot.framework.rag.service;

import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;

/** Bounded lexical hints. A single generic word must not authorize an excerpt. */
record ManufacturingTerms(List<String> anchors) {
    private record Alias(Pattern expression, String term) {
        Alias(String expression, String term) {
            this(Pattern.compile(expression), term);
        }
    }

    private static final List<Alias> ALIASES = List.of(
            new Alias("客诉|客户投诉|客户抱怨", "客户投诉"),
            new Alias("先回|首回|首次响应|第一次回复|首次回复", "首次响应"),
            new Alias("严重(?:毛病|问题|缺陷|不良)", "严重缺陷"),
            new Alias("停线|停产线|停掉产线|把线停|停机停产", "停线"),
            new Alias("待检|未检|没检|没验|未验|尚未检|还没做检验", "待检库存"),
            new Alias("可用量|可用库存|可用数|能用的库存", "可用库存"),
            new Alias("刮痕|刮伤|划痕|划伤", "划伤"),
            new Alias("判退|退货|拒收|退料", "判退"),
            new Alias("供货商|供应商|供方", "供应商"),
            new Alias("暂停下单|停止下单|暂停采购|暂停新订单|停单", "暂停新订单"),
            new Alias("没过检|检验不合格|验收不合格", "检验不合格"),
            new Alias("做好的货|成品|完工品", "成品"),
            new Alias("放行|准予出库", "放行"),
            new Alias("签字|签名|签核", "签字"),
            new Alias("连锡|桥连|焊锡短接", "桥连"),
            new Alias("怎么解决|纠正措施|如何解决|怎么处理|怎么修|改善措施", "纠正措施"),
            new Alias("贴片机|贴装机", "贴片机"),
            new Alias("吸力不够|真空不足|吸力不足|负压不足", "负压不足"),
            new Alias("先看|先检查|先查|首查", "首查"));

    static ManufacturingTerms from(String question) {
        List<String> terms = new ArrayList<>();
        for (Alias alias : ALIASES) {
            if (alias.expression.matcher(question).find()) terms.add(alias.term);
        }
        return new ManufacturingTerms(List.copyOf(terms));
    }

    String expand(String original) {
        return anchors.isEmpty() ? original : original + " " + String.join(" ", anchors);
    }

    boolean supportedBy(String text) {
        return anchors.size() >= 2 && anchors.stream().allMatch(text::contains);
    }
}
