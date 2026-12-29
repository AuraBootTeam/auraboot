package com.auraboot.framework.aurabot.controller;

import static org.junit.jupiter.api.Assertions.*;
import static org.mockito.Mockito.*;

import com.auraboot.framework.agent.provider.ObservationService;

import org.junit.jupiter.api.Test;
import org.springframework.web.server.ResponseStatusException;

import java.sql.SQLException;
import java.util.List;

class AnalysisActionControllerTest {
    final ObservationService service = mock(ObservationService.class);
    final AnalysisActionController controller = new AnalysisActionController(null, service);
    final ObservationService.ObservationChange request =
            new ObservationService.ObservationChange("start", "watch", 0, 60, 10);
    final RuntimeException aborted = new RuntimeException(new SQLException("rollback", "40001"));

    @Test
    void startsNewTransactionAfterRollback() {
        var result = new ObservationService.ObservationFeed(List.of(), null);
        when(service.apply(request)).thenThrow(aborted).thenReturn(result);
        assertSame(result, controller.analysisObservations(request).getData());
        verify(service, times(2)).apply(request);
    }

    @Test
    void stopsRetryingUnderContention() {
        when(service.apply(request)).thenThrow(aborted);
        assertEquals(
                409,
                assertThrows(
                                ResponseStatusException.class,
                                () -> controller.analysisObservations(request))
                        .getStatusCode()
                        .value());
        verify(service, times(5)).apply(request);
    }

    @Test
    void unknownCommitOutcomeNeverRetries() {
        var unknown = new RuntimeException(new SQLException("connection", "08006"));
        when(service.apply(request)).thenThrow(unknown);
        assertSame(
                unknown,
                assertThrows(
                        RuntimeException.class, () -> controller.analysisObservations(request)));
        verify(service).apply(request);
    }
}
