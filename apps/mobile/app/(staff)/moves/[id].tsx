import * as Crypto from 'expo-crypto';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { ArrowRight, CircleCheck, Clock } from 'lucide-react-native';
import { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import {
  type LocationMove,
  type LocationMoveLine,
  type LocationMoveSignoff,
  useConfirmMove,
  useLocationMove,
} from '../../../src/api/location-moves';
import { type AppProblem, problemFrom } from '../../../src/api/problem';
import { cleanQty } from '../../../src/expiry/rules';
import { formatQty } from '../../../src/format/format';
import { colors, spacing, tabular, type } from '../../../src/theme/tokens';
import { PillButton } from '../../../src/ui/controls';
import { TextField } from '../../../src/ui/field';
import { ProblemText } from '../../../src/ui/kit';
import { Page } from '../../../src/ui/layout';
import { Card, Pill } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text } from '../../../src/ui/text';
import { useToast } from '../../../src/ui/toast';

const QTY = /^\d{1,11}(\.\d{1,3})?$/;

/**
 * One move (ADR-0371): which locations of each side have confirmed, and for each of my locations
 * its lines with the quantity to check and «Батлах». A number that differs from the other side's
 * is shown in red; confirming it takes the other side's confirmation back until they agree.
 */
export default function MoveScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string }>();
  const id = Number.parseInt(params.id, 10);
  const move = useLocationMove(id);
  const detail = move.data;
  const mine = detail?.status === 'SENT' ? detail.signoffs.filter((row) => row.mine) : [];

  return (
    <Page edges={[]}>
      <StoreHeader
        title={detail?.number ?? t('mobile.moves.title')}
        subtitle={
          detail
            ? `${t(`inventory.locationMoves.stages.${detail.stage}`)}${progressOf(detail)}`
            : null
        }
        onBack={() => router.back()}
      />
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScrollView
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl refreshing={move.isRefetching} onRefresh={() => void move.refetch()} />
          }
        >
          {move.isPending ? (
            <ActivityIndicator style={styles.loading} color={colors.primary} />
          ) : !detail ? (
            <ProblemText problem={problemFrom(move.error)} />
          ) : (
            <>
              <Signoffs detail={detail} />
              {mine.map((signoff) => (
                <ConfirmCard
                  key={`${signoff.side}-${signoff.warehouseId}`}
                  detail={detail}
                  signoff={signoff}
                />
              ))}
              {detail.status === 'POSTED' ? (
                <Pill label={t('mobile.moves.posted')} tone="ok" />
              ) : null}
            </>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </Page>
  );
}

/** « 1/2» while one side is confirming, else nothing. */
function progressOf(detail: LocationMove): string {
  const progress =
    detail.stage === 'SOURCES' ? detail.sources : detail.stage === 'DESTS' ? detail.dests : null;
  return progress ? ` ${progress.confirmed}/${progress.total}` : '';
}

function Signoffs({ detail }: { detail: LocationMove }) {
  const { t } = useTranslation();
  const side = (which: LocationMoveSignoff['side']) =>
    detail.signoffs.filter((row) => row.side === which);
  return (
    <Card style={styles.card}>
      {(['SOURCE', 'DEST'] as const).map((which) => (
        <View key={which} style={styles.side}>
          <Text style={type.rowStrong}>
            {t(
              which === 'SOURCE'
                ? 'inventory.locationMoves.sourceSide'
                : 'inventory.locationMoves.destSide',
            )}
          </Text>
          {side(which).map((row) => (
            <View key={row.warehouseId} style={styles.signoff}>
              {row.confirmedAt ? (
                <CircleCheck size={18} strokeWidth={2.2} color={colors.success} />
              ) : (
                <Clock size={18} strokeWidth={2.2} color={colors.warning} />
              )}
              <Text style={[type.body, styles.grow]} numberOfLines={1}>
                {row.warehouseName}
              </Text>
              <Text style={type.secondary} numberOfLines={1}>
                {row.confirmedAt
                  ? (row.confirmedByName ?? '')
                  : t('inventory.locationMoves.notConfirmed')}
              </Text>
            </View>
          ))}
        </View>
      ))}
    </Card>
  );
}

function linesOf(detail: LocationMove, signoff: LocationMoveSignoff): LocationMoveLine[] {
  return detail.lines.filter((line) =>
    signoff.side === 'SOURCE'
      ? line.sourceWarehouseId === signoff.warehouseId
      : line.destWarehouseId === signoff.warehouseId,
  );
}

/** My last confirmed number, else the other side's, else what was written. */
function initialValues(detail: LocationMove, signoff: LocationMoveSignoff): Record<number, string> {
  const source = signoff.side === 'SOURCE';
  return Object.fromEntries(
    linesOf(detail, signoff).map((line) => {
      const own = source ? line.sentQty : line.receivedQty;
      const other = source ? line.receivedQty : line.sentQty;
      return [line.id, own ?? other ?? line.qty];
    }),
  );
}

function ConfirmCard({ detail, signoff }: { detail: LocationMove; signoff: LocationMoveSignoff }) {
  const { t } = useTranslation();
  const toast = useToast();
  const confirmMove = useConfirmMove();
  const source = signoff.side === 'SOURCE';
  const lines = linesOf(detail, signoff);
  const initial = useMemo(() => initialValues(detail, signoff), [detail, signoff]);
  const [values, setValues] = useState(initial);
  useEffect(() => setValues(initial), [initial]);
  const [key, setKey] = useState(() => Crypto.randomUUID());
  const [problem, setProblem] = useState<AppProblem | null>(null);
  const confirmed = signoff.confirmedAt !== null;
  const invalid = lines.some((line) => !QTY.test((values[line.id] ?? '').trim()));

  const confirm = async () => {
    setProblem(null);
    try {
      const result = await confirmMove.mutateAsync({
        id: detail.id,
        key,
        warehouseId: signoff.warehouseId,
        side: signoff.side,
        lines: lines.map((line) => ({ lineId: line.id, qty: (values[line.id] ?? '').trim() })),
      });
      setKey(Crypto.randomUUID());
      toast.show({
        message:
          result.status === 'POSTED'
            ? t('inventory.locationMoves.postedToast')
            : t('inventory.locationMoves.confirmedToast', { name: signoff.warehouseName }),
      });
    } catch (error) {
      setProblem(problemFrom(error));
      setKey(Crypto.randomUUID());
    }
  };

  return (
    <Card style={[styles.card, !confirmed && styles.waiting]}>
      <Text style={type.heading}>
        {t(
          source
            ? 'inventory.locationMoves.confirmSourceTitle'
            : 'inventory.locationMoves.confirmDestTitle',
          { name: signoff.warehouseName },
        )}
      </Text>
      <Text style={type.secondary}>
        {confirmed
          ? t('inventory.locationMoves.alreadyConfirmed')
          : t(
              source
                ? 'inventory.locationMoves.confirmSourceHint'
                : 'inventory.locationMoves.confirmDestHint',
            )}
      </Text>
      {lines.map((line) => {
        const other = source ? line.receivedQty : line.sentQty;
        const typed = (values[line.id] ?? '').trim();
        const differs = other !== null && QTY.test(typed) && typed !== '' && !sameQty(typed, other);
        return (
          <View key={line.id} style={styles.line}>
            <Text style={type.rowStrong} numberOfLines={3}>
              {line.productName}
            </Text>
            <View style={styles.route}>
              <Text style={type.secondary} numberOfLines={1}>
                {line.sourceWarehouseName}
              </Text>
              <ArrowRight size={14} color={colors.muted} />
              <Text style={type.secondary} numberOfLines={1}>
                {line.destWarehouseName}
              </Text>
            </View>
            <Text style={[type.secondary, tabular]}>
              {[
                `${t('inventory.locationMoves.written')}: ${formatQty(line.qty)} ${line.unitName}`,
                other === null
                  ? null
                  : `${t(
                      source
                        ? 'inventory.locationMoves.receivedQty'
                        : 'inventory.locationMoves.sentQty',
                    )}: ${formatQty(other)}`,
              ]
                .filter(Boolean)
                .join(' · ')}
            </Text>
            <TextField
              label={t(
                source
                  ? 'inventory.locationMoves.mySentQty'
                  : 'inventory.locationMoves.myReceivedQty',
              )}
              value={values[line.id] ?? ''}
              onChangeText={(next) =>
                setValues((previous) => ({ ...previous, [line.id]: cleanQty(next, true) }))
              }
              keyboardType="decimal-pad"
              selectTextOnFocus
              error={differs ? t('mobile.moves.differs') : null}
            />
          </View>
        );
      })}
      {problem ? <ProblemText problem={problem} /> : null}
      <PillButton
        title={
          confirmed
            ? t('inventory.locationMoves.confirmAgain')
            : t('inventory.locationMoves.confirm')
        }
        disabled={invalid}
        loading={confirmMove.isPending}
        onPress={() => void confirm()}
      />
    </Card>
  );
}

/** Two quantity texts for the same number («5» and «5.000»). */
function sameQty(a: string, b: string): boolean {
  const norm = (value: string) => value.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  return norm(a) === norm(b);
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  grow: { flex: 1, minWidth: 0 },
  body: { padding: spacing.lg, paddingBottom: spacing.xl, gap: spacing.md },
  loading: { marginTop: spacing.xl },
  card: { gap: spacing.md },
  waiting: { borderWidth: 2, borderColor: colors.warning },
  side: { gap: spacing.sm },
  signoff: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  line: { gap: 4 },
  route: { flexDirection: 'row', alignItems: 'center', gap: 4 },
});
