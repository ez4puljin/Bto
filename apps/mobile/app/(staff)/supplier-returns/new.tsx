import { useRouter } from 'expo-router';
import { Check, Truck } from 'lucide-react-native';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, View } from 'react-native';
import { type AppProblem, problemFrom } from '../../../src/api/problem';
import { useReceivingSuppliers } from '../../../src/api/store-receivings';
import {
  useSupplierReturnContext,
  useSupplierReturnWrites,
} from '../../../src/api/supplier-returns';
import { useDebounced } from '../../../src/state/use-debounced';
import { colors, radii, spacing, type } from '../../../src/theme/tokens';
import { PillButton, SearchField } from '../../../src/ui/controls';
import { Separator } from '../../../src/ui/grouped';
import { EmptyState, ProblemText } from '../../../src/ui/kit';
import { Page } from '../../../src/ui/layout';
import { FooterBar } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text, TextInput } from '../../../src/ui/text';

interface Chosen {
  id: number;
  name: string;
}

/**
 * «Буцаалт үүсгэх» (ADR-0328): the supplier picked from a search and the transaction's text;
 * the return opens for its goods at once.
 */
export default function NewSupplierReturnScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const context = useSupplierReturnContext();
  const { create } = useSupplierReturnWrites();
  const [supplier, setSupplier] = useState<Chosen | null>(null);
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<AppProblem | null>(null);
  const q = useDebounced(text.trim(), 300);
  const suppliers = useReceivingSuppliers(q, supplier === null);
  // One key per screen: a second tap or a retry after a lost answer makes no second return.
  const key = useRef(`sr-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  const location =
    context.data?.locations.find((row) => row.id === context.data?.locationId)?.name ?? null;

  const submit = async () => {
    if (supplier === null) return;
    setProblem(null);
    try {
      const made = await create.mutateAsync({
        key: key.current,
        supplierId: supplier.id,
        note: note.trim() === '' ? null : note.trim(),
      });
      router.replace(`/supplier-returns/${made.id}`);
    } catch (error) {
      setProblem(problemFrom(error));
    }
  };

  return (
    <Page edges={[]}>
      <StoreHeader
        title={t('inventory.supplierReturns.create')}
        subtitle={location}
        onBack={() => router.back()}
      />
      {supplier ? (
        <View style={styles.block}>
          <Text style={type.secondary}>{t('inventory.supplierReturns.supplier')}</Text>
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
          <Text style={type.secondary}>{t('inventory.supplierReturns.note')}</Text>
          <TextInput
            value={note}
            onChangeText={setNote}
            maxLength={500}
            accessibilityLabel={t('inventory.supplierReturns.note')}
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
                  onPress={() => setSupplier({ id: item.id, name: item.name })}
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
              title={t('inventory.supplierReturns.create')}
              style={styles.fill}
              loading={create.isPending}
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
