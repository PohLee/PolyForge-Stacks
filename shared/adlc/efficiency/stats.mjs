// Exact, normalized rational arithmetic. Decimal rounding belongs at serialization.
const gcd = (a, b) => b === 0n ? a : gcd(b, a % b);
export function rational(num, den = 1n) {
  num = BigInt(num); den = BigInt(den);
  if (den === 0n) throw new RangeError('Zero denominator');
  if (den < 0n) { num = -num; den = -den; }
  const divisor = gcd(num < 0n ? -num : num, den);
  return { num: num / divisor, den: den / divisor };
}
const asQ = value => typeof value === 'object' && value !== null ? rational(value.num, value.den) : rational(value);
export function add(a, b) { a = asQ(a); b = asQ(b); return rational(a.num * b.den + b.num * a.den, a.den * b.den); }
export function divide(a, b) { a = asQ(a); b = asQ(b); return rational(a.num * b.den, a.den * b.num); }
export function compare(a, b) { a = asQ(a); b = asQ(b); const d = a.num * b.den - b.num * a.den; return d < 0n ? -1 : d > 0n ? 1 : 0; }
export function sum(values) { return values.reduce(add, rational(0)); }
export function mean(values) { return values.length ? divide(sum(values), values.length) : { state: 'no-sample' }; }
export function median(values) {
  if (!values.length) return { state: 'no-sample' };
  const sorted = values.map(asQ).sort(compare), middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : divide(add(sorted[middle - 1], sorted[middle]), 2);
}
export function p90(values) {
  if (!values.length) return { state: 'no-sample' };
  const sorted = values.map(asQ).sort(compare);
  return sorted[Math.ceil(9 * sorted.length / 10) - 1];
}
export function roundHalfEven(value, decimals = 2) {
  if (!Number.isSafeInteger(decimals) || decimals < 0 || decimals > 100) throw new RangeError('Invalid decimal places');
  const q = asQ(value), scale = 10n ** BigInt(decimals), negative = q.num < 0n;
  const scaled = (negative ? -q.num : q.num) * scale;
  let whole = scaled / q.den; const remainder = scaled % q.den;
  if (remainder * 2n > q.den || (remainder * 2n === q.den && whole % 2n !== 0n)) whole++;
  const digits = whole.toString().padStart(decimals + 1, '0');
  return (negative && whole !== 0n ? '-' : '') + (decimals ? digits.slice(0, -decimals) + '.' + digits.slice(-decimals) : digits);
}
