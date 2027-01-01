package com.auraboot.framework.rag.service;

import java.util.*;
import static com.auraboot.framework.rag.service.RoleTable.Role;

/** Supervised cosine nearest-neighbour model for short multilingual column labels.
 * Training data contains header text only. Unknown or competing classes abstain. */
final class HeaderModel {
    record Sample(Role role,String label) {}
    private record Example(Role role,Set<String> features) {}
    private final List<Example> examples;
    HeaderModel(List<Sample> training) {
        examples=training.stream().map(s->new Example(s.role,features(s.label))).toList();
    }
    private static Set<String> features(String text) {
        String s="^"+text.toLowerCase(Locale.ROOT).replaceAll("[^\\p{L}]","")+"$";
        Set<String> tokens=new HashSet<>();
        for(int n=2;n<=3;n++) for(int i=0;i+n<=s.length();i++) tokens.add(s.substring(i,i+n));
        return tokens;
    }
    Role predict(String label) {
        if(label.length()>40 || !label.matches("[\\p{L} .:/()-]{3,40}")) return Role.UNKNOWN;
        var features=features(label);
        EnumMap<Role,Double> scores=new EnumMap<>(Role.class);
        for(var e:examples) {
            int hits=0;
            for(var token:features) if(e.features.contains(token)) hits++;
            scores.merge(e.role,hits/Math.sqrt(features.size()*e.features.size()),Math::max);
        }
        var ranked=scores.entrySet().stream().sorted(Map.Entry.<Role,Double>comparingByValue().reversed()).toList();
        if(ranked.isEmpty() || ranked.getFirst().getValue()<0.84 ||
                ranked.size()>1 && ranked.getFirst().getValue()-ranked.get(1).getValue()<0.12) return Role.UNKNOWN;
        return ranked.getFirst().getKey();
    }
    static final HeaderModel DEFAULT=train();
    private static HeaderModel train() {
        List<Sample> data=new ArrayList<>();
        for(String line:"""
                FIELD Electrical characteristic|Physical parameter|Performance parameter|Parameter name|Technical characteristic|Messgröße|Kenngröße|参数名称|特性名称
                CONDITION Measurement condition|Operating condition|Test condition|Test environment|Prüfbedingung|测量条件|工作条件
                VALUE Rated value|Measured value|Parameter value|Messwert|额定数值
                SUBJECT Model number|Product code|Part number|产品型号
                UNIT Unit of measure|Measurement unit|Einheit|计量单位
                MAX Maximum value|Upper limit|Maximalwert|最大数值
                MIN Minimum value|Lower limit|Minimalwert|最小数值
                TYP Typical value|Typischer Wert|典型数值
                """.lines().toList()) {
            var pair=line.split(" ",2);
            for(var label:pair[1].split("[|]")) data.add(new Sample(Role.valueOf(pair[0]),label));
        }
        return new HeaderModel(data);
    }
}
