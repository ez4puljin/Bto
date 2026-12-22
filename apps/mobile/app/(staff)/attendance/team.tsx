import { WORKFORCE_LIMITS } from '@tugeel/shared/hr';
import { useRouter } from 'expo-router';
import { ClipboardCheck } from 'lucide-react-native';
import { type ReactNode, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, View } from 'react-native';
import type { TimeRequest } from '../../../src/api/attendance';
import { problemFrom } from '../../../src/api/problem';
import { type Decision, useDecide, useTeamRequests, useTeamSwaps } from '../../../src/api/roster';
import { useRequestWhen } from '../../../src/attendance/request-when';
import { SwapCard } from '../../../src/attendance/roster-parts';
import { colors, spacing, tabular, type } from '../../../src/theme/tokens';
import { PillButton } from '../../../src/ui/controls';
import { TextField } from '../../../src/ui/field';
import { EmptyState, ProblemText, useProblemText } from '../../../src/ui/kit';
import { Page, SectionHeader } from '../../../src/ui/layout';
import { Sheet, SheetClose, SheetHeader } from '../../../src/ui/sheet';
import { Card, PAGE, Pill } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text } from '../../../src/ui/text';
import { useToast } from '../../../src/ui/toast';

/**
 * «Хүсэлт шийдэх» (ADR-0391): what the people one leads are waiting for — their time requests and
 * the shift swaps two of them agreed on. An approval is one press; a refusal asks for its reason.
 */
export default function TeamRequestsScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const toast = useToast();
  const problemText = useProblemText();
  const when = useRequestWhen();
  const requests = useTeamRequests();
  const swaps = useTeamSwaps();
  const decide = useDecide();
  const [refusing, setRefusing] = useState<Pick<Decision, 'kind' | 'id'> | null>(null);
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');
  const toDecide = (requests.data ?? []).filter((request) => request.mayDecide);
  const teamSwaps = (swaps.data ?? []).filter((swap) => swap.mayDecide);
  const error = requests.error ?? swaps.error;

  const send = (decision: Decision, done?: () => void) =>
    decide.mutate(decision, {
      onSuccess: () => {
        done?.();
        toast.show({
          message: t(
            decision.kind === 'swap'
              ? decision.approve
                ? 'hr.swaps.approved'
                : 'hr.swaps.rejected'
              : decision.approve
                ? 'hr.requests.approved'
                : 'hr.requests.rejected',
          ),
        });
      },
      onError: (failure) => toast.show({ message: problemText(problemFrom(failure)) }),
    });
  const refuse = (target: Pick<Decision, 'kind' | 'id'>) => {
    setNote('');
    setRefusing(target);
    setOpen(true);
  };
  const refresh = () => {
    void requests.refetch();
    void swaps.refetch();
  };
  const buttons = (kind: Decision['kind'], id: number, ready = true) => (
    <View style={styles.buttons}>
      <PillButton
        title={t('hr.requests.reject')}
        variant="soft"
        height={44}
        style={styles.flex}
        disabled={decide.isPending}
        onPress={() => refuse({ kind, id })}
      />
      <PillButton
        title={t('hr.requests.approve')}
        height={44}
        style={styles.flex}
        disabled={!ready || decide.isPending}
        onPress={() => send({ kind, id, approve: true, note: null })}
      />
    </View>
  );

  return (
    <Page edges={[]}>
      <StoreHeader title={t('mobile.staffMenu.items.teamRequests')} onBack={() => router.back()} />
      <ScrollView
        contentContainerStyle={styles.body}
        refreshControl={
          <RefreshControl
            refreshing={requests.isRefetching || swaps.isRefetching}
            onRefresh={refresh}
          />
        }
      >
        {requests.isPending || swaps.isPending ? (
          <ActivityIndicator style={styles.loading} color={colors.primary} />
        ) : error ? (
          <ProblemText problem={problemFrom(error)} style={styles.problem} />
        ) : toDecide.length + teamSwaps.length === 0 ? (
          <EmptyState
            icon={<ClipboardCheck size={40} strokeWidth={1.5} color={colors.muted} />}
            title={t('mobile.roster.team.empty')}
          />
        ) : null}
        {teamSwaps.length > 0 ? (
          <>
            <SectionHeader style={styles.section}>{t('hr.swaps.title')}</SectionHeader>
            {teamSwaps.map((swap) => (
              <SwapCard key={swap.id} swap={swap}>
                {buttons('swap', swap.id, swap.status === 'PENDING_MANAGER')}
              </SwapCard>
            ))}
          </>
        ) : null}
        {toDecide.length > 0 ? (
          <>
            <SectionHeader style={styles.section}>{t('mobile.requests.title')}</SectionHeader>
            {toDecide.map((request) => (
              <RequestCard key={request.id} request={request} when={when(request)}>
                {buttons('request', request.id)}
              </RequestCard>
            ))}
          </>
        ) : null}
      </ScrollView>
      <Sheet
        visible={open}
        onClose={() => setOpen(false)}
        closeLabel={t('mobile.requests.close')}
        header={
          <SheetHeader
            title={t('mobile.roster.team.refuseTitle')}
            right={<SheetClose label={t('mobile.requests.close')} onPress={() => setOpen(false)} />}
          />
        }
        footer={
          <PillButton
            title={t('hr.requests.reject')}
            variant="destructive"
            loading={decide.isPending}
            onPress={() => {
              if (!refusing) return;
              send({ ...refusing, approve: false, note: note.trim() || null }, () =>
                setOpen(false),
              );
            }}
          />
        }
      >
        <View style={styles.form}>
          <TextField
            label={t('hr.requests.decisionNote')}
            value={note}
            onChangeText={setNote}
            maxLength={WORKFORCE_LIMITS.maxDecisionNote}
            multiline
          />
        </View>
      </Sheet>
    </Page>
  );
}

function RequestCard({
  request,
  when,
  children,
}: {
  request: TimeRequest;
  when: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <Card>
      <View style={styles.request}>
        <View style={styles.head}>
          <Text style={[type.bodyStrong, styles.flex]}>{request.fullName}</Text>
          {request.paid ? null : <Pill label={t('mobile.roster.team.unpaid')} tone="warn" />}
        </View>
        <Text style={type.body}>{request.typeName}</Text>
        <Text style={[type.secondary, tabular]}>{when}</Text>
        {request.note ? <Text style={type.body}>{request.note}</Text> : null}
        {children}
      </View>
    </Card>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  body: { padding: PAGE.padding, gap: PAGE.gap, flexGrow: 1 },
  section: { marginTop: 0, marginBottom: -spacing.sm },
  buttons: { flexDirection: 'row', gap: spacing.md, marginTop: spacing.xs },
  loading: { marginTop: spacing.xl },
  problem: { marginTop: 0 },
  form: { padding: spacing.lg },
  request: { gap: spacing.xs },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
});
