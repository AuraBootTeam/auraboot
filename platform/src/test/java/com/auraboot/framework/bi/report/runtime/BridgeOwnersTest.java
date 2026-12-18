package com.auraboot.framework.bi.report.runtime;

import static org.junit.jupiter.api.Assertions.*;

import org.junit.jupiter.api.Test;

import java.math.BigDecimal;
import java.util.*;

class BridgeOwnersTest {
    @Test
    void duplicateOwnershipIsIdempotentAndTiesFollowBusinessKeys() {
        var owners = new BridgeOwners(Comparator.reverseOrder());
        owners.add(1, new BigDecimal("0.4"));
        owners.add(2, new BigDecimal("0.4"));
        owners.add(1, new BigDecimal("0.40"));
        owners.add(3, new BigDecimal("0.2"));
        assertEquals(List.of(3, 2, 1), List.copyOf(owners.ids()));
        assertArrayEquals(
                new BigDecimal[] {
                    new BigDecimal("0.00"), new BigDecimal("0.01"), new BigDecimal("0.00")
                },
                owners.split(new BigDecimal("0.01")));
        assertArrayEquals(
                new BigDecimal[] {
                    new BigDecimal("-2.00"), new BigDecimal("-4.00"), new BigDecimal("-4.00")
                },
                owners.split(BigDecimal.TEN.negate()));
    }

    @Test
    void rejectsMissingNegativeZeroAndConflictingWeights() {
        var owners = new BridgeOwners(Comparator.naturalOrder());
        assertThrows(RunProtocol.Problem.class, () -> owners.add(1, null));
        assertThrows(RunProtocol.Problem.class, () -> owners.add(1, "2"));
        assertThrows(RunProtocol.Problem.class, () -> owners.add(1, -1));
        owners.add(1, 0);
        assertEquals(
                "BRIDGE_WEIGHT_ZERO",
                assertThrows(RunProtocol.Problem.class, owners::validate).getMessage());
        assertEquals(
                "BRIDGE_WEIGHT_CONFLICT",
                assertThrows(RunProtocol.Problem.class, () -> owners.add(1, 2)).getMessage());
    }

    @Test
    void exactSignedConservationAtDifferentScales() {
        var random = new Random(3081);
        for (int n = 2; n <= 60; n++) {
            var owners = new BridgeOwners(Comparator.naturalOrder());
            owners.add(0, 0);
            for (int i = 1; i < n; i++)
                owners.add(i, BigDecimal.valueOf(random.nextInt(999) + 1, i % 6));
            for (var raw :
                    List.of(
                            "0",
                            "0.001",
                            "99999999999999999999999999999.123456",
                            "10.00",
                            "0.07")) {
                var amount = new BigDecimal(raw);
                var forward = owners.split(amount);
                var reverse = owners.split(amount.negate());
                assertEquals(0, forward[0].signum());
                assertEquals(
                        0,
                        amount.compareTo(
                                Arrays.stream(forward).reduce(BigDecimal.ZERO, BigDecimal::add)));
                for (int i = 0; i < n; i++) assertEquals(forward[i].negate(), reverse[i]);
            }
        }
    }

    @Test
    void onlyNumericFieldsFromTheImmediateParentAreAccepted() throws Exception {
        var json = new com.fasterxml.jackson.databind.ObjectMapper();
        var parent =
                json.readTree(
                        "{\"fields\":[{\"id\":\"key\",\"type\":\"string\"},{\"id\":\"w\",\"type\":\"decimal\",\"nullable\":true}]}");
        var keys = List.of(new SharedDatasets.Key("key", "key"));
        List<Map<String, Object>> rows = List.of(Map.of("key", "x"), Map.of("key", "x"));
        for (String field : List.of("key", "missing", "w")) {
            var join =
                    new SharedDatasets.Join(
                            "detail", keys, false, false, false, null, false, field);
            var issues = new ArrayList<String>();
            if (field.equals("w")) {
                SharedDatasets.inspect(join, rows, rows, parent, parent, issues);
                assertTrue(issues.isEmpty());
            } else
                assertThrows(
                        RunProtocol.Problem.class,
                        () -> SharedDatasets.inspect(join, rows, rows, parent, parent, issues));
        }
    }
}
