import { useTranslation } from 'react-i18next';
import { NativeSelect } from '@/components/native-select';
import { usePipelineAuthors } from './pipelines-api';

/**
 * «Захиалга оруулсан ажилтан» of a transfer board (owner 2026-12-26): its orders by the employee
 * who entered them, each name with how many of theirs stand on the board. The list also offers
 * those with none there: their orders may be in the archive.
 */
export function AuthorFilter({
  pipelineId,
  value,
  everyone,
  onChange,
}: {
  pipelineId: number;
  value: number | undefined;
  everyone: boolean;
  onChange: (author: number | undefined) => void;
}) {
  const authors = usePipelineAuthors(pipelineId);
  const offered = (authors.data ?? []).filter(
    (author) => everyone || author.orders > 0 || author.id === value,
  );
  return <AuthorSelect authors={offered} value={value} onChange={onChange} />;
}

/** The same pill over the people given. */
export function AuthorSelect({
  authors: offered,
  value,
  onChange,
}: {
  authors: readonly { id: number; name: string; orders: number }[];
  value: number | undefined;
  onChange: (author: number | undefined) => void;
}) {
  const { t } = useTranslation();
  return (
    <NativeSelect
      variant="filter"
      // As wide as the name chosen, not as the longest one offered.
      className="field-sizing-content max-xl:max-w-36"
      aria-label={t('sales.work.author')}
      title={t('sales.work.author')}
      value={value ?? ''}
      onChange={(event) => onChange(Number.parseInt(event.target.value, 10) || undefined)}
    >
      <option value="">{t('sales.work.allAuthors')}</option>
      {/* Not read yet, or none of this board's: the pill still says that it narrows. */}
      {value !== undefined && !offered.some((author) => author.id === value) ? (
        <option value={value}>{t('sales.work.author')}</option>
      ) : null}
      {offered.map((author) => (
        <option key={author.id} value={author.id}>
          {author.orders > 0
            ? t('sales.work.pipelineOption', { name: author.name, count: author.orders })
            : author.name}
        </option>
      ))}
    </NativeSelect>
  );
}
