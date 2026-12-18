package com.auraboot.framework.bi.report.runtime;

import static com.auraboot.framework.bi.report.runtime.RunProtocol.require;

import java.math.BigDecimal;
import java.math.BigInteger;
import java.util.Arrays;
import java.util.Comparator;
import java.util.SortedMap;
import java.util.TreeMap;

/** One bridge key, ordered by the root business grain rather than query order. */
final class BridgeOwners {
    private final SortedMap<Integer, BigDecimal> owners;
    private BigDecimal total = BigDecimal.ZERO;

    BridgeOwners(Comparator<Integer> order) {
        owners = new TreeMap<>(order);
    }

    java.util.Set<Integer> ids() {
        return owners.keySet();
    }

    void add(int owner, Object value) {
        require(value instanceof Number, 422, "BRIDGE_WEIGHT_VALUE");
        var weight =
                value instanceof BigDecimal decimal ? decimal : new BigDecimal(value.toString());
        require(weight.signum() >= 0, 422, "BRIDGE_WEIGHT_VALUE");
        var old = owners.putIfAbsent(owner, weight);
        require(old == null || old.compareTo(weight) == 0, 422, "BRIDGE_WEIGHT_CONFLICT");
        if (old == null) total = total.add(weight);
    }

    void validate() {
        require(total.signum() > 0, 422, "BRIDGE_WEIGHT_ZERO");
    }

    // Allocate absolute integral minor units, then restore the sign. Stable sorting
    // keeps the business grain as the tie breaker, including for negative reversals.
    BigDecimal[] split(BigDecimal amount) {
        validate();
        if (owners.size() == 1) return new BigDecimal[] {amount};
        int scale = Math.max(2, amount.scale());
        var units = amount.abs().movePointRight(scale);
        var remaining = units.toBigIntegerExact();
        var shares = new BigDecimal[owners.size()];
        var fractions = new BigDecimal[owners.size()];
        var rank = new Integer[owners.size()];
        int i = 0;
        for (var weight : owners.values()) {
            var qr = units.multiply(weight).divideAndRemainder(total);
            BigInteger whole = qr[0].toBigIntegerExact();
            remaining = remaining.subtract(whole);
            shares[i] = new BigDecimal(amount.signum() < 0 ? whole.negate() : whole, scale);
            fractions[i] = qr[1];
            rank[i] = i;
            i++;
        }
        if (remaining.signum() > 0) {
            Arrays.sort(rank, (a, b) -> fractions[b].compareTo(fractions[a]));
            var unit = BigDecimal.valueOf(amount.signum(), scale);
            int count = remaining.intValueExact();
            for (i = 0; i < count; i++) shares[rank[i]] = shares[rank[i]].add(unit);
        }
        return shares;
    }
}
