import { useRouter } from 'expo-router';
import { ShieldCheck } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, StyleSheet, View } from 'react-native';
import { problemFrom } from '../../src/api/problem';
import { useApprovalCode } from '../../src/api/pos-approvals';
import { colors, spacing } from '../../src/theme/tokens';
import { ProblemText } from '../../src/ui/kit';
import { Page } from '../../src/ui/layout';
import { Card, ProgressBar } from '../../src/ui/staff-kit';
import { StoreHeader } from '../../src/ui/store-header';
import { Text } from '../../src/ui/text';

/** How long one code holds (`POS_LIMITS.approvalCodeSeconds` on the api). */
const CODE_SECONDS = 60;

/**
 * «Засварын код» (ADR-0270): the floor organizer's (and the head cashier's) one-minute code. A
 * cashier types it at the till to remove a line, lower a quantity or cancel a cart; it changes
 * every minute, and once a till has used it the next one shows within two seconds.
 */
export default function ApprovalCodeScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const code = useApprovalCode();
  const left = useSecondsLeft(code.data?.expiresAt, code.data?.serverTime);
  const value = code.data?.code;

  return (
    <Page edges={[]}>
      <StoreHeader title={t('mobile.approvalCode.title')} onBack={() => router.back()} />
      <View style={styles.body}>
        <Card style={styles.card}>
          <ShieldCheck size={40} strokeWidth={1.75} color={colors.primary} />
          {value ? (
            <Text style={styles.code} accessibilityLiveRegion="polite">
              {`${value.slice(0, 3)} ${value.slice(3)}`}
            </Text>
          ) : code.error ? (
            <ProblemText problem={problemFrom(code.error)} />
          ) : (
            <ActivityIndicator color={colors.primary} />
          )}
          <View style={styles.bar}>
            <ProgressBar value={left / CODE_SECONDS} />
          </View>
          <Text style={styles.left}>{t('mobile.approvalCode.secondsLeft', { count: left })}</Text>
        </Card>
        <Text style={styles.hint}>{t('mobile.approvalCode.hint')}</Text>
      </View>
    </Page>
  );
}

/** Whole seconds until the code runs out, by the server's clock, ticking every second. */
function useSecondsLeft(expiresAt?: string, serverTime?: string): number {
  const [now, setNow] = useState(() => Date.now());
  const [skew, setSkew] = useState(0);
  useEffect(() => {
    if (serverTime) setSkew(Date.parse(serverTime) - Date.now());
  }, [serverTime]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  if (!expiresAt) return 0;
  return Math.max(0, Math.ceil((Date.parse(expiresAt) - (now + skew)) / 1000));
}

const styles = StyleSheet.create({
  body: { padding: spacing.lg, gap: spacing.lg },
  card: { alignItems: 'center', gap: spacing.lg, paddingVertical: spacing.xl },
  code: {
    fontSize: 52,
    fontWeight: '700',
    letterSpacing: 6,
    color: colors.foreground,
    fontVariant: ['tabular-nums'],
  },
  bar: { alignSelf: 'stretch' },
  left: { fontSize: 15, color: colors.muted },
  hint: { fontSize: 15, color: colors.muted, textAlign: 'center' },
});
