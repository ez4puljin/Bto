import { describe, expect, it } from 'vitest';
import { isPermission } from '../auth';
import {
  extensionFor,
  FILE_KIND_PATTERN,
  FILE_KINDS,
  isFileKind,
  DOCX_CONTENT_TYPE,
  matchesMagicBytes,
  XLSX_CONTENT_TYPE,
} from './index';

describe('file kinds (ADR-0029)', () => {
  it('names every kind <module>.<kind> with a real permission and an extension per type', () => {
    for (const [kind, definition] of Object.entries(FILE_KINDS)) {
      expect(kind).toMatch(FILE_KIND_PATTERN);
      expect(definition.permissions.length).toBeGreaterThan(0);
      expect(definition.permissions.every(isPermission)).toBe(true);
      expect(definition.maxBytes).toBeGreaterThan(0);
      for (const type of definition.contentTypes) expect(extensionFor(type)).toMatch(/^[a-z]+$/);
    }
    expect(isFileKind('catalog.product_image')).toBe(true);
    expect(isFileKind('catalog.unknown')).toBe(false);
    expect(isFileKind('toString')).toBe(false);
  });

  // Anyone may be named the evaluator of a KPI item, so its raw photo asks no permission (ADR-0385).
  it('lets every staff member upload only their own photo, a count clip, a rating photo and a colleague’s attendance photo (ADR-0209, ADR-0282, ADR-0385, ADR-0398)', () => {
    const open = Object.entries(FILE_KINDS).filter(
      ([, definition]) => 'anyStaff' in definition && definition.anyStaff,
    );
    expect(open.map(([kind]) => kind)).toEqual([
      'hr.employee_photo',
      'hr.punch_upload',
      'payroll.rating_upload',
      'inventory.count_video',
    ]);
  });

  it('recognises image signatures', () => {
    expect(matchesMagicBytes('image/jpeg', Uint8Array.from([0xff, 0xd8, 0xff, 0xe0]))).toBe(true);
    const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);
    expect(matchesMagicBytes('image/png', png)).toBe(true);
    const webp = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x45, 0x42, 0x50]);
    expect(matchesMagicBytes('image/webp', webp)).toBe(true);
    expect(matchesMagicBytes('image/jpeg', png)).toBe(false);
    expect(matchesMagicBytes('image/gif', png)).toBe(false);
    const gif = Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
    expect(matchesMagicBytes('image/gif', gif)).toBe(true);
    expect(extensionFor('image/gif')).toBe('gif');
    expect(matchesMagicBytes('image/bmp', png)).toBe(false);
    expect(() => extensionFor('image/bmp')).toThrow(RangeError);
  });

  it('keeps import sheets private and recognises the xlsx (ZIP) signature', () => {
    expect(FILE_KINDS['imports.source']).toMatchObject({
      visibility: 'private',
      permissions: ['imports.manage'],
      contentTypes: [XLSX_CONTENT_TYPE],
    });
    expect(extensionFor(XLSX_CONTENT_TYPE)).toBe('xlsx');
    expect(extensionFor(DOCX_CONTENT_TYPE)).toBe('docx');
    expect(matchesMagicBytes(DOCX_CONTENT_TYPE, Uint8Array.from([0x50, 0x4b, 0x03, 0x04]))).toBe(
      true,
    );
    const zip = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
    expect(matchesMagicBytes(XLSX_CONTENT_TYPE, zip)).toBe(true);
    // An old binary .xls (OLE2) renamed to .xlsx is refused.
    const ole = Uint8Array.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    expect(matchesMagicBytes(XLSX_CONTENT_TYPE, ole)).toBe(false);
  });
});
