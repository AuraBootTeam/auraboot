package com.auraboot.framework.semantic.service;

import com.auraboot.framework.semantic.entity.AbSemanticQueryLog;
import com.auraboot.framework.semantic.mapper.AbSemanticQueryLogMapper;
import lombok.RequiredArgsConstructor;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** Successful reads may run under the read-only BI transaction. Keep log writes independent. */
@Service
@RequiredArgsConstructor
public class SemanticQueryJournal {
    private final AbSemanticQueryLogMapper logs;

    @Transactional(propagation = Propagation.REQUIRES_NEW)
    public void append(AbSemanticQueryLog row) {
        logs.insert(row);
    }
}
