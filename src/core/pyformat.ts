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
