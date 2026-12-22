import { describe, it, expect } from 'vitest';
import { projectPaths } from './geography';
describe('geographic chart projection', () => {
  it('preserves empty series and coincident dateline samples', () => {
    expect(projectPaths([[]])).toEqual([[]]);
    expect(projectPaths([[[180, 0]], [[-180, 0]]])).toEqual([[[300, 141]], [[300, 141]]]);
  });
  it('keeps track direction over repeated crossings without changing the input', () => {
    const points = [
      [178, 0],
      [-179, 0],
      [179, 0],
      [-178, 0],
    ];
    const before = structuredClone(points);
    expect(projectPaths([points])[0].map(([x]) => x)).toEqual([60, 420, 180, 540]);
    expect(points).toEqual(before);
  });
  it('keeps both flow directions short in the presence of a remote point', () => {
    const [east, west] = projectPaths([
      [
        [179, 0],
        [-179, 0],
      ],
      [
        [-179, 0],
        [179, 0],
      ],
      [[0, 0]],
    ]);
    expect(east[1][0] - east[0][0]).toBeCloseTo((480 * 2) / 181);
    expect(west).toEqual([...east].reverse());
  });
  it('projects a hole and its region together across the meridian', () => {
    const [outer, hole] = projectPaths(
      [
        [
          [178, 0],
          [-178, 0],
          [-178, 4],
          [178, 4],
          [178, 0],
        ],
        [
          [-179, 1],
          [179, 1],
          [179, 3],
          [-179, 3],
          [-179, 1],
        ],
      ],
      [0, 0],
    );
    expect(outer[0]).toEqual([202, 239]);
    expect(outer[2]).toEqual([398, 43]);
    expect(hole[0]).toEqual([349, 190]);
    expect(hole[2]).toEqual([251, 92]);
  });
  it('retains equal scale on ordinary maps and does not flip 180 degree ties', () => {
    expect(
      projectPaths([
        [
          [-90, 1],
          [90, 1],
        ],
      ]),
    ).toEqual([
      [
        [60, 141],
        [540, 141],
      ],
    ]);
    expect(
      projectPaths([
        [
          [-1, 0],
          [1, 2],
        ],
      ]),
    ).toEqual([
      [
        [202, 239],
        [398, 43],
      ],
    ]);
  });
});
