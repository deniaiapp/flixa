import { describe, expect, it } from "vitest";
import { qrModules, qrPath } from "./qr";

const draw = (modules: boolean[][]) =>
  modules.map((row) => row.map((dark) => (dark ? "#" : ".")).join(""));
/** A number that changes with any module of a code. */
const digest = (modules: boolean[][]) => {
  let hash = 7;
  for (const row of modules) {
    for (const dark of row) {
      hash = (Math.imul(hash, 31) + (dark ? 1 : 2)) >>> 0;
    }
  }
  return hash;
};

// The expected codes below were compared, module by module and for all eight masks, with
// the ones the `qrcode` package (1.5.4) makes for the same text in byte mode at level M.
describe("qrModules", () => {
  it("encodes a short text as a version 1 code", () => {
    expect(draw(qrModules("a", 0))).toEqual([
      "#######.....#.#######",
      "#.....#.###.#.#.....#",
      "#.###.#...##..#.###.#",
      "#.###.#..#..#.#.###.#",
      "#.###.#.#.#.#.#.###.#",
      "#.....#..##.#.#.....#",
      "#######.#.#.#.#######",
      "...........##........",
      "#.#.#.#..#.#....#..#.",
      ".##..#.####...#...##.",
      "...#.##.#...#...#...#",
      "#.......##....#...#..",
      "#....##.#...#.#.#.#.#",
      "........#..#.#.#.#.##",
      "#######....#.###.####",
      "#.....#..#.###.###...",
      "#.###.#.#..#.###.##.#",
      "#.###.#.......#...##.",
      "#.###.#.#...#...#...#",
      "#.....#..##...#...##.",
      "#######.##..#.#.#.###",
    ]);
  });

  it("encodes a pairing link (two blocks, an alignment pattern)", () => {
    const link = `http://100.101.102.103:47821/#${"A".repeat(43)}`;
    expect(qrModules(link, 0)).toHaveLength(37);
    expect(digest(qrModules(link, 0))).toBe(3184577447);
    expect(digest(qrModules(link, 5))).toBe(2091676356);
    // Left to itself it picks the mask that reads best, the same one every time.
    expect(digest(qrModules(link))).toBe(2492980613);
  });

  it("grows with the text, up to version 10", () => {
    expect(qrModules("x".repeat(14))).toHaveLength(21);
    expect(qrModules("x".repeat(15))).toHaveLength(25);
    expect(qrModules("x".repeat(213))).toHaveLength(57);
    expect(() => qrModules("x".repeat(214))).toThrow(/too long/);
    // Bytes count, not characters.
    expect(() => qrModules("日".repeat(72))).toThrow(/too long/);
  });

  it("draws the dark modules as squares inside a quiet zone", () => {
    expect(
      qrPath([
        [true, false],
        [false, true],
      ]),
    ).toBe("M4,4h1v1h-1zM5,5h1v1h-1z");
  });
});
