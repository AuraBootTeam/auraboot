package com.auraboot.framework.bi.controller;

import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.mockito.Mockito.*;

import com.auraboot.framework.bi.report.runtime.RunLedger;
import com.auraboot.framework.bi.report.runtime.RunProtocol.Command;
import com.auraboot.framework.bi.report.runtime.RunProtocol.View;
import com.auraboot.framework.bi.report.runtime.RuntimeWorker;
import java.util.UUID;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.mockito.InjectMocks;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.junit.jupiter.api.extension.ExtendWith;

@ExtendWith(MockitoExtension.class)
class ReportSubmissionTest {
    @Mock RunLedger ledger;
    @Mock RuntimeWorker worker;
    @InjectMocks ReportRuntimeController controller;

    @ParameterizedTest
    @CsvSource({
        "'',false,SUCCEEDED,200",
        "'',false,RUNNING,202",
        "'wait=2, RESPOND-ASYNC',true,QUEUED,202",
        "respond-async,true,WAIT_RETRY,202",
        "respond-async,true,SUCCEEDED,200",
        "no-respond-async,false,SUCCEEDED,200"
    })
    void submitsOnceAndUsesTheActualJobState(String prefer, boolean async, String state, int status) {
        var id = UUID.randomUUID();
        var command = mock(Command.class);
        var view = mock(View.class);
        when(view.state()).thenReturn(state);
        when(ledger.submit(command, "one", true)).thenReturn(id);
        if (async) when(ledger.status(id)).thenReturn(view);
        else when(worker.preview(id)).thenReturn(view);
        assertEquals(status, controller.submit(command, "one", true, prefer).getStatusCode().value());
        verify(ledger).submit(command, "one", true);
        if (async) verifyNoInteractions(worker);
        else verify(ledger, never()).status(id);
    }
}
