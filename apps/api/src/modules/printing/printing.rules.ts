// The printing module's fixed rules (ADR-0226). Only the api uses them: the staff app and the web
// read the shapes from the OpenAPI document.

/** NETWORK: a LAN printer the api writes to; BRIDGE: a printer on a Windows PC behind its bridge. */
export const PRINT_STATION_KINDS = ['BRIDGE', 'NETWORK'] as const;
export type PrintStationKind = (typeof PRINT_STATION_KINDS)[number];

export const PRINT_STATION_STATUSES = ['ACTIVE', 'DISABLED'] as const;
export type PrintStationStatus = (typeof PRINT_STATION_STATUSES)[number];

export const PRINT_JOB_STATUSES = ['QUEUED', 'PRINTING', 'DONE', 'FAILED'] as const;
export type PrintJobStatus = (typeof PRINT_JOB_STATUSES)[number];

/** What a job prints: price labels, or a warehouse's picking slips (ADR-0410). */
export const PRINT_JOB_KINDS = ['LABEL', 'PICK_LIST'] as const;
export type PrintJobKind = (typeof PRINT_JOB_KINDS)[number];

/**
 * The papers of a hall movement that print by themselves (ADR-0411): a warehouse's pick list of an
 * urgent one, and the movement document of a part that is prepared.
 */
export const TRANSFER_PAPER_KINDS = ['PICK_LIST', 'MOVEMENT'] as const;
export type TransferPaperKind = (typeof TRANSFER_PAPER_KINDS)[number];

/** Who prints it: the warehouse's own printer, or the warehouse lead's PC. */
export const TRANSFER_PAPER_TARGETS = ['WAREHOUSE', 'LEAD'] as const;
export type TransferPaperTarget = (typeof TRANSFER_PAPER_TARGETS)[number];

/** Why a warehouse's printer was not even asked: none or switched off; or it is not answering. */
export const TRANSFER_PAPER_MISSES = ['NO_PRINTER', 'NOT_READY'] as const;
export type TransferPaperMiss = (typeof TRANSFER_PAPER_MISSES)[number];

/** What the bridge says of its Windows printer (ADR-0410 #4), in the header `X-Printer-State`. */
export const PRINTER_STATES = ['OK', 'OFFLINE', 'NO_PAPER', 'ERROR', 'MISSING'] as const;
export type PrinterState = (typeof PRINTER_STATES)[number];

/**
 * How a warehouse's printer stands (ADR-0410 #4): `ok`; `no_paper`, `printer_off` and
 * `printer_error` as Windows sees it; `offline`: the PC's bridge (or the LAN printer) does not
 * answer; `disabled`: switched off in the office; `none`: the warehouse has no printer.
 */
export const PRINTER_HEALTHS = [
  'ok',
  'no_paper',
  'printer_off',
  'printer_error',
  'offline',
  'disabled',
  'none',
] as const;
export type PrinterHealth = (typeof PRINTER_HEALTHS)[number];

/** Dots across the paper: 80 mm paper prints 72 mm at 203 dpi; 58 mm paper 48 mm. */
export const PRINT_WIDTHS = [576, 384] as const;
export type PrintWidth = (typeof PRINT_WIDTHS)[number];

export const PRINT_LIMITS = {
  nameMax: 80,
  /** Copies of one product's label in one print (the old system's 1–20). */
  maxCopies: 20,
  /** Labels in one print (the old system's 100). */
  maxLabels: 100,
  /** Products in one print. */
  maxItems: 100,
  /** Products a search answers. */
  searchLimit: 30,
  /** A job no printer took within this many seconds fails PRINTER_OFFLINE. */
  pickupSeconds: 120,
  /** A station whose bridge called within this many seconds is online. */
  onlineSeconds: 60,
  /** How long the bridge's `next` call waits for a job before answering 204. */
  longPollMs: 25_000,
  /** The api's TCP send to a NETWORK printer. */
  socketTimeoutMs: 8_000,
  defaultPort: 9100,
  /** A paper the worker did not print within this many seconds is the lead's to print. */
  paperLateSeconds: 60,
  /** A paper nobody printed is forgotten after this many hours. */
  paperHours: 48,
  /** Papers the lead's list answers, newest first. */
  paperList: 200,
  /** How long the lead's screen waits for a LAN printer to answer. */
  probeTimeoutMs: 1_500,
  /** Picking slips in one job: a longer print goes as several, one after another. */
  slipsPerJob: 20,
} as const;

/** The error codes a job ends with; the clients show `errors.<code>` of mn.json. */
export const PRINT_JOB_ERRORS = [
  'PRINTER_OFFLINE',
  'PRINTER_UNREACHABLE',
  'PRINTER_REFUSED',
] as const;
