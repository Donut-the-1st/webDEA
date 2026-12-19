/** Python's number formatting, for messages that must read like pyDEA's. */

/** Python's '{:.Ng}'.format(x). */
export function formatG(x: number, precision = 6): string {
  if (Number.isNaN(x)) return 'nan';
  if (!Number.isFinite(x)) return x > 0 ? 'inf' : '-inf';
  if (x === 0) return Object.is(x, -0) ? '-0' : '0';
  const p = Math.max(precision, 1);
  const [mantissa, exponentText] = x.toExponential(p - 1).split('e');
  const exponent = Number(exponentText);
  if (exponent < -4 || exponent >= p) {
    const m = mantissa!.includes('.') ? mantissa!.replace(/0+$/, '').replace(/\.$/, '') : mantissa!;
    const sign = exponent < 0 ? '-' : '+';
    return `${m}e${sign}${String(Math.abs(exponent)).padStart(2, '0')}`;
  }
  const fixed = x.toFixed(Math.max(p - 1 - exponent, 0));
  return fixed.includes('.') ? fixed.replace(/0+$/, '').replace(/\.$/, '') : fixed;
}

/** Python's repr() / str() of a float. */
export function formatFloat(x: number): string {
  if (Number.isNaN(x)) return 'nan';
  if (!Number.isFinite(x)) return x > 0 ? 'inf' : '-inf';
  if (Number.isInteger(x) && Math.abs(x) < 1e16) return `${Object.is(x, -0) ? '-0' : x.toFixed(0)}.0`;
  const shortest = String(x); // shortest round-trip digits, as Python's repr
  const match = /^(-?)(\d)(?:\.(\d+))?e([+-]\d+)$/.exec(shortest);
  if (match) {
    const exponent = Number(match[4]);
    const digits = match[2]! + (match[3] ?? '');
    if (exponent >= -4 && exponent < 16) {
      // JavaScript uses exponent notation from 1e21 and below 1e-6; Python from 1e16 and below 1e-4
      return match[1]! + (exponent < 0 ? `0.${'0'.repeat(-exponent - 1)}${digits}` : digits.padEnd(exponent + 1, '0'));
    }
    return `${match[1]}${match[2]}${match[3] ? `.${match[3]}` : ''}e${exponent < 0 ? '-' : '+'}${String(Math.abs(exponent)).padStart(2, '0')}`;
  }
  const abs = Math.abs(x);
  if (abs >= 1e16) {
    const [m, e] = x.toExponential().split('e');
    const exponent = Number(e);
    return `${m}e${exponent < 0 ? '-' : '+'}${String(Math.abs(exponent)).padStart(2, '0')}`;
  }
  if (abs < 1e-4) {
    const [m, e] = x.toExponential().split('e');
    const exponent = Number(e);
    return `${m}e-${String(Math.abs(exponent)).padStart(2, '0')}`;
  }
  return shortest;
}

/**
 * Python's '%.6f' % x (or '%.Nf' for another number of digits): the exact
 * binary value rounded half to even, so ties such as 1/128 = 0.0078125 give
 * 0.007812 as in Python (JavaScript's toFixed gives 0.007813). Keeps the
 * sign of negative zero and of negative values that round to zero.
 */
export function formatFixed(x: number, digits = 6): string {
  if (Number.isNaN(x)) return 'nan';
  if (!Number.isFinite(x)) return x > 0 ? 'inf' : '-inf';
  const negative = x < 0 || Object.is(x, -0);
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, Math.abs(x));
  const bits = view.getBigUint64(0);
  const exponentBits = Number((bits >> 52n) & 0x7ffn);
  let mantissa = bits & ((1n << 52n) - 1n);
  let exponent: number;
  if (exponentBits === 0) exponent = -1074;
  else {
    mantissa |= 1n << 52n;
    exponent = exponentBits - 1075;
  }
  // |x| * 10^digits = mantissa * 2^exponent * 10^digits = numerator / denominator
  let numerator = mantissa * 10n ** BigInt(digits);
  let denominator = 1n;
  if (exponent >= 0) numerator <<= BigInt(exponent);
  else denominator <<= BigInt(-exponent);
  let quotient = numerator / denominator;
  const twiceRemainder = 2n * (numerator % denominator);
  if (twiceRemainder > denominator || (twiceRemainder === denominator && (quotient & 1n) === 1n)) quotient += 1n;
  const text = quotient.toString().padStart(digits + 1, '0');
  const fixed = digits > 0 ? `${text.slice(0, -digits)}.${text.slice(-digits)}` : text;
  return (negative ? '-' : '') + fixed;
}

/** The exact value of a finite double as numerator / denominator (both non-negative), and its sign. */
function exactValue(x: number): { negative: boolean; numerator: bigint; denominator: bigint } {
  const view = new DataView(new ArrayBuffer(8));
  view.setFloat64(0, Math.abs(x));
  const bits = view.getBigUint64(0);
  const exponentBits = Number((bits >> 52n) & 0x7ffn);
  let mantissa = bits & ((1n << 52n) - 1n);
  let exponent: number;
  if (exponentBits === 0) exponent = -1074;
  else {
    mantissa |= 1n << 52n;
    exponent = exponentBits - 1075;
  }
  return exponent >= 0
    ? { negative: x < 0 || Object.is(x, -0), numerator: mantissa << BigInt(exponent), denominator: 1n }
    : { negative: x < 0 || Object.is(x, -0), numerator: mantissa, denominator: 1n << BigInt(-exponent) };
}

/**
 * The number Python's '%.16g' % x writes (or '%.Ng' for another number of
 * significant digits), read back as a double: the exact binary value
 * rounded half to even to that many significant digits. openpyxl writes
 * every number in an xlsx file this way, so pyDEA's xlsx files hold 16
 * significant digits. nan and infinities are returned as they are.
 */
export function roundSignificant(x: number, digits = 16): number {
  if (!Number.isFinite(x) || x === 0) return x;
  const { negative, numerator, denominator } = exactValue(x);
  // decimal exponent e with 10^e <= |x| < 10^(e+1), from an estimate corrected exactly
  let e = Math.floor(Math.log10(Math.abs(x)));
  const pow = (n: number) => 10n ** BigInt(n);
  const atLeast = (k: number) => (k >= 0 ? numerator >= pow(k) * denominator : numerator * pow(-k) >= denominator);
  while (!atLeast(e)) e--;
  while (atLeast(e + 1)) e++;
  // scaled = |x| * 10^(digits - 1 - e), rounded half to even
  const shift = digits - 1 - e;
  const num = shift >= 0 ? numerator * pow(shift) : numerator;
  const den = shift >= 0 ? denominator : denominator * pow(-shift);
  let q = num / den;
  const twice = 2n * (num % den);
  if (twice > den || (twice === den && (q & 1n) === 1n)) q += 1n;
  const value = Number(`${q}e${-shift}`);
  return negative ? -value : value;
}
