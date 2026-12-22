/**
 * «Орчны хяналт» (ADR-0271): the floor organiser's daily check of the store's chillers, freezers
 * and hall, and the cleaners' photos the organiser rates. Shared by the api and the staff app.
 */
import { weekdayIndex } from '../hr';
import { Decimal } from '../money';
import { addDays } from '../time';

/**
 * What a check point measures: a chiller's or a freezer's temperature, the hall's temperature (°C)
 * or its humidity (%). The paper sheet's columns, one reading a day each.
 */
export const FACILITY_POINT_KINDS = ['CHILLER', 'FREEZER', 'HALL_TEMP', 'HALL_HUMIDITY'] as const;
export type FacilityPointKind = (typeof FACILITY_POINT_KINDS)[number];

/** The organiser's rating of a cleaning photo: «Сайн», «Дунд», «Муу». */
export const FACILITY_RATINGS = ['GOOD', 'FAIR', 'POOR'] as const;
export type FacilityRating = (typeof FACILITY_RATINGS)[number];

/** A reading as typed: up to three digits, one decimal, a minus for the freezers. */
export const FACILITY_VALUE_PATTERN = /^-?\d{1,3}(\.\d)?$/;

/** A note on a reading or a rating. */
export const FACILITY_NOTE_MAX = 300;
/** A point's or a task's name. */
export const FACILITY_NAME_MAX = 60;

/** A photo may be rated within this many days of the day it was taken; older ones stay as they are. */
export const FACILITY_RATE_DAYS = 7;
/** A seller's counter video is rated until the pay of its month is counted (ADR-0392). */
export const FACILITY_SHELF_RATE_DAYS = 45;
/** A cleaning photo's picture is kept this many days; its row and rating stay after that. */
export const FACILITY_PHOTO_KEEP_DAYS = 90;
/**
 * The long side of a cleaning photo in pixels, on the phone before the upload and on the server
 * after the stamp: enough to see a floor or a shelf, about a tenth of a megabyte as a JPEG.
 */
export const FACILITY_PHOTO_SIDE = 1024;
/** A photo whose phone clock differs from the server's by more than this is marked for the organiser. */
export const FACILITY_CLOCK_SKEW_MINUTES = 5;

/**
 * True when a reading lies outside its point's standard (`min`/`max`, either may be open). The
 * reading is kept anyway: the organiser writes what the thermometer shows, the screen marks it.
 */
export function facilityOutOfRange(value: string, min: string | null, max: string | null): boolean {
  const reading = new Decimal(value);
  if (min !== null && reading.lessThan(new Decimal(min))) return true;
  if (max !== null && reading.greaterThan(new Decimal(max))) return true;
  return false;
}

/**
 * What a photo is (ADR-0273): a cleaner's photo of a cleaning task, a seller's evening photo of
 * their department's shelves, the organiser's evidence beside a shift handover review, or a piece of
 * equipment in the weekly check (ADR-0393).
 */
export const FACILITY_PHOTO_KINDS = ['CLEANING', 'SHELF', 'REVIEW', 'EQUIPMENT'] as const;
export type FacilityPhotoKind = (typeof FACILITY_PHOTO_KINDS)[number];

/** What a facility photo row holds: a stamped picture, or a seller's counter video (ADR-0312). */
export const FACILITY_MEDIA = ['IMAGE', 'VIDEO'] as const;
export type FacilityMedia = (typeof FACILITY_MEDIA)[number];

/**
 * A seller's counter video (ADR-0312): 480p, the picture at 600 kbit/s and the sound at 64 kbit/s,
 * so a minute weighs about 5 MB; it may be stopped after `minSeconds` and stops by itself at
 * `maxSeconds` (ten minutes, about 50 MB: one upload must stay under the 100 MB a request may
 * carry through the tunnel). A longer round of the counters is two videos.
 */
export const FACILITY_VIDEO = {
  height: 480,
  width: 854,
  videoBitrate: 600_000,
  audioBitrate: 64_000,
  minSeconds: 3,
  maxSeconds: 600,
} as const;

/** The sellers change shift at 16:00 (owner 2026-12-02): from then the organiser's review is due. */
export const FACILITY_HANDOVER_HOUR = 16;
/** From 18:00 a seller without today's shelf photo is reminded. */
export const FACILITY_SHELF_HOUR = 18;
/** A seller's reviews shown to them: the latest this many. */
export const FACILITY_MY_REVIEWS = 60;

/**
 * The weekly equipment check (ADR-0393): the camera operator goes round the fire alarm, the
 * lights, the cameras, the computers, the printers and the fridges once a week, on any day of it,
 * and says of each whether it works; the floor organiser confirms the check or sends it back.
 */
export const FACILITY_EQUIPMENT_STATES = ['OK', 'FAULTY'] as const;
export type FacilityEquipmentState = (typeof FACILITY_EQUIPMENT_STATES)[number];
/** SENT waits for the floor organiser; a RETURNED one is done again and sent again. */
export const FACILITY_EQUIPMENT_STATUSES = ['SENT', 'CONFIRMED', 'RETURNED'] as const;
export type FacilityEquipmentStatus = (typeof FACILITY_EQUIPMENT_STATUSES)[number];
/** A returned check is sent again until this many days after its week closed. */
export const FACILITY_EQUIPMENT_LATE_DAYS = 7;

/** The Saturday closing the week a day is in: the key of a weekly check, as of a weekly rating. */
export function facilityWeekOf(day: string): string {
  return addDays(day, (5 - weekdayIndex(day) + 7) % 7);
}
