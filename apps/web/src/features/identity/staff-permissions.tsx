import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { RoleName } from '@/components/role-name';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';

export function PositionAccessNotice({ position }: { position: string | null }) {
  const { t } = useTranslation();
  return (
    <p className="text-sm text-muted-foreground">
      {t('hr.positions.derivedRights', { name: position ?? t('common.none') })}{' '}
      <Link className="text-link" to="/hr/positions">
        {t('hr.positions.title')}
      </Link>
    </p>
  );
}

/** Assigned employees inherit this access from their position; no per-user override. */
export function PositionAccessCard({
  position,
  roleCodes,
}: {
  position: string | null;
  roleCodes: readonly string[];
}) {
  const { t } = useTranslation();
  return (
    <Card role="region" aria-label={t('users.detail.access')}>
      <CardHeader>
        <CardTitle>{t('users.detail.access')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <PositionAccessNotice position={position} />
        <div className="flex flex-wrap gap-2 text-sm">
          {roleCodes.length
            ? roleCodes.map((code) => (
                <span key={code}>
                  <RoleName role={{ code, name: code }} />
                </span>
              ))
            : t('roles.staff.noRole')}
        </div>
      </CardContent>
    </Card>
  );
}
