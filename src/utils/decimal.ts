import { Decimal } from "decimal.js";

export function d(value: Decimal.Value): Decimal {
  return new Decimal(value);
}

export function sum(values: Decimal.Value[]): Decimal {
  return values.reduce<Decimal>((acc, value) => acc.plus(value), new Decimal(0));
}

export function stringify(value: Decimal.Value, precision = 12): string {
  return new Decimal(value).toFixed(precision).replace(/\.?0+$/, "");
}

export function max(a: Decimal.Value, b: Decimal.Value): Decimal {
  return Decimal.max(new Decimal(a), new Decimal(b));
}
