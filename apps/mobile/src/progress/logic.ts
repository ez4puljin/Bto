import { Decimal } from '@tugeel/shared/money';

// The numbers behind «Борлуулалтын биелэлт»'s bars. Pure, so they are tested without a phone.

/** «62.5%» from the server's `62.50`. */
export const percentText = (value: string): string => `${new Decimal(value).toFixed()}%`;

/** A part of a whole from 0 to 1, for a bar's width. */
export function shareOf(part: string, whole: string): number {
  const all = new Decimal(whole);
  if (all.lte(0)) return 0;
  return Decimal.max(0, Decimal.min(1, new Decimal(part).div(all))).toNumber();
}

export interface ChartColumn {
  point: string;
  /** The whole store's net sales. */
  total: string;
  /** Each till's part of the chart's height, 0 to 1; a till that gave back more than it sold is 0. */
  shares: number[];
}

/** The tills stacked by hour or day; the tallest column fills the chart. */
export function chartColumns(
  points: readonly string[],
  tills: readonly { nets: readonly string[] }[],
): ChartColumn[] {
  const columns = points.map((point, at) => {
    const nets = tills.map((till) => new Decimal(till.nets[at] ?? 0));
    const drawn = nets.map((net) => Decimal.max(0, net));
    const sum = (values: readonly Decimal[]) =>
      values.reduce<Decimal>((total, value) => total.plus(value), new Decimal(0));
    return { point, total: sum(nets).toFixed(2), drawn, height: sum(drawn) };
  });
  const tallest = Decimal.max(0, ...columns.map((column) => column.height));
  return columns.map(({ point, total, drawn }) => ({
    point,
    total,
    shares: drawn.map((net) => (tallest.gt(0) ? net.div(tallest).toNumber() : 0)),
  }));
}

/** Which columns carry a label: all when they are few, else every fifth from the first. */
export const labelled = (index: number, count: number): boolean => count <= 10 || index % 5 === 0;

/** The person's own places first, the others in the server's order. */
export const ownFirst = <T extends { mine: boolean }>(rows: readonly T[]): T[] => [
  ...rows.filter((row) => row.mine),
  ...rows.filter((row) => !row.mine),
];
