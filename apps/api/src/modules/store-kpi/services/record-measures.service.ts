import { Injectable } from '@nestjs/common';
import { Decimal } from '@tugeel/shared/money';
import {
  averageKnown,
  type KpiSource,
  kpiMonthScore,
  sharePercent,
  unitCuts,
} from '@tugeel/shared/payroll';
import { addDays, businessDate } from '@tugeel/shared/time';
import { type CounterDay, CounterFiguresService } from '../../facility';
import { HrReportsService } from '../../hr';
import {
  type EditedReceiptProduct,
  ReceivingFiguresService,
  type SellerDayLines,
} from '../../inventory';
import type { KpiMeasured, KpiMeasureRequest } from '../../payroll';
import { type CameraDay, type CashierDayVoids, PosCheckFiguresService } from '../../pos';
import { basisOf } from '../measure-basis';

const FULL = new Decimal(100);

/** What the measures read, for the days any of the people is counted for. */
interface Records {
  voids: CashierDayVoids[];
  edits: EditedReceiptProduct[];
  lines: SellerDayLines[];
  counters: CounterDay[];
  camera: CameraDay[];
  /** The days each person punched in. */
  punched: Map<number, Set<string>>;
}

/**
 * The KPI measures of the work itself, read from what Bto already records (ADR-0392): the voids of a
 * cashier, the later edits of the receipts somebody booked, how much of a seller's entry had to be
 * corrected, the seller's counter on the spot and by video, and the camera operators' daily checks.
 * Nothing is stored: every recompute reads the records again.
 */
@Injectable()
export class RecordMeasuresService {
  constructor(
    private readonly checks: PosCheckFiguresService,
    private readonly receiving: ReceivingFiguresService,
    private readonly counters: CounterFiguresService,
    private readonly reports: HrReportsService,
  ) {}

  async measure(requests: readonly KpiMeasureRequest[]): Promise<KpiMeasured[]> {
    const mine = requests.filter(({ source }) => source in MEASURES);
    if (mine.length === 0) return [];
    const today = businessDate();
    const records = await this.read(mine, today);
    return mine.map((request) => {
      if (request.span.from === null) {
        return {
          userId: request.userId,
          itemKey: request.itemKey,
          scorePercent: FULL,
          basis: basisOf(MEASURES[request.source]!.kind, request, null, {}),
        };
      }
      const { userId, itemKey } = request;
      return { userId, itemKey, ...MEASURES[request.source]!.score(request, records, today) };
    });
  }

  private async read(requests: readonly KpiMeasureRequest[], today: string): Promise<Records> {
    const asked = new Set(requests.map(({ source }) => source));
    const firsts = requests.flatMap(({ span }) => (span.from === null ? [] : [span.from])).sort();
    const last = requests
      .map(({ span }) => span.to)
      .sort()
      .at(-1)!;
    // Nobody counted yet: an empty range, which every reader answers with nothing.
    const range = { from: firsts[0] ?? addDays(last, 1), to: last < today ? last : today };
    const on = <T>(sources: readonly KpiSource[], load: () => Promise<T[]>): Promise<T[]> =>
      sources.some((source) => asked.has(source)) && range.from <= range.to
        ? load()
        : Promise.resolve([]);
    const [voids, edits, lines, counters, camera, days] = await Promise.all([
      on(['TILL_VOIDS'], () => this.checks.voids(range)),
      on(['RECEIPT_EDITS'], () => this.receiving.receiptEdits(range)),
      on(['RECEIVING_ACCURACY'], () => this.receiving.sellerLines(range)),
      on(['SHELF_REVIEW'], () => this.counters.days(range)),
      on(['CAMERA_CHECKS'], () => this.checks.cameraDays(range)),
      on(['SHELF_REVIEW', 'CAMERA_CHECKS'], async () => (await this.reports.days(range)).rows),
    ]);
    const punched = new Map<number, Set<string>>();
    for (const row of days) {
      if (row.firstIn === null) continue;
      const own = punched.get(row.userId) ?? new Set<string>();
      own.add(row.date);
      punched.set(row.userId, own);
    }
    return { voids, edits, lines, counters, camera, punched };
  }
}

type Scored = Pick<KpiMeasured, 'scorePercent' | 'basis'>;
interface Measure {
  kind: KpiMeasured['basis']['kind'];
  score(request: KpiMeasureRequest, records: Records, today: string): Scored;
}

const inSpan = ({ span }: KpiMeasureRequest, day: string): boolean =>
  span.from !== null && day >= span.from && day <= span.to;

/**
 * Each thing found takes the item's fixed amount off the counted days. An item defined before the
 * amount could be typed has no score until somebody types it: it never pays whole in silence.
 */
function cutScore(request: KpiMeasureRequest, count: number): Scored {
  if (request.unitCut === null) {
    return { scorePercent: null, basis: basisOf('UNIT_CUTS', request, null, {}) };
  }
  const each = new Decimal(request.unitCut);
  const { total, percent } = unitCuts({ amount: request.amount, each, count, span: request.span });
  return {
    scorePercent: kpiMonthScore(percent, request.span),
    basis: basisOf('UNIT_CUTS', request, percent.toDecimalPlaces(2).toString(), {
      cuts: { count, each: each.toFixed(2), total: total.toFixed(2) },
    }),
  };
}

/** The voids approved for this cashier in the counted days. */
function voidScore(request: KpiMeasureRequest, { voids }: Records): Scored {
  const count = voids
    .filter((row) => row.cashierUserId === request.userId && inSpan(request, row.day))
    .reduce((sum, row) => sum + row.count, 0);
  return cutScore(request, count);
}

/** The products edited, in the counted days, on the receipts this person booked. */
function editScore(request: KpiMeasureRequest, { edits }: Records): Scored {
  const found = edits.filter((row) => row.userId === request.userId && inSpan(request, row.day));
  return cutScore(request, found.length);
}

/** The share of the seller's received lines nobody had to correct; none received is full. */
function accuracyScore(request: KpiMeasureRequest, { lines }: Records): Scored {
  const own = lines.filter((row) => row.userId === request.userId && inSpan(request, row.day));
  const all = own.reduce((sum, row) => sum + row.lines, 0);
  const right = all - own.reduce((sum, row) => sum + row.wrong, 0);
  const percent = sharePercent(right, all);
  return {
    scorePercent: kpiMonthScore(percent, request.span),
    basis: basisOf('ACCURACY', request, percent.toString(), { accuracy: { right, all } }),
  };
}

/**
 * The seller's counter: the average of the organiser's ratings on the spot and of the day's video,
 * each counting the same. A worked day without a video is «Муу»; a video nobody rated yet waits, and
 * the month's approval with it. A day the organiser did not review counts nowhere, but someone never
 * reviewed has no score. Today is still running and is left out.
 */
function shelfScore(
  request: KpiMeasureRequest,
  { counters, punched }: Records,
  today: string,
): Scored {
  const own = new Map(
    counters
      .filter((row) => row.userId === request.userId && inSpan(request, row.day) && row.day < today)
      .map((row) => [row.day, row]),
  );
  const worked = new Set([
    ...[...(punched.get(request.userId) ?? [])].filter(
      (day) => inSpan(request, day) && day < today,
    ),
    ...own.keys(),
  ]);
  const reviews: Decimal[] = [];
  const videos: Decimal[] = [];
  let without = 0;
  let missing = 0;
  for (const day of worked) {
    const seen = own.get(day);
    if (seen?.reviewPercent) reviews.push(seen.reviewPercent);
    if (!seen || seen.videos === 0) {
      without += 1;
      videos.push(new Decimal(0));
    } else if (seen.videoPercent) videos.push(seen.videoPercent);
    else if (seen.unratedVideos > 0) missing += 1;
  }
  const reviewPercent = averageKnown(reviews);
  const videoPercent = averageKnown(videos);
  const measured = reviewPercent === null ? null : averageKnown([reviewPercent, videoPercent]);
  return {
    scorePercent: measured === null ? null : kpiMonthScore(measured, request.span),
    basis: basisOf('SHELF', request, measured?.toString() ?? null, {
      missing,
      shelf: {
        workedDays: worked.size,
        reviewedDays: reviews.length,
        reviewPercent: reviewPercent?.toString() ?? null,
        daysWithoutVideo: without,
        ratedVideoDays: videos.length - without,
        videoPercent: videoPercent?.toString() ?? null,
      },
    }),
  };
}

/**
 * The days a camera operator worked whose quota of receipts and every void were checked, by anyone:
 * the operators share a day's checks. A day is due once the day after it has passed (its receipts
 * are checked until then). Someone who never punches in answers for every day.
 */
function cameraScore(
  request: KpiMeasureRequest,
  { camera, punched }: Records,
  today: string,
): Scored {
  const own = punched.get(request.userId);
  const closed = addDays(today, -1);
  const days = camera.filter(
    (row) =>
      inSpan(request, row.day) &&
      (own === undefined || own.has(row.day)) &&
      (row.done ? row.day < today : row.day < closed),
  );
  const done = days.filter((row) => row.done).length;
  const percent = sharePercent(done, days.length);
  return {
    scorePercent: kpiMonthScore(percent, request.span),
    basis: basisOf('DAYS_DONE', request, percent.toString(), {
      days: { done, due: days.length },
    }),
  };
}

const MEASURES: Partial<Record<KpiSource, Measure>> = {
  TILL_VOIDS: { kind: 'UNIT_CUTS', score: voidScore },
  RECEIPT_EDITS: { kind: 'UNIT_CUTS', score: editScore },
  RECEIVING_ACCURACY: { kind: 'ACCURACY', score: accuracyScore },
  SHELF_REVIEW: { kind: 'SHELF', score: shelfScore },
  CAMERA_CHECKS: { kind: 'DAYS_DONE', score: cameraScore },
};
