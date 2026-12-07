import { Decimal } from 'decimal.js';

Decimal.set({
  precision: 20,
  rounding: Decimal.ROUND_HALF_UP,
});

export function toDecimal(value: string | number | Decimal): Decimal {
  return new Decimal(value);
}

export function roundMoney(value: string | number | Decimal, scale = 2): string {
  return new Decimal(value).toDecimalPlaces(scale, Decimal.ROUND_HALF_UP).toFixed(scale);
}

export function addMoney(...values: Array<string | number | Decimal>): string {
  const sum = values.reduce<Decimal>((acc, v) => acc.plus(new Decimal(v)), new Decimal(0));
  return roundMoney(sum);
}

export function multiplyMoney(a: string | number | Decimal, b: string | number | Decimal): string {
  return roundMoney(new Decimal(a).times(new Decimal(b)));
}

export function calculatePercent(baseAmount: string | number | Decimal, percent: string | number | Decimal): string {
  return roundMoney(new Decimal(baseAmount).times(new Decimal(percent)).dividedBy(100));
}
