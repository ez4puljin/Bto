import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '@/lib/utils';
import type { Organisation } from '@/features/company/api';
import {
  type DocTemplate,
  type DocValues,
  type FieldKey,
  chaptersOf,
  dateParts,
  dotDate,
  linesOf,
  rowsOf,
  shortName,
  textOf,
} from './templates';

interface SheetProps {
  template: DocTemplate;
  values: DocValues;
  org: Organisation;
}

/**
 * One official paper, laid out as one form (owner 2026-12-22): the organisation's head at the top,
 * the text, the signatures at the foot of the page. The same component draws the preview and the
 * printout; the page gives it its paper and, by `className`, the height a printed page has inside
 * its margins, which is what holds the foot down (`documents-page.tsx`).
 */
export function DocumentSheet({
  template,
  values,
  org,
  className,
}: SheetProps & { className?: string }) {
  return (
    <div className={cn('flex flex-col', className)}>
      <CompanyBand org={org} />
      <SheetBody template={template} values={values} org={org} />
    </div>
  );
}

function SheetBody({ template, values, org }: SheetProps) {
  switch (template.key) {
    case 'blankForm':
      return <BlankFormSheet values={values} />;
    case 'letter':
      return <LetterSheet values={values} />;
    case 'order':
      return <OrderSheet values={values} org={org} />;
    case 'regulation':
      return <RegulationSheet values={values} org={org} />;
    case 'minutes':
      return <MinutesSheet values={values} org={org} />;
    case 'act':
      return <ActSheet values={values} org={org} />;
    case 'powerOfAttorney':
      return <AttorneySheet values={values} org={org} />;
    case 'certificate':
      return <CertificateSheet values={values} org={org} />;
    case 'request':
    case 'application':
    case 'explanation':
      return <PersonalSheet kind={template.key} values={values} />;
    case 'jobApplication':
      return <JobApplicationSheet template={template} values={values} />;
  }
}

type Props = Omit<SheetProps, 'template'>;
type ValuesProps = Pick<SheetProps, 'values'>;

const BLANK = '\u00a0';

/** A body paragraph per line, the first line indented, justified. */
function Paragraphs({ text }: { text: string }) {
  const lines = text
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return <p className="min-h-[1.5em]">{BLANK}</p>;
  return (
    <div className="space-y-1">
      {lines.map((line, index) => (
        <p key={index} className="indent-[1.25cm] text-justify">
          {line}
        </p>
      ))}
    </div>
  );
}

function Heading({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p className={cn('text-center font-bold tracking-wide uppercase', className)}>{children}</p>
  );
}

/** The end of the paper: at the foot of the page, or right after a text longer than the page. */
function Foot({ children }: { children: ReactNode }) {
  return <div className="mt-auto break-inside-avoid pt-8">{children}</div>;
}

/** «ЗАХИРАЛ ______________ Б.Болд»; an unknown title or name is a line to write on. */
function Signature({ title, name }: { title: string; name: string }) {
  return (
    <div className="mt-6 grid grid-cols-[1fr_4.5cm_1fr] items-end gap-4 break-inside-avoid">
      <span className={cn('uppercase', !title && 'border-b border-foreground')}>
        {title || BLANK}
      </span>
      <span className="border-b border-foreground" />
      <span className={cn(!name && 'border-b border-foreground')}>
        {name ? shortName(name) : BLANK}
      </span>
    </div>
  );
}

function DateNumberRow({ values, org }: Props) {
  const { t } = useTranslation();
  const parts = dateParts(textOf(values, 'docDate'));
  return (
    <div className="mt-4 grid grid-cols-[1fr_auto_1fr] items-baseline gap-4">
      <span className="whitespace-nowrap">
        {parts ? t('officeDocs.text.longDate', parts) : BLANK}
      </span>
      <span className="text-center">
        {textOf(values, 'docNumber')
          ? t('officeDocs.text.orderNumber', { value: textOf(values, 'docNumber') })
          : BLANK}
      </span>
      <span className="text-right">
        {textOf(values, 'city') || textOf(values, 'place') || org.city}
      </span>
    </div>
  );
}

/** The organisation's head: its name, what else is known of it, a double rule. */
function CompanyBand({ org }: { org: Organisation }) {
  const { t } = useTranslation();
  const lines = [
    [org.address, org.registerNo && t('officeDocs.text.registerNo', { value: org.registerNo })],
    [
      org.phone && t('officeDocs.text.phone', { value: org.phone }),
      org.email && t('officeDocs.text.email', { value: org.email }),
    ],
  ]
    .map((line) => line.filter(Boolean).join(' · '))
    .filter(Boolean);
  return (
    <div className="mb-5 text-center">
      <p className="text-[1.5em] leading-tight font-bold tracking-wide uppercase">
        {org.name || BLANK}
      </p>
      {lines.length > 0 ? (
        <div className="mt-1.5 text-[0.8125em] leading-snug">
          {lines.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      ) : null}
      <div className="mt-2.5 h-1 border-t-2 border-b border-foreground" />
    </div>
  );
}

/** «2026.12.22 № 15»: lines to write on while they are not known. */
function DateNumberLine({ values }: ValuesProps) {
  const { t } = useTranslation();
  const reply = textOf(values, 'replyRef');
  return (
    <div>
      <p className="flex items-baseline gap-2">
        <span className="min-w-[2.75cm] border-b border-foreground text-center">
          {dotDate(textOf(values, 'docDate')) || BLANK}
        </span>
        <span>{t('officeDocs.text.numberLine', { value: '' }).trim()}</span>
        <span className="min-w-[2cm] border-b border-foreground text-center">
          {textOf(values, 'docNumber') || BLANK}
        </span>
      </p>
      {reply ? (
        <p className="mt-1 text-[0.875em]">{t('officeDocs.text.replyLine', { value: reply })}</p>
      ) : null}
    </div>
  );
}

/** The organisation's blank: head, date and number, an empty middle, the signature at the foot. */
function BlankFormSheet({ values }: ValuesProps) {
  const subject = textOf(values, 'subject');
  const body = textOf(values, 'body');
  return (
    <>
      <DateNumberLine values={values} />
      {subject ? <Heading className="mt-8">{subject}</Heading> : null}
      {body ? (
        <div className="mt-6">
          <Paragraphs text={body} />
        </div>
      ) : null}
      <Foot>
        <Signature title={textOf(values, 'signerTitle')} name={textOf(values, 'signerName')} />
      </Foot>
    </>
  );
}

function LetterSheet({ values }: ValuesProps) {
  const { t } = useTranslation();
  const attachments = textOf(values, 'attachments');
  const prepared = textOf(values, 'preparedBy');
  return (
    <>
      <div className="grid grid-cols-2 gap-6">
        <DateNumberLine values={values} />
        <div className="font-semibold whitespace-pre-line">
          {textOf(values, 'addressee') || BLANK}
        </div>
      </div>
      <p className="mt-6 max-w-[8cm] font-semibold">{textOf(values, 'subject') || BLANK}</p>
      <div className="mt-4">
        <Paragraphs text={textOf(values, 'body')} />
      </div>
      {attachments ? (
        <p className="mt-4">{t('officeDocs.text.attachments', { value: attachments })}</p>
      ) : null}
      <Foot>
        <Signature title={textOf(values, 'signerTitle')} name={textOf(values, 'signerName')} />
        {prepared ? (
          <p className="mt-6 text-[0.75em]">
            {t('officeDocs.text.preparedBy', { value: prepared })}
          </p>
        ) : null}
      </Foot>
    </>
  );
}

function Numbered({ items, prefix = '' }: { items: string[]; prefix?: string }) {
  return (
    <ol className="space-y-1">
      {items.map((item, index) => (
        <li key={index} className="text-justify indent-[1.25cm]">
          {`${prefix}${index + 1}. ${item}`}
        </li>
      ))}
    </ol>
  );
}

function OrderSheet({ values, org }: Props) {
  const { t } = useTranslation();
  const items = linesOf(values, 'items');
  return (
    <>
      <Heading className="text-[1.1667em]">{t('officeDocs.text.orderHeading')}</Heading>
      <DateNumberRow values={values} org={org} />
      <p className="mt-6 text-center font-semibold">{textOf(values, 'subject') || BLANK}</p>
      <p className="mt-4 indent-[1.25cm] text-justify">
        {textOf(values, 'basis')}{' '}
        <span className="font-bold">{t('officeDocs.text.orderCommand')}</span>
      </p>
      <div className="mt-2">{items.length > 0 ? <Numbered items={items} /> : <p>{BLANK}</p>}</div>
      <Foot>
        <Signature title={textOf(values, 'signerTitle')} name={textOf(values, 'signerName')} />
      </Foot>
    </>
  );
}

function RegulationSheet({ values, org }: Props) {
  const { t } = useTranslation();
  const chapters = chaptersOf(textOf(values, 'chapters'));
  const approved = textOf(values, 'approvedBy');
  return (
    <>
      {approved ? (
        <p className="ml-auto max-w-[7cm] text-right text-[0.875em]">
          {t('officeDocs.text.regulationApproved', { company: org.name, ref: approved })}
        </p>
      ) : null}
      <Heading className="mt-4 text-[1.1667em]">{textOf(values, 'subject') || BLANK}</Heading>
      <div className="mt-6 space-y-4">
        {chapters.map((chapter, index) => (
          <div key={index} className="space-y-1">
            {chapter.title === null ? null : (
              <div className="break-after-avoid pb-1 text-center font-bold">
                <ChapterName n={index + 1} />
                <p className="uppercase">{chapter.title}</p>
              </div>
            )}
            <Numbered items={chapter.articles} prefix={`${index + 1}.`} />
          </div>
        ))}
      </div>
    </>
  );
}

const ORDINALS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '10'] as const;

/** «Нэгдүгээр бүлэг» … «Аравдугаар бүлэг», then «11-р бүлэг». */
function ChapterName({ n }: { n: number }) {
  const { t } = useTranslation();
  const key = ORDINALS[n - 1];
  return (
    <p>
      {key
        ? t('officeDocs.text.chapter', { ordinal: t(`officeDocs.text.chapterOrdinals.${key}`) })
        : t('officeDocs.text.chapterNumber', { n })}
    </p>
  );
}

/** «Label: value» lines; an empty value leaves a line to write on. */
function FactLines({ items }: { items: readonly { label: string; value: string }[] }) {
  return (
    <div className="space-y-1">
      {items.map((item) => (
        <div key={item.label} className="grid grid-cols-[5.5cm_1fr] gap-2">
          <span>{item.label}:</span>
          <span className={cn(!item.value && 'border-b border-foreground')}>
            {item.value || BLANK}
          </span>
        </div>
      ))}
    </div>
  );
}

function MinutesSheet({ values, org }: Props) {
  const { t } = useTranslation();
  const field = (key: FieldKey) => t(`officeDocs.fields.${key}`);
  const agenda = linesOf(values, 'agenda');
  const decisions = linesOf(values, 'decisions');
  const time = textOf(values, 'time');
  const parts = dateParts(textOf(values, 'docDate'));
  return (
    <>
      <Heading className="text-[1.1667em]">{t('officeDocs.text.minutesHeading')}</Heading>
      <div className="mt-4 grid grid-cols-[1fr_auto_1fr] items-baseline gap-4">
        <span className="whitespace-nowrap">
          {parts ? t('officeDocs.text.longDate', parts) : BLANK}
        </span>
        <span className="text-center">{time || BLANK}</span>
        <span className="text-right">{textOf(values, 'place') || org.city}</span>
      </div>
      <div className="mt-6">
        <FactLines
          items={[
            { label: field('chair'), value: textOf(values, 'chair') },
            { label: field('secretary'), value: textOf(values, 'secretary') },
            { label: field('attendees'), value: linesOf(values, 'attendees').join(', ') },
          ]}
        />
      </div>
      <p className="mt-4 font-bold">{field('agenda')}:</p>
      {agenda.length > 0 ? <Numbered items={agenda} /> : <p>{BLANK}</p>}
      <p className="mt-4 font-bold">{field('discussion')}:</p>
      <Paragraphs text={textOf(values, 'discussion')} />
      <p className="mt-4 font-bold">{field('decisions')}:</p>
      {decisions.length > 0 ? <Numbered items={decisions} /> : <p>{BLANK}</p>}
      <Foot>
        <Signature title={t('officeDocs.text.chairSign')} name={textOf(values, 'chair')} />
        <Signature title={t('officeDocs.text.secretarySign')} name={textOf(values, 'secretary')} />
      </Foot>
    </>
  );
}

function ActSheet({ values, org }: Props) {
  const { t } = useTranslation();
  const members = linesOf(values, 'members');
  return (
    <>
      <Heading className="text-[1.1667em]">{t('officeDocs.text.actHeading')}</Heading>
      <DateNumberRow values={values} org={org} />
      <p className="mt-6 text-center font-semibold">{textOf(values, 'subject') || BLANK}</p>
      <p className="mt-4 indent-[1.25cm]">{t('officeDocs.text.actIntro')}</p>
      {members.length > 0 ? (
        <div className="mt-2">
          <p>{t('officeDocs.text.membersTitle')}</p>
          <Numbered items={members} />
        </div>
      ) : null}
      <div className="mt-4">
        <Paragraphs text={textOf(values, 'body')} />
      </div>
      <Foot>
        {(members.length > 0 ? members : ['', '', '']).map((member, index) => (
          <MemberSignature key={index} member={member} />
        ))}
      </Foot>
    </>
  );
}

/** A commission member's line: what was typed («Нярав Б.Болд»), then the line to sign on. */
function MemberSignature({ member }: { member: string }) {
  return (
    <div className="mt-6 grid grid-cols-[1fr_5cm] items-end gap-4 break-inside-avoid">
      <span className={cn(!member && 'border-b border-foreground')}>{member || BLANK}</span>
      <span className="border-b border-foreground" />
    </div>
  );
}

function AttorneySheet({ values, org }: Props) {
  const { t } = useTranslation();
  const field = (key: FieldKey) => t(`officeDocs.fields.${key}`);
  const accountant = textOf(values, 'accountantName');
  return (
    <>
      <DateNumberLine values={values} />
      <Heading className="mt-8 text-[1.1667em]">{t('officeDocs.text.attorneyHeading')}</Heading>
      <p className="mt-6 indent-[1.25cm]">
        {t('officeDocs.text.attorneyIntro', { company: org.name })}
      </p>
      <div className="mt-4">
        <FactLines
          items={[
            { label: t('officeDocs.text.attorneyName'), value: textOf(values, 'fullName') },
            { label: field('regNo'), value: textOf(values, 'regNo') },
            { label: field('position'), value: textOf(values, 'position') },
            { label: field('phone'), value: textOf(values, 'phone') },
            { label: field('authority'), value: textOf(values, 'authority') },
            { label: field('validUntil'), value: textOf(values, 'validUntil') },
          ]}
        />
      </div>
      <div className="mt-8 grid grid-cols-[1fr_5cm] items-end gap-4">
        <span>{t('officeDocs.text.attorneySample')}:</span>
        <span className="h-10 border-b border-foreground" />
      </div>
      <Foot>
        <Signature title={textOf(values, 'signerTitle')} name={textOf(values, 'signerName')} />
        {accountant ? (
          <Signature title={t('officeDocs.text.accountantSign')} name={accountant} />
        ) : null}
      </Foot>
    </>
  );
}

function CertificateSheet({ values, org }: Props) {
  const { t } = useTranslation();
  const name = textOf(values, 'fullName');
  const since = dotDate(textOf(values, 'employedOn'));
  const position = textOf(values, 'position');
  const regNo = textOf(values, 'regNo');
  const salary = textOf(values, 'salary');
  const purpose = textOf(values, 'purpose');
  const sentence = since
    ? t('officeDocs.text.certificateBody', { name, since, company: org.name, position })
    : t('officeDocs.text.certificateBodyNoDate', { name, company: org.name, position });
  const extras = [
    regNo ? t('officeDocs.text.certificateRegNo', { value: regNo }) : '',
    salary ? t('officeDocs.text.certificateSalary', { value: salary }) : '',
  ].filter(Boolean);
  return (
    <>
      <DateNumberLine values={values} />
      <Heading className="mt-8 text-[1.1667em]">{t('officeDocs.text.certificateHeading')}</Heading>
      <div className="mt-6 space-y-1">
        <p className="indent-[1.25cm] text-justify">{[sentence, ...extras].join(' ')}</p>
        {textOf(values, 'note') ? <Paragraphs text={textOf(values, 'note')} /> : null}
        {purpose ? (
          <p className="indent-[1.25cm] text-justify">
            {t('officeDocs.text.certificatePurpose', { value: purpose })}
          </p>
        ) : null}
      </div>
      <Foot>
        <Signature title={textOf(values, 'signerTitle')} name={textOf(values, 'signerName')} />
      </Foot>
    </>
  );
}

/** «Хэнд: …» with the typed value, or a line to write it on by hand. */
function LabelLine({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline gap-2">
      <span className="shrink-0">{label}</span>
      <span className={cn('min-w-0 flex-1', !value && 'border-b border-foreground')}>
        {value || BLANK}
      </span>
    </div>
  );
}

/**
 * Ruled lines for a body written by hand: as many as the page has room for. A picture, because
 * printing would carry clipped blocks over to a second page.
 */
function WritingLines() {
  return (
    <div className="relative mt-4 min-h-[13.2em] flex-1">
      <svg aria-hidden className="absolute inset-0 size-full">
        {Array.from({ length: 30 }, (_, index) => {
          const y = `${((index + 1) * 2.2).toFixed(1)}em`;
          return <line key={index} x1="0" x2="100%" y1={y} y2={y} stroke="currentColor" />;
        })}
      </svg>
    </div>
  );
}

/**
 * A request, an application or an explanation. Typed or left blank: every empty part prints as a
 * line, and an empty body as ruled lines, so the form can be printed and written by hand (owner
 * 2026-12-22).
 */
function PersonalSheet({
  kind,
  values,
}: ValuesProps & { kind: 'request' | 'application' | 'explanation' }) {
  const { t } = useTranslation();
  const heading = {
    request: t('officeDocs.text.requestHeading'),
    application: t('officeDocs.text.applicationHeading'),
    explanation: t('officeDocs.text.explanationHeading'),
  }[kind];
  const name = textOf(values, 'fullName');
  const from = [textOf(values, 'division'), textOf(values, 'position'), name]
    .filter(Boolean)
    .join(' ');
  const subject = textOf(values, 'subject');
  const body = textOf(values, 'body');
  return (
    <>
      <div className="ml-auto w-[9.5cm] space-y-2">
        <LabelLine label={t('officeDocs.text.toLabel')} value={textOf(values, 'recipient')} />
        <LabelLine label={t('officeDocs.text.fromLabel')} value={from} />
        {from ? null : <LabelLine label="" value="" />}
        <LabelLine label={t('officeDocs.text.phoneLabel')} value={textOf(values, 'phone')} />
      </div>
      <Heading className="mt-8 text-[1.1667em]">{heading}</Heading>
      {subject ? <p className="mt-2 text-center font-semibold">{subject}</p> : null}
      {body ? (
        <div className="mt-6">
          <Paragraphs text={body} />
        </div>
      ) : (
        <WritingLines />
      )}
      <Foot>
        <div className="grid grid-cols-[1fr_5cm_1fr] items-end gap-4">
          <span>{t('officeDocs.text.personalSigned')}</span>
          <span className="border-b border-foreground" />
          <span className={cn(!name && 'border-b border-foreground')}>
            {name ? shortName(name) : BLANK}
          </span>
        </div>
        <div className="mt-4 w-[7cm]">
          <LabelLine
            label={t('officeDocs.text.dateLabel')}
            value={dotDate(textOf(values, 'docDate'))}
          />
        </div>
      </Foot>
    </>
  );
}

function JobApplicationSheet({ template, values }: Omit<SheetProps, 'org'>) {
  const { t } = useTranslation();
  const field = (key: FieldKey) => t(`officeDocs.fields.${key}`);
  const facts = (keys: readonly FieldKey[]) =>
    keys.map((key) => {
      const raw = textOf(values, key);
      return { label: field(key), value: key === 'birthDate' ? dotDate(raw) : raw };
    });
  return (
    <>
      <div className="grid grid-cols-[1fr_3cm] gap-6">
        <div>
          <Heading className="text-left text-[1.1667em]">
            {t('officeDocs.text.jobApplicationHeading')}
          </Heading>
          <div className="mt-4">
            <FactLines items={facts(['appliedPosition'])} />
          </div>
        </div>
        <div className="flex h-[4cm] items-center justify-center border border-foreground text-center text-[0.75em]">
          {t('officeDocs.text.photo')}
        </div>
      </div>
      <p className="mt-6 font-bold">{t('officeDocs.text.personal')}</p>
      <div className="mt-2">
        <FactLines
          items={facts([
            'fullName',
            'regNo',
            'birthDate',
            'gender',
            'phone',
            'email',
            'address',
            'maritalStatus',
            'expectedSalary',
          ])}
        />
      </div>
      {template.fields.map((item) =>
        item.kind === 'table' ? (
          <div key={item.key} className="mt-5 break-inside-avoid">
            <p className="font-bold">{field(item.key)}</p>
            <table className="mt-1 w-full border-collapse text-[0.875em]">
              <thead>
                <tr>
                  {item.columns.map((column) => (
                    <th key={column} className="border border-foreground px-2 py-1 text-left">
                      {t(`officeDocs.columns.${column}`)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rowsOf(values, item.key, item.columns.length, item.rows).map((row, index) => (
                  <tr key={index}>
                    {row.map((cell, cellIndex) => (
                      <td key={cellIndex} className="h-7 border border-foreground px-2 py-1">
                        {cell || BLANK}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null,
      )}
      <div className="mt-5 break-inside-avoid">
        <p className="font-bold">{field('skills')}</p>
        <div className="mt-1 min-h-[2.5cm] border border-foreground p-2 whitespace-pre-line">
          {textOf(values, 'skills') || BLANK}
        </div>
      </div>
      <div className="mt-4">
        <FactLines items={facts(['emergencyContact'])} />
      </div>
      <Foot>
        <p className="indent-[1.25cm]">{t('officeDocs.text.declaration')}</p>
        <div className="mt-6 grid grid-cols-[1fr_5cm_1fr] items-end gap-4">
          <span>{t('officeDocs.text.applicantSign')}</span>
          <span className="border-b border-foreground" />
          <span>{dotDate(textOf(values, 'docDate')) || BLANK}</span>
        </div>
      </Foot>
    </>
  );
}
