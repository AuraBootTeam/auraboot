package com.auraboot.framework.rag.service;

import java.util.*;

/** Compose labels only when every token has a translation. Never translate a model or a unit. */
final class EngineeringLexicon {
    private EngineeringLexicon() {}
    private static final Map<String,String> WORDS=new LinkedHashMap<>();
    static {
        String terms="""
                额定 rated nominal
                最大 maximum max
                最小 minimum min
                典型 typical typ
                峰值 peak
                持续 continuous
                重复 repetitive
                有效值 rms
                平均 average
                直流 dc
                交流 ac
                输入 input
                输出 output
                反向 reverse
                正向 forward
                阻断 blocking
                击穿 breakdown
                开路 opencircuit
                短路 shortcircuit
                电压 voltage
                电流 current
                电阻 resistance
                电容 capacitance
                电感 inductance
                功率 power
                效率 efficiency
                频率 frequency
                温度 temperature
                压力 pressure
                湿度 humidity
                精度 accuracy
                灵敏度 sensitivity
                线性度 linearity
                分辨率 resolution
                重复精度 repeatability
                距离 distance
                检测 sensing detection
                波长 wavelength
                激光 laser
                供电 supply
                工作 operating working
                储存 storage
                睡眠 sleep
                待机 standby
                漏电流 leakagecurrent
                空载 noload
                负载 load
                转速 rotationalspeed
                速度 speed
                流量 flowrate
                质量 mass
                重量 weight
                长度 length
                宽度 width
                高度 height
                直径 diameter
                响应 response
                时间 time
                延迟 delay
                集电极 collector
                发射极 emitter
                基极 base
                热 thermal
                阻抗 impedance
                扭矩 torque
                绝缘 insulation
                容量 capacity
                能量 energy
                振动 vibration
                典型值 typicalvalue
                """;
        for(String line:terms.lines().toList()) {
            String[] pair=line.split(" ");
            for(int i=1;i<pair.length;i++) WORDS.put(pair[i],pair[0]);
        }
    }
    static String field(String raw) {
        if(raw.length()>80 || !raw.matches("[a-zA-Z −-]+")) return raw;
        String rest=raw.toLowerCase(Locale.ROOT).replaceAll("[ −-]","");
        StringBuilder label=new StringBuilder();
        while(!rest.isEmpty()) {
            String best="";
            for(var token:WORDS.keySet()) if(token.length()>best.length() && rest.startsWith(token)) best=token;
            if(best.isEmpty()) return raw;
            label.append(WORDS.get(best));
            rest=rest.substring(best.length());
        }
        return label.toString();
    }

    static String expand(String query) {
        Set<String> extra=new LinkedHashSet<>();
        for(var e:WORDS.entrySet()) {
            if(query.contains(e.getValue()) && e.getKey().length()>=4) extra.add(e.getKey());
            if(extra.size()>=10) break;
        }
        return extra.isEmpty()?query:query+" "+String.join(" ",extra);
    }
}
