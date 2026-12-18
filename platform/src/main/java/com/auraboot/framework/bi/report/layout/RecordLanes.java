package com.auraboot.framework.bi.report.layout;

import static com.auraboot.framework.bi.report.layout.PaperLayout.*;

import java.util.*;

/** Records are measured in source order. Only transpose the records that fit on this sheet. */
record RecordLanes(int top, int left, int width, int count, int lanes, int depth, boolean across) {
    int bottom() {
        return top + Math.ceilDiv(count, lanes) * depth;
    }

    void reserve(List<Line> lines, boolean[] locked) {
        double[] max = new double[depth];
        for (int i = top; i < bottom(); i++) {
            int r = (i - top) % depth;
            max[r] = Math.max(max[r], lines.get(i).height());
            if (r != 0) locked[i] = true;
        }
        for (int i = top; i < bottom(); i++) {
            var l = lines.get(i);
            lines.set(i, new Line(i, l.track(), max[(i - top) % depth], l.boxes()));
        }
    }

    record Slot(int lane, int line) {}

    static Slot down(int k, int n, int lanes) {
        int shortSize = n / lanes, remainder = n % lanes, longRecords = (shortSize + 1) * remainder;
        if (k < longRecords) return new Slot(k / (shortSize + 1), k % (shortSize + 1));
        return new Slot(remainder + (k - longRecords) / shortSize, (k - longRecords) % shortSize);
    }

    void balance(List<Line> lines, int first, int end) {
        if (across) return;
        int a = Math.max(top, first), b = Math.min(bottom(), end);
        if (b <= a) return;
        int n = Math.min(count - (a - top) / depth * lanes, (b - a) / depth * lanes);
        require(n > 0 && (b - a) % depth == 0, "LANE_PAGE");
        var placed = new ArrayList<List<Box>>();
        for (int i = a; i < b; i++) placed.add(new ArrayList<>());
        for (int i = a; i < b; i++)
            for (var box : lines.get(i).boxes()) {
                int x = box.x() - left;
                if (x < 0 || x >= lanes * width) {
                    placed.get(i - a).add(box);
                    continue;
                }
                int k = (i - a) / depth * lanes + x / width;
                require(k < n, "LANE_RANGE");
                var slot = down(k, n, lanes);
                int to = slot.line() * depth + (i - a) % depth;
                placed.get(to)
                        .add(
                                new Box(
                                        box.id(),
                                        box.row(),
                                        box.column(),
                                        left + slot.lane() * width + x % width,
                                        box.colspan(),
                                        box.rowspan(),
                                        box.raw(),
                                        box.ink(),
                                        box.child(),
                                        box.figure()));
            }
        for (int i = a; i < b; i++) {
            var l = lines.get(i);
            var cells = placed.get(i - a);
            cells.sort(Comparator.comparingInt(Box::x));
            lines.set(i, new Line(i, l.track(), l.height(), cells));
        }
    }
}
