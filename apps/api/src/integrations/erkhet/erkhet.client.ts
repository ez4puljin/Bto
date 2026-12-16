import {
  ERKHET_LEDGER_PATHS,
  ERKHET_OPENING_LIMITS,
  ERKHET_REPORT_PATHS,
} from '@tugeel/shared/erkhet';
import { ErkhetPageError, readAccountOptions, readUpdateUrl } from './erkhet.journal';
import {
  type ErkhetAccount,
  ErkhetError,
  type ErkhetFetch,
  type ErkhetListFile,
} from './erkhet.types';

/** The sign-in pages answer fast; a list of 13,000 items takes Erkhet a while to write. */
export const ERKHET_PAGE_TIMEOUT_MS = 60_000;
export const ERKHET_LIST_TIMEOUT_MS = 300_000;
/** A list larger than this is not one of ours (the item list is under 2 MiB). */
const MAX_LIST_BYTES = 30 * 1024 * 1024;
/** A page of the journal holds 100 lines; one far larger is not that page. */
const MAX_PAGE_BYTES = 8 * 1024 * 1024;
/** The receivables report of every party of every account is under 1 MiB (2026-12-07). */
/** Erkhet's stock report (`readStockReport`). */
const STOCK_REPORT_PATH = 'inventory/report/generate/';
const MAX_REPORT_BYTES = 32 * 1024 * 1024;
const MAX_REDIRECTS = 6;
/** What Erkhet's own pages send with a background request; its JSON answers need it. */
const XHR = { 'X-Requested-With': 'XMLHttpRequest' } as const;
/** Erkhet refuses clients that do not look like a browser. */
const USER_AGENT =
  'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
/** An .xlsx is a zip. */
const ZIP_MAGIC = [0x50, 0x4b, 0x03, 0x04];

interface Answer {
  response: Response;
  /** Where the redirects ended. */
  url: URL;
}

/**
 * Erkhet over plain `fetch` (ADR-0203). Erkhet has no API: it is a web application with a session
 * cookie, and its lists come from the address its own «Excel» button opens. So this client signs
 * in as a browser would, keeps the cookies itself and follows the redirects by hand to see them.
 *
 * After the sign-in it sends GET requests only, and the forms of two reports' «Тайлан авах» buttons
 * (ADR-0297), which only read: nothing here can change Erkhet's books. One client serves one check
 * and is thrown away, so no session outlives it.
 */
export class ErkhetClient {
  private readonly origin: string;
  private readonly cookies = new Map<string, string>();
  private signedIn = false;

  constructor(
    private readonly account: ErkhetAccount,
    private readonly fetchFn: ErkhetFetch,
    private readonly timeouts: { page: number; list: number } = {
      page: ERKHET_PAGE_TIMEOUT_MS,
      list: ERKHET_LIST_TIMEOUT_MS,
    },
  ) {
    let url: URL;
    try {
      url = new URL(account.baseUrl);
    } catch {
      throw new ErkhetError('UNREACHABLE', 'the address is not a URL');
    }
    // The password goes only to an encrypted address.
    if (url.protocol !== 'https:') throw new ErkhetError('UNREACHABLE', 'the address is not https');
    this.origin = url.origin;
  }

  /** Signs in and enters the company; throws an `ErkhetError` saying which step failed. */
  async signIn(): Promise<void> {
    const loginUrl = `${this.origin}/login/`;
    await this.request('GET', loginUrl, this.timeouts.page);
    const token = this.cookies.get('csrftoken') ?? '';
    const form = new URLSearchParams({
      csrfmiddlewaretoken: token,
      login_with: this.account.username,
      password: this.account.password,
    });
    const signed = await this.request('POST', loginUrl, this.timeouts.page, form);
    if (isLoginPage(signed.url) || !signed.response.ok) {
      throw new ErkhetError(
        'LOGIN_FAILED',
        'Erkhet did not accept the sign-in',
        signed.response.status,
      );
    }
    // One sign-in may hold several companies: the one of the settings, never where the sign-in led.
    const home = await this.request('GET', this.companyUrl(''), this.timeouts.page);
    if (!home.response.ok || !this.insideCompany(home.url)) {
      throw new ErkhetError(
        'COMPANY_UNREACHABLE',
        'the sign-in cannot open the company',
        home.response.status,
      );
    }
    this.signedIn = true;
  }

  /** A list as an .xlsx: the address of the «Excel» button on the list's page. */
  async list(listPath: string): Promise<ErkhetListFile> {
    if (!this.signedIn) await this.signIn();
    const source = `/${this.account.companyId}/${listPath.replace(/^\/+/, '')}`;
    const url = `${this.companyUrl('transactions/trs/to-excel/')}?source=${encodeURIComponent(source).replace(/%2F/g, '/')}`;
    const answer = await this.request('GET', url, this.timeouts.list);
    if (isLoginPage(answer.url)) {
      throw new ErkhetError('LOGIN_FAILED', 'the session ended before the list came');
    }
    if (!answer.response.ok) {
      throw new ErkhetError(
        'UNEXPECTED_ANSWER',
        `the list answered HTTP ${answer.response.status}`,
        answer.response.status,
      );
    }
    let data: Buffer;
    try {
      data = Buffer.from(await answer.response.arrayBuffer());
    } catch (error: unknown) {
      throw transportError(error, this.timeouts.list);
    }
    if (data.length > MAX_LIST_BYTES || !ZIP_MAGIC.every((byte, at) => data[at] === byte)) {
      throw new ErkhetError('UNEXPECTED_ANSWER', 'the list did not come as an Excel file');
    }
    return { data, size: data.length };
  }

  /**
   * One page of the general journal filtered to an account (ADR-0219): `account` is Erkhet's
   * internal id of it (`accountIds`), the dates are inclusive, pages count from 1. The page's HTML;
   * a page past the end answers 200 without lines.
   */
  async journalPage(query: {
    from: string;
    to: string;
    account: string;
    page: number;
  }): Promise<string> {
    const params = new URLSearchParams({
      date1: query.from,
      date2: query.to,
      account: query.account,
      page: String(query.page),
    });
    return this.text(`${this.companyUrl(ERKHET_LEDGER_PATHS.journal)}?${params.toString()}`);
  }

  /**
   * One page of the inventory transactions («Бараа материал», `inventory/trs/`) of the inclusive
   * dates: 100 lines a page, pages counted from 1; a page past the end answers 200 without lines.
   * The page's HTML (`readInventoryPage`).
   */
  async inventoryPage(query: { from: string; to: string; page: number }): Promise<string> {
    const params = new URLSearchParams({
      date1: query.from,
      date2: query.to,
      page: String(query.page),
    });
    return this.text(`${this.companyUrl('inventory/trs/')}?${params.toString()}`);
  }

  /** Erkhet's internal account ids by account code, from the journal's filter form. */
  async accountIds(): Promise<Map<string, string>> {
    const params = new URLSearchParams({ main_text: 'Ерөнхий журнал' });
    const answer = await this.json(
      `${this.companyUrl(ERKHET_LEDGER_PATHS.filterForm)}?${params.toString()}`,
    );
    const content = (answer as { content?: unknown } | null)?.content;
    if (typeof content !== 'string') {
      throw new ErkhetError('UNEXPECTED_ANSWER', 'the filter form came without its content');
    }
    try {
      return readAccountOptions(content);
    } catch (error: unknown) {
      if (error instanceof ErkhetPageError)
        throw new ErkhetError('UNEXPECTED_ANSWER', error.message);
      throw error;
    }
  }

  /**
   * The path that opens a transaction in Erkhet (`/{company}/inventory/sale/update/…`), or null
   * when Erkhet gives none. Only `update_url` of the answer is read: its `delete_url` is never
   * kept, and this client never requests it.
   */
  async transactionPath(trId: number): Promise<string | null> {
    const params = new URLSearchParams({ tr_id: String(trId) });
    const answer = await this.json(
      `${this.companyUrl(ERKHET_LEDGER_PATHS.actions)}?${params.toString()}`,
    );
    return readUpdateUrl(answer, this.account.companyId);
  }

  /**
   * A balance report of one day as its «Тайлан авах» button asks for it (ADR-0297): the trial
   * balance by account, or the receivables and payables by account and party. The page's HTML
   * (`readTrialBalance`, `readDebtReport`). Erkhet sums the whole history, so this takes minutes.
   */
  async balanceReport(kind: keyof typeof ERKHET_REPORT_PATHS, date: string): Promise<string> {
    if (!this.signedIn) await this.signIn();
    const fields: Record<string, string> =
      kind === 'trialBalance'
        ? { fraction: '2', report_kind: 'tb', group_kind: '0' }
        : { fraction: '2', get_kind: 'account_customer' };
    const form = new URLSearchParams({
      csrfmiddlewaretoken: this.cookies.get('csrftoken') ?? '',
      ...fields,
      begin_date: date,
      end_date: date,
    });
    return this.report(ERKHET_REPORT_PATHS[kind], form, XHR);
  }

  /**
   * The stock report «Бараа материалын тайлан /өртгөөр/» of one location and one day, by location
   * and account, as its «Тайлан авах» button asks for it (`readStockReport`). A read-only report
   * form; the store's location takes Erkhet minutes.
   */
  async stockReport(location: string, date: string): Promise<string> {
    if (!this.signedIn) await this.signIn();
    const form = new URLSearchParams({
      csrfmiddlewaretoken: this.cookies.get('csrftoken') ?? '',
      fraction: '2',
      get_kind: 'location_account',
      get_tr_kind: 'all',
      begin_date: date,
      end_date: date,
      inv_location: location,
    });
    // Asked as the page's form asks it (no XHR header): that is how it was read on 2026-12-16.
    return this.report(STOCK_REPORT_PATH, form);
  }

  /** Erkhet's address, for the links the screens show. */
  get address(): string {
    return this.origin;
  }

  private async report(
    path: string,
    form: URLSearchParams,
    headers: Record<string, string> = {},
  ): Promise<string> {
    const timeout = ERKHET_OPENING_LIMITS.reportTimeoutMs;
    const answer = await this.request('POST', this.companyUrl(path), timeout, form, headers);
    if (isLoginPage(answer.url)) {
      throw new ErkhetError('LOGIN_FAILED', 'the session ended before the report came');
    }
    if (!answer.response.ok) {
      throw new ErkhetError(
        'UNEXPECTED_ANSWER',
        `the report answered HTTP ${answer.response.status}`,
        answer.response.status,
      );
    }
    let body: string;
    try {
      body = await answer.response.text();
    } catch (error: unknown) {
      throw transportError(error, timeout);
    }
    if (body.length > MAX_REPORT_BYTES) {
      throw new ErkhetError('UNEXPECTED_ANSWER', 'the report is larger than a report of ours');
    }
    return body;
  }

  private async text(url: string, headers: Record<string, string> = {}): Promise<string> {
    if (!this.signedIn) await this.signIn();
    const answer = await this.request('GET', url, this.timeouts.page, undefined, headers);
    if (isLoginPage(answer.url)) {
      throw new ErkhetError('LOGIN_FAILED', 'the session ended before the page came');
    }
    if (!answer.response.ok) {
      throw new ErkhetError(
        'UNEXPECTED_ANSWER',
        `the page answered HTTP ${answer.response.status}`,
        answer.response.status,
      );
    }
    let body: string;
    try {
      body = await answer.response.text();
    } catch (error: unknown) {
      throw transportError(error, this.timeouts.page);
    }
    if (body.length > MAX_PAGE_BYTES) {
      throw new ErkhetError('UNEXPECTED_ANSWER', 'the page is larger than a page of the journal');
    }
    return body;
  }

  private async json(url: string): Promise<unknown> {
    const body = await this.text(url, XHR);
    try {
      return JSON.parse(body) as unknown;
    } catch {
      throw new ErkhetError('UNEXPECTED_ANSWER', 'Erkhet did not answer in JSON');
    }
  }

  private companyUrl(path: string): string {
    return `${this.origin}/${this.account.companyId}/${path}`;
  }

  private insideCompany(url: URL): boolean {
    return (
      url.origin === this.origin &&
      (url.pathname === `/${this.account.companyId}` ||
        url.pathname.startsWith(`/${this.account.companyId}/`))
    );
  }

  /**
   * One request with its redirects followed by hand, so every `Set-Cookie` on the way is kept
   * (the sign-in answers 302 with the session cookie). A redirect that leaves Erkhet's address is
   * refused: the cookies and the form go nowhere else.
   */
  private async request(
    method: 'GET' | 'POST',
    start: string,
    timeoutMs: number,
    form?: URLSearchParams,
    extra: Record<string, string> = {},
  ): Promise<Answer> {
    let url = new URL(start);
    let verb = method;
    let body = form;
    const signal = AbortSignal.timeout(timeoutMs);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      if (url.origin !== this.origin) {
        throw new ErkhetError('UNEXPECTED_ANSWER', 'Erkhet redirected to another address');
      }
      const headers: Record<string, string> = {
        'User-Agent': USER_AGENT,
        Accept: '*/*',
        ...extra,
      };
      if (this.cookies.size > 0) {
        headers.Cookie = [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ');
      }
      if (verb === 'POST' && body) {
        headers['Content-Type'] = 'application/x-www-form-urlencoded';
        headers.Referer = url.toString();
        headers.Origin = this.origin;
      }
      let response: Response;
      try {
        response = await this.fetchFn(url.toString(), {
          method: verb,
          headers,
          redirect: 'manual',
          signal,
          ...(verb === 'POST' && body ? { body: body.toString() } : {}),
        });
      } catch (error: unknown) {
        throw transportError(error, timeoutMs);
      }
      this.keepCookies(response);
      const location = response.headers.get('location');
      if (response.status >= 300 && response.status < 400 && location) {
        // The body of a redirect is never read; free the connection.
        await response.body?.cancel().catch(() => undefined);
        try {
          url = new URL(location, url);
        } catch {
          throw new ErkhetError('UNEXPECTED_ANSWER', 'Erkhet redirected to a broken address');
        }
        // Erkhet sits behind a TLS proxy and writes its own redirects as http:// (seen 2026-11-16);
        // its HSTS header makes a browser go to https:// instead, and so does this client. Only
        // for the same host: another host is still refused below.
        if (url.protocol === 'http:' && url.host === new URL(this.origin).host) {
          url.protocol = 'https:';
        }
        verb = 'GET';
        body = undefined;
        continue;
      }
      return { response, url };
    }
    throw new ErkhetError('UNEXPECTED_ANSWER', 'Erkhet redirected too many times');
  }

  private keepCookies(response: Response): void {
    for (const line of response.headers.getSetCookie()) {
      const pair = line.split(';', 1)[0] ?? '';
      const at = pair.indexOf('=');
      if (at <= 0) continue;
      const name = pair.slice(0, at).trim();
      const value = pair.slice(at + 1).trim();
      if (value === '' || value === '""') this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
}

function isLoginPage(url: URL): boolean {
  return url.pathname.startsWith('/login');
}

/** By name: the abort reason is a DOMException, which may come from another realm than `Error`. */
function isAbort(error: unknown): boolean {
  const name =
    typeof error === 'object' && error !== null ? (error as { name?: unknown }).name : '';
  return name === 'TimeoutError' || name === 'AbortError';
}

function transportError(error: unknown, timeoutMs: number): ErkhetError {
  if (error instanceof ErkhetError) return error;
  if (isAbort(error)) return new ErkhetError('TIMEOUT', `no answer within ${timeoutMs} ms`);
  return new ErkhetError('UNREACHABLE', 'Erkhet could not be reached');
}
