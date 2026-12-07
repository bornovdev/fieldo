import { Decimal } from 'decimal.js';

const MoneyDecimal = Decimal.clone({
  precision: 20,
  rounding: Decimal.ROUND_HALF_UP,
});

export function toDecimal(value: string | number | Decimal): Decimal {
  return new MoneyDecimal(value);
}

export function roundMoney(value: string | number | Decimal, scale = 2): string {
  return new MoneyDecimal(value).toDecimalPlaces(scale, MoneyDecimal.ROUND_HALF_UP).toFixed(scale);
}

export function addMoney(...values: Array<string | number | Decimal>): string {
  const sum = values.reduce<Decimal>((acc, v) => acc.plus(new MoneyDecimal(v)), new MoneyDecimal(0));
  return roundMoney(sum);
}

export function multiplyMoney(a: string | number | Decimal, b: string | number | Decimal): string {
  return roundMoney(new MoneyDecimal(a).times(new MoneyDecimal(b)));
}

export function calculatePercent(baseAmount: string | number | Decimal, percent: string | number | Decimal): string {
  return roundMoney(new MoneyDecimal(baseAmount).times(new MoneyDecimal(percent)).dividedBy(100));
}
