package com.auraboot.framework.rag.service;

import java.math.BigDecimal;
import java.util.Objects;

/** Document-local identity. Persist the containing document ID with the serialized chunk. */
record ManufacturingFact(String subject,String property,String condition,BigDecimal value,
                         String modifier,String unit,int page,int row,int column,String source) {
    ManufacturingFact {
        Objects.requireNonNull(value);
        Objects.requireNonNull(condition);
        if(subject.isBlank() || property.isBlank() || unit.isBlank() || page<1 || row<0 || column<0
                || source.isBlank() || !modifier.matches("[±<>≤≥]?")) throw new IllegalArgumentException("Invalid measurement");
    }
    static ManufacturingFact of(String subject,String property,String condition,String raw,String unit,
                                int page,int row,int column,String source) {
        var modifier=raw.replaceFirst("[+−0-9-].*$","");
        var number=new BigDecimal(raw.substring(modifier.length()).replace(",","").replace('−','-'));
        return new ManufacturingFact(subject,property,condition,number,modifier,unit,page,row,column,source);
    }
    String quantity() { return modifier+value.toPlainString()+unit; }
}
