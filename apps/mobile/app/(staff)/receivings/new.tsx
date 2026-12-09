import { useLocalSearchParams, useRouter } from 'expo-router';
import { Check, Truck } from 'lucide-react-native';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, View } from 'react-native';
import { type AppProblem, problemFrom } from '../../../src/api/problem';
import {
  useDayLineWrites,
  useOpenDaySupplier,
  useReceivingSuppliers,
  useStoreReceivingContext,
  useStoreReceivingWrites,
} from '../../../src/api/store-receivings';
import { useDebounced } from '../../../src/state/use-debounced';
import { colors, radii, spacing, type } from '../../../src/theme/tokens';
import { PillButton, SearchField, Segmented } from '../../../src/ui/controls';
import { Separator } from '../../../src/ui/grouped';
import { EmptyState, ProblemText } from '../../../src/ui/kit';
import { Page } from '../../../src/ui/layout';
import { FooterBar } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text, TextInput } from '../../../src/ui/text';
import { useToast } from '../../../src/ui/toast';

interface Chosen {
  id: number;
  name: string;
}

/**
 * «Шинэ падаан» (ADR-0272): the store (when the seller has several), the supplier picked from a
 * search, the note's number if it has one; «Падаан үүсгэх» makes it and opens it for the products.
 * `?supplier=&name=` starts with a supplier chosen: another note of the same supplier.
 * `?day=` (ADR-0307): a supplier of the organizer's open day: picking it opens (or joins) that
 * supplier's receiving in the day at once.
 */
export default function NewReceivingScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const params = useLocalSearchParams<{
    supplier?: string;
    name?: string;
    store?: string;
    day?: string;
    /** A line of the day to move to the supplier picked (owner 2026-12-09). */
    moveLine?: string;
  }>();
  const dayId = params.day ? Number.parseInt(params.day, 10) : null;
  const moveLineId = params.moveLine ? Number.parseInt(params.moveLine, 10) : null;
  const openDaySupplier = useOpenDaySupplier();
  const { move } = useDayLineWrites();
  const toast = useToast();
  const context = useStoreReceivingContext();
  const stores = useMemo(() => context.data?.storeWarehouses ?? [], [context.data]);
  const [storeId, setStoreId] = useState<number | null>(
    params.store ? Number.parseInt(params.store, 10) : null,
  );
  const [supplier, setSupplier] = useState<Chosen | null>(
    params.supplier && params.name
      ? { id: Number.parseInt(params.supplier, 10), name: params.name }
      : null,
  );
  const [text, setText] = useState('');
  const q = useDebounced(text.trim(), 300);
  const suppliers = useReceivingSuppliers(q, supplier === null);
  const [docNo, setDocNo] = useState('');
  const [problem, setProblem] = useState<AppProblem | null>(null);
  const { create } = useStoreReceivingWrites();
  // One key per screen: a second tap or a retry after a lost answer makes no second note.
  const key = useRef(`sr-${Date.now()}-${Math.random().toString(36).slice(2)}`);

  useEffect(() => {
    if (stores.length === 0) return;
    if (storeId === null || !stores.some((store) => store.id === storeId)) {
      setStoreId(stores[0]?.id ?? null);
    }
  }, [stores, storeId]);

  const submit = async () => {
    if (storeId === null || supplier === null) return;
    setProblem(null);
    try {
      const made = await create.mutateAsync({
        key: key.current,
        body: {
          warehouseId: storeId,
          supplierId: supplier.id,
          supplierDocNo: docNo.trim() === '' ? null : docNo.trim(),
        },
      });
      router.replace(`/receivings/${made.id}`);
    } catch (error) {
      setProblem(problemFrom(error));
    }
  };

  const pick = async (chosen: Chosen) => {
    if (dayId === null) {
      setSupplier(chosen);
      return;
    }
    setProblem(null);
    if (moveLineId !== null) {
      try {
        await move.mutateAsync({ dayId, lineId: moveLineId, supplierId: chosen.id });
        toast.show({ message: t('mobile.receivings.movedTo', { supplier: chosen.name }) });
        router.back();
      } catch (error) {
        setProblem(problemFrom(error));
      }
      return;
    }
    try {
      const opened = await openDaySupplier.mutateAsync({ dayId, supplierId: chosen.id });
      router.replace(`/receivings/${opened.receivingId}`);
    } catch (error) {
      setProblem(problemFrom(error));
    }
  };

  return (
    <Page edges={[]}>
      <StoreHeader
        title={
          moveLineId !== null
            ? t('mobile.receivings.moveTitle')
            : dayId === null
              ? t('mobile.receivings.newNote')
              : t('mobile.receivings.daySupplier')
        }
        subtitle={stores.length === 1 ? (stores[0]?.name ?? null) : null}
        onBack={() => router.back()}
      />
      {stores.length > 1 && dayId === null ? (
        <View style={styles.block}>
          <Segmented
            options={stores.map((store) => ({ value: String(store.id), label: store.name }))}
            value={storeId === null ? null : String(storeId)}
            onChange={(value) => setStoreId(Number.parseInt(value, 10))}
            label={t('mobile.receivings.store')}
          />
        </View>
      ) : null}

      {supplier ? (
        <View style={styles.block}>
          <Text style={type.secondary}>{t('mobile.receivings.supplier')}</Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => setSupplier(null)}
            style={({ pressed }) => [styles.chosen, pressed && styles.pressed]}
          >
            <Truck size={20} strokeWidth={2} color={colors.primary} />
            <Text style={[type.rowStrong, styles.grow]} numberOfLines={2}>
              {supplier.name}
            </Text>
            <Check size={20} strokeWidth={2.4} color={colors.primary} />
          </Pressable>
          <Text style={type.secondary}>{t('mobile.receivings.docNo')}</Text>
          <TextInput
            value={docNo}
            onChangeText={setDocNo}
            maxLength={50}
            autoCapitalize="characters"
            accessibilityLabel={t('mobile.receivings.docNo')}
            placeholderTextColor={colors.placeholder}
            style={[type.row, styles.input]}
          />
          <ProblemText problem={problem} />
        </View>
      ) : (
        <View style={styles.fill}>
          <View style={styles.block}>
            <SearchField
              value={text}
              onChangeText={setText}
              placeholder={t('mobile.receivings.searchSupplier')}
              accessibilityLabel={t('mobile.receivings.searchSupplier')}
              autoFocus
            />
            {dayId !== null ? <ProblemText problem={problem} /> : null}
          </View>
          <FlatList
            data={suppliers.data ?? []}
            keyExtractor={(row) => String(row.id)}
            keyboardShouldPersistTaps="handled"
            style={styles.fill}
            contentContainerStyle={styles.list}
            renderItem={({ item, index }) => (
              <View style={[styles.cell, index === 0 && styles.first]}>
                {index > 0 ? <Separator /> : null}
                <Pressable
                  accessibilityRole="button"
                  disabled={openDaySupplier.isPending || move.isPending}
                  onPress={() => void pick({ id: item.id, name: item.name })}
                  style={({ pressed }) => [styles.row, pressed && styles.pressed]}
                >
                  <Text style={type.row} numberOfLines={2}>
                    {item.name}
                  </Text>
                </Pressable>
              </View>
            )}
            ListEmptyComponent={
              suppliers.isLoading ? (
                <ActivityIndicator style={styles.loading} color={colors.primary} />
              ) : suppliers.error ? (
                <ProblemText problem={problemFrom(suppliers.error)} />
              ) : (
                <EmptyState title={t('mobile.receivings.noSupplier')} />
              )
            }
          />
        </View>
      )}

      {supplier ? (
        <>
          <View style={styles.fill} />
          <FooterBar>
            <PillButton
              title={t('mobile.receivings.create')}
              style={styles.fill}
              loading={create.isPending}
              disabled={storeId === null}
              onPress={() => void submit()}
            />
          </FooterBar>
        </>
      ) : null}
    </Page>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  grow: { flex: 1, minWidth: 0 },
  block: { paddingHorizontal: spacing.lg, paddingTop: spacing.md, gap: spacing.sm },
  chosen: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minHeight: 56,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.card,
    backgroundColor: colors.card,
  },
  input: {
    minHeight: 48,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.card,
    backgroundColor: colors.card,
    color: colors.foreground,
  },
  list: { padding: spacing.lg, flexGrow: 1 },
  cell: { backgroundColor: colors.card, overflow: 'hidden' },
  first: { borderTopLeftRadius: radii.card, borderTopRightRadius: radii.card },
  row: { minHeight: 52, justifyContent: 'center', paddingHorizontal: spacing.lg },
  pressed: { backgroundColor: colors.accent },
  loading: { marginTop: spacing.xl },
});
