import type { Permission } from '../auth';

/**
 * File kinds (ADR-0014, ADR-0029). Each module registers the kinds it attaches to its documents;
 * identity's `files` table only checks the `<module>.<kind>` format, so a new kind needs no change
 * to identity. Public kinds are served from a stable URL (later a CDN prefix), private kinds through
 * short-lived signed URLs.
 */
export interface FileKindDefinition {
  contentTypes: readonly string[];
  maxBytes: number;
  visibility: 'public' | 'private';
  /** Permissions allowed to request an upload URL for this kind: any one of them is enough. */
  permissions: readonly Permission[];
  /** Every signed-in staff member may request one as well, without those permissions (ADR-0209). */
  anyStaff?: true;
}

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const PDF_CONTENT_TYPE = 'application/pdf';
/** MPEG-4 video as a phone's camera records it (ADR-0282). */
export const MP4_CONTENT_TYPE = 'video/mp4';
/** Office Open XML workbook (.xlsx); the old binary .xls is not accepted (ADR-0036). */
export const XLSX_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
/** Office Open XML document (.docx), only for files sent to a person on Facebook. */
export const DOCX_CONTENT_TYPE =
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export const FILE_KINDS = {
  'catalog.product_image': {
    contentTypes: IMAGE_TYPES,
    maxBytes: 5 * 1024 * 1024,
    visibility: 'public',
    // The product page and the registration form (ADR-0044) upload photos.
    permissions: ['catalog.products.manage', 'catalog.products.register'],
  },
  'catalog.product_thumb': {
    contentTypes: IMAGE_TYPES,
    maxBytes: 512 * 1024,
    visibility: 'public',
    permissions: ['catalog.products.manage', 'catalog.products.register'],
  },
  /**
   * A photo of a product for the registration form's «AI ашиглах» (ADR-0198): read by the vision
   * model and cut out by the background service, never attached to the product, so private and
   * removed by housekeeping like any upload nobody attached.
   */
  'catalog.ai_photo': {
    contentTypes: IMAGE_TYPES,
    maxBytes: 5 * 1024 * 1024,
    visibility: 'private',
    permissions: ['catalog.products.register'],
  },
  /** A photo given to «Маркетингийн зураг» for the model to use (ADR-0263), private, never attached. */
  'marketing.photo': {
    contentTypes: IMAGE_TYPES,
    maxBytes: 5 * 1024 * 1024,
    visibility: 'private',
    permissions: ['marketing.images.create'],
  },
  /** A finished advertising picture kept for the gallery (ADR-0264); written by the server; an uploaded one is never attached to anything. */
  'marketing.image': {
    contentTypes: ['image/png'],
    maxBytes: 16 * 1024 * 1024,
    visibility: 'private',
    permissions: ['marketing.images.create'],
  },
  /** Its JPEG thumbnail for the gallery's grid (ADR-0264). */
  'marketing.thumb': {
    contentTypes: ['image/jpeg'],
    maxBytes: 1024 * 1024,
    visibility: 'private',
    permissions: ['marketing.images.create'],
  },
  /** The company's logo drawn on a product picture made by «AI ашиглах» (ADR-0198). */
  'ai.picture_stamp': {
    contentTypes: IMAGE_TYPES,
    maxBytes: 512 * 1024,
    visibility: 'public',
    permissions: ['ai.settings.manage'],
  },
  /** The picture of an app notice (ADR-0062 #1), resized in the browser like product photos. */
  'notifications.notice_image': {
    contentTypes: IMAGE_TYPES,
    maxBytes: 1024 * 1024,
    visibility: 'public',
    permissions: ['notifications.send'],
  },
  /** A top category's picture in «Bto300» (ADR-0092 #6): square, resized in the browser. */
  'catalog.category_image': {
    contentTypes: IMAGE_TYPES,
    maxBytes: 512 * 1024,
    visibility: 'public',
    permissions: ['customer.home.manage'],
  },
  /** A banner of «Bto300»'s home (ADR-0092 #5): 2:1, cropped and resized in the browser. */
  'customer.banner_image': {
    contentTypes: IMAGE_TYPES,
    maxBytes: 1024 * 1024,
    visibility: 'public',
    permissions: ['customer.home.manage'],
  },
  /** A photo of a receipt's delivery note (ADR-0115), optional, private: seen by receipt and cost holders. */
  'inventory.receipt_note': {
    contentTypes: IMAGE_TYPES,
    maxBytes: 5 * 1024 * 1024,
    visibility: 'private',
    // The supermarket's sellers and floor organizers attach it to a store receiving (ADR-0272).
    permissions: [
      'inventory.receipts.manage',
      'inventory.costs.manage',
      'inventory.store_receivings.manage',
      'inventory.store_receivings.approve',
    ],
  },
  /**
   * A page of a supplier's delivery note given to «Падаан унших» (ADR-0210): a photo, a sheet from
   * the scanner or a PDF file; private, read by the model and shown to receipt and cost holders.
   */
  'inventory.note_page': {
    contentTypes: [...IMAGE_TYPES, PDF_CONTENT_TYPE],
    maxBytes: 10 * 1024 * 1024,
    visibility: 'private',
    permissions: ['inventory.receipts.manage'],
  },
  /** A supplier's invoice photographed for the AI check (ADR-0122), private: order managers, orderers and cost holders. */
  'procurement.invoice_image': {
    contentTypes: IMAGE_TYPES,
    maxBytes: 5 * 1024 * 1024,
    visibility: 'private',
    permissions: ['procurement.orders.manage', 'procurement.orders.edit', 'inventory.costs.manage'],
  },
  /**
   * An employee's photo (ADR-0144), square, resized in the browser or the staff app; shown in
   * «Ажилтан» and the staff app. HR sets anyone's; every employee may set their own from the staff
   * app (ADR-0209), so any staff member may upload one.
   */
  'hr.employee_photo': {
    contentTypes: IMAGE_TYPES,
    maxBytes: 1024 * 1024,
    visibility: 'public',
    permissions: ['hr.attendance.manage'],
    anyStaff: true,
  },
  /** A notice's, news' or vote's picture in the staff app (ADR-0146), public like the photos. */
  'hr.message_image': {
    contentTypes: IMAGE_TYPES,
    maxBytes: 2 * 1024 * 1024,
    visibility: 'public',
    permissions: ['hr.attendance.manage'],
  },
  /**
   * The photo of a colleague whose attendance is registered on another person's phone (ADR-0398),
   * as it leaves the phone: private and never attached; the server stamps its date and the names on
   * it and keeps the copy below. Every staff member may register a colleague.
   */
  'hr.punch_upload': {
    contentTypes: ['image/jpeg'],
    maxBytes: 2 * 1024 * 1024,
    visibility: 'private',
    permissions: ['hr.attendance.manage'],
    anyStaff: true,
  },
  /** The stamped copy, public under its random name like the cleaning photos. */
  'hr.punch_photo': {
    contentTypes: ['image/jpeg'],
    maxBytes: 1024 * 1024,
    visibility: 'public',
    permissions: ['hr.attendance.manage'],
  },
  /**
   * A cleaner's photo as it leaves the phone (ADR-0271): private and never attached; the server
   * stamps its own date and time on it and keeps the stamped copy below instead.
   */
  'facility.photo_upload': {
    contentTypes: ['image/jpeg'],
    maxBytes: 2 * 1024 * 1024,
    visibility: 'private',
    // The cleaner's, the seller's shelf photos, the organiser's evidence (ADR-0273) and the camera
    // operator's equipment (ADR-0393).
    permissions: [
      'facility.photos.take',
      'facility.shelf.photos',
      'facility.checks.record',
      'facility.equipment.check',
    ],
  },
  /**
   * The stamped cleaning photo (ADR-0271), written by the server; public under its random name
   * like the employees' photos, so the staff app shows it without a token. An upload of this kind
   * is never attached to anything (only the server's own stamped copy is), so the right named here
   * only satisfies the registry.
   */
  'facility.cleaning_photo': {
    contentTypes: ['image/jpeg'],
    maxBytes: 1024 * 1024,
    visibility: 'public',
    permissions: ['facility.settings.manage'],
  },
  /**
   * A photo an evaluator adds to a KPI rating (ADR-0385), as it leaves the phone: private and never
   * attached; the server stamps its date on it and keeps the copy below. Anyone may be named an
   * evaluator, so no permission is asked here; the rating's own check decides.
   */
  'payroll.rating_upload': {
    contentTypes: ['image/jpeg'],
    maxBytes: 2 * 1024 * 1024,
    visibility: 'private',
    permissions: ['hr.payroll.score', 'hr.payroll.manage'],
    anyStaff: true,
  },
  /** The stamped copy, public under its random name like the cleaning photos. */
  'payroll.rating_photo': {
    contentTypes: ['image/jpeg'],
    maxBytes: 1024 * 1024,
    visibility: 'public',
    permissions: ['hr.payroll.manage'],
  },
  /**
   * A seller's video of their counter for the shift review (ADR-0312): recorded by the staff app's
   * own camera at 480p and a low bitrate, any length up to ten minutes; public under its random
   * name like the stamped photos, so the app plays it without a token. 95 MiB: one request through
   * the tunnel carries at most 100 MB.
   */
  'facility.shelf_video': {
    contentTypes: [MP4_CONTENT_TYPE],
    maxBytes: 95 * 1024 * 1024,
    visibility: 'public',
    permissions: ['facility.shelf.photos'],
  },
  /**
   * A counter's short clip of a product being counted (ADR-0282): recorded in the staff app without
   * sound, 480p at a low bitrate, attached to its count entry; public under its random name like
   * the cleaning photos, so the count window plays it without a token.
   */
  'inventory.count_video': {
    contentTypes: [MP4_CONTENT_TYPE],
    maxBytes: 6 * 1024 * 1024,
    visibility: 'public',
    permissions: ['inventory.stocktakes.manage'],
    anyStaff: true,
  },
  /** A bank's statement in Excel for «Банкны хуулга хаах» (ADR-0169): kept privately as what came in. */
  'finance.bank_statement': {
    contentTypes: [XLSX_CONTENT_TYPE],
    maxBytes: 5 * 1024 * 1024,
    visibility: 'private',
    permissions: ['finance.journal.manage'],
  },
  /** A month's e-Barimt export for «Ebarimt» (ADR-0168): kept privately, every version. */
  'ebarimt.source': {
    contentTypes: [XLSX_CONTENT_TYPE],
    maxBytes: 5 * 1024 * 1024,
    visibility: 'private',
    permissions: ['ebarimt.check.edit'],
  },
  /** An Excel sheet for the importer (ADR-0036): kept privately as the record of what was imported. */
  'imports.source': {
    contentTypes: [XLSX_CONTENT_TYPE],
    maxBytes: 5 * 1024 * 1024,
    visibility: 'private',
    permissions: ['imports.manage'],
  },
  /**
   * A file a staff member sends a person in «Facebook мессеж» (owner 2026-12-03): a picture, a PDF
   * or a spreadsheet, at most Messenger's 25 MB; private, read once by the server to send it.
   */
  'facebook.attachment': {
    contentTypes: [
      ...IMAGE_TYPES,
      'image/gif',
      PDF_CONTENT_TYPE,
      XLSX_CONTENT_TYPE,
      DOCX_CONTENT_TYPE,
    ],
    maxBytes: 25 * 1024 * 1024,
    visibility: 'private',
    permissions: ['facebook.messages.answer'],
  },
} as const satisfies Record<string, FileKindDefinition>;

export type FileKind = keyof typeof FILE_KINDS;

export const FILE_KIND_PATTERN = /^[a-z]+\.[a-z_]+$/;

export function isFileKind(value: unknown): value is FileKind {
  return typeof value === 'string' && Object.hasOwn(FILE_KINDS, value);
}

export function fileKind(kind: FileKind): FileKindDefinition {
  return FILE_KINDS[kind];
}

const EXTENSIONS: Readonly<Record<string, string>> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
  [XLSX_CONTENT_TYPE]: 'xlsx',
  [DOCX_CONTENT_TYPE]: 'docx',
  [PDF_CONTENT_TYPE]: 'pdf',
  // Stored names take letters only (`files_key_format`); the type served is the row's.
  [MP4_CONTENT_TYPE]: 'mpeg',
};

/** File-name extension for a content type the registry allows. */
export function extensionFor(contentType: string): string {
  const extension = EXTENSIONS[contentType];
  if (!extension) throw new RangeError(`no extension for ${contentType}`);
  return extension;
}

/** Whether the first bytes of a file match its declared type (JPEG, PNG, WebP, GIF, PDF; xlsx and docx are ZIPs). */
export function matchesMagicBytes(contentType: string, head: Uint8Array): boolean {
  const starts = (bytes: readonly number[], offset = 0) =>
    bytes.every((byte, index) => head[offset + index] === byte);
  switch (contentType) {
    case 'image/jpeg':
      return starts([0xff, 0xd8, 0xff]);
    case 'image/png':
      return starts([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case 'image/webp':
      return starts([0x52, 0x49, 0x46, 0x46]) && starts([0x57, 0x45, 0x42, 0x50], 8);
    case 'image/gif':
      // GIF8
      return starts([0x47, 0x49, 0x46, 0x38]);
    case XLSX_CONTENT_TYPE:
    case DOCX_CONTENT_TYPE:
      return starts([0x50, 0x4b, 0x03, 0x04]);
    case MP4_CONTENT_TYPE:
      // An ISO base media file: the «ftyp» box comes first, after its four size bytes.
      return starts([0x66, 0x74, 0x79, 0x70], 4);
    case PDF_CONTENT_TYPE:
      // %PDF-
      return starts([0x25, 0x50, 0x44, 0x46, 0x2d]);
    default:
      return false;
  }
}
