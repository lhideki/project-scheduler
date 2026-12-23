import { describe, expect, it } from "vitest";
import { createLabelReservation } from "./networkLabels.js";

describe("ネットワーク図の依存ラベル", () => {
  it("隣接行の中央は維持し、中間タスクに隠れる位置と重なるラベルだけを避ける", () => {
    const nodes = [30, 112, 194, 276].map(y => ({ x: 30, y }));
    const reserve = createLabelReservation(nodes, 168, 56);
    expect(reserve(114, 99, 36)).toBe(true);
    expect(reserve(114, 140, 36)).toBe(false);
    expect(reserve(114, 181, 36)).toBe(true);
    expect(reserve(114, 181, 36)).toBe(false);
    expect(reserve(322, 181, 36)).toBe(true);
  });

  it("移動済みノードの端、異なる高さにある長いラベル、表示範囲の上端・左端も考慮する", () => {
    const reserve = createLabelReservation([{ x: 200, y: 112 }], 168, 56);
    expect(reserve(390, 140, 36)).toBe(false);
    expect(reserve(140, 102, 144)).toBe(false);
    expect(reserve(140, 89, 144)).toBe(true);
    expect(reserve(215, 106, 36)).toBe(false);
    expect(reserve(16, 80, 36)).toBe(false);
    expect(reserve(80, 8, 36)).toBe(false);
  });
});
