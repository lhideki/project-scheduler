// Use the decimal representation of a finite number. Multiplying the binary
// approximation directly can turn 1.005 days into 100.49999999999999 units.
export function decimalRatio(value) {
  const [coefficient, exponent = "0"] = String(value).split("e");
  const [whole, fraction = ""] = coefficient.split(".");
  const digits = BigInt(whole + fraction);
  const places = fraction.length - Number(exponent);
  if (places < 0) return { units: digits * 10n ** BigInt(-places), scale: 1n };
  return { units: digits, scale: 10n ** BigInt(places) };
}

// WBS entry and the planned side of a forecast use the same half-up rule.
// Loading a plan does not round its raw effort or the resource ledger.
export function effortHundredths(days) {
  if (!Number.isFinite(days)) return NaN;
  if (days <= 0) return 0;
  const { units, scale } = decimalRatio(days);
  return Number((units * 100n + scale / 2n) / scale);
}
