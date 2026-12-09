import { CONVERSION_LIMITS } from '@tugeel/shared/pos';
import { useRouter } from 'expo-router';
import { Plus, Repeat, Send, Trash2 } from 'lucide-react-native';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useConversionSettings, useConversionWrites } from '../../../src/api/conversions';
import { type AppProblem, problemFrom } from '../../../src/api/problem';
import { typedQty, validQty } from '../../../src/conversions/draft';
import { type PickedProduct, ProductSheet } from '../../../src/conversions/product-sheet';
import { colors, radii, spacing, tabular, TOUCH, type } from '../../../src/theme/tokens';
import { PillButton, Segmented } from '../../../src/ui/controls';
import { EmptyState, ProblemText } from '../../../src/ui/kit';
import { Page } from '../../../src/ui/layout';
import { ActionSheet } from '../../../src/ui/sheet';
import { Card, FooterBar, Notice } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text, TextInput } from '../../../src/ui/text';
import { useToast } from '../../../src/ui/toast';

interface Line extends PickedProduct {
  qty: string;
}

const newKey = () => `cv-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/**
 * «Шинэ захиалга» (ADR-0309): the hall, the goods in their base units with a quantity each, a
 * note; «Захиалга илгээх» puts the order on the hall's board stage in the sender's name and opens
 * its conversions.
 */
export default function NewConversionScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const toast = useToast();
  const settings = useConversionSettings();
  const { create } = useConversionWrites();
  const locations = useMemo(() => settings.data?.locations ?? [], [settings.data]);
  const [warehouseId, setWarehouseId] = useState<number | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [note, setNote] = useState('');
  const [picking, setPicking] = useState(false);
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<AppProblem | null>(null);
  // One key per send: a second tap or a retry after a lost answer makes no second order; a
  // changed order is a new send.
  const key = useRef(newKey());
  const changed = () => {
    key.current = newKey();
    setProblem(null);
  };

  useEffect(() => {
    if (locations.length === 0) return;
    if (warehouseId === null || !locations.some((place) => place.warehouseId === warehouseId)) {
      setWarehouseId(locations[0]?.warehouseId ?? null);
    }
  }, [locations, warehouseId]);
  const location = locations.find((place) => place.warehouseId === warehouseId) ?? null;

  const add = (product: PickedProduct) => {
    setPicking(false);
    changed();
    setLines((current) =>
      current.some((line) => line.productUnitId === product.productUnitId) ||
      current.length >= CONVERSION_LIMITS.maxLines
        ? current
        : [...current, { ...product, qty: '' }],
    );
  };
  const ready = location !== null && lines.length > 0 && lines.every((line) => validQty(line.qty));

  const send = async () => {
    setAsking(false);
    if (location === null) return;
    setProblem(null);
    try {
      const made = await create.mutateAsync({
        key: key.current,
        body: {
          warehouseId: location.warehouseId,
          note: note.trim() === '' ? null : note.trim(),
          lines: lines.map((line) => ({ productUnitId: line.productUnitId, qty: line.qty })),
        },
      });
      toast.show({ message: t('mobile.conversions.sent') });
      router.replace(`/conversions/${made.id}`);
    } catch (error) {
      setProblem(problemFrom(error));
    }
  };

  return (
    <Page edges={[]}>
      <StoreHeader
        title={t('pos.conversions.new')}
        subtitle={locations.length === 1 ? (locations[0]?.warehouseName ?? null) : null}
        onBack={() => router.back()}
      />
      {settings.isPending ? (
        <ActivityIndicator style={styles.loading} color={colors.primary} />
      ) : settings.error ? (
        <View style={styles.body}>
          <ProblemText problem={problemFrom(settings.error)} />
          <PillButton
            title={t('common.retry')}
            variant="soft"
            onPress={() => void settings.refetch()}
          />
        </View>
      ) : locations.length === 0 ? (
        <View style={styles.center}>
          <EmptyState
            icon={<Repeat size={44} strokeWidth={1.5} color={colors.input} />}
            title={t('mobile.conversions.noLocations')}
            hint={t('mobile.conversions.noLocationsHint')}
          />
        </View>
      ) : (
        <>
          <ScrollView contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
            {locations.length > 1 ? (
              <Segmented
                label={t('pos.conversions.fields.warehouse')}
                options={locations.map((place) => ({
                  value: String(place.warehouseId),
                  label: place.warehouseName,
                }))}
                value={warehouseId === null ? null : String(warehouseId)}
                onChange={(value) => {
                  changed();
                  setWarehouseId(Number.parseInt(value, 10));
                }}
              />
            ) : null}
            {location ? (
              <Notice>
                {t('pos.conversions.goesTo', {
                  pipeline: location.pipelineName,
                  stage: location.stageName,
                  customer: location.customerName,
                })}
              </Notice>
            ) : null}
            {lines.map((line) => (
              <Card key={line.productUnitId} style={styles.line}>
                <View style={styles.grow}>
                  <Text style={type.rowStrong} numberOfLines={2}>
                    {line.name}
                  </Text>
                  <Text style={type.secondary} numberOfLines={1}>
                    {[line.sku, line.unitName].join(' · ')}
                  </Text>
                </View>
                <TextInput
                  value={line.qty}
                  onChangeText={(text) => {
                    changed();
                    setLines((current) =>
                      current.map((entry) =>
                        entry.productUnitId === line.productUnitId
                          ? { ...entry, qty: typedQty(text) }
                          : entry,
                      ),
                    );
                  }}
                  keyboardType="decimal-pad"
                  maxLength={15}
                  selectTextOnFocus
                  placeholder={t('pos.conversions.fields.qty')}
                  placeholderTextColor={colors.placeholder}
                  accessibilityLabel={`${line.name}: ${t('pos.conversions.fields.qty')}`}
                  style={[
                    type.rowStrong,
                    tabular,
                    styles.qty,
                    line.qty !== '' && !validQty(line.qty) && styles.qtyBad,
                  ]}
                />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`${t('pos.conversions.removeLine')}: ${line.name}`}
                  hitSlop={4}
                  onPress={() => {
                    changed();
                    setLines((current) =>
                      current.filter((entry) => entry.productUnitId !== line.productUnitId),
                    );
                  }}
                  style={styles.remove}
                >
                  <Trash2 size={20} strokeWidth={2} color={colors.destructive} />
                </Pressable>
              </Card>
            ))}
            <PillButton
              title={t('mobile.conversions.addProduct')}
              variant="soft"
              icon={<Plus size={18} strokeWidth={2.4} color={colors.link} />}
              onPress={() => setPicking(true)}
            />
            {lines.length > 0 ? (
              <TextInput
                value={note}
                onChangeText={(text) => {
                  changed();
                  setNote(text);
                }}
                maxLength={CONVERSION_LIMITS.maxNote}
                placeholder={t('pos.conversions.notePlaceholder')}
                placeholderTextColor={colors.placeholder}
                accessibilityLabel={t('pos.conversions.fields.note')}
                style={[type.row, styles.note]}
              />
            ) : null}
            <ProblemText problem={problem} />
          </ScrollView>
          <FooterBar>
            <PillButton
              title={t('pos.conversions.send', { count: lines.length })}
              icon={<Send size={18} strokeWidth={2.2} color={colors.primaryForeground} />}
              style={styles.grow}
              disabled={!ready}
              loading={create.isPending}
              onPress={() => setAsking(true)}
            />
          </FooterBar>
        </>
      )}
      <ProductSheet
        visible={picking}
        title={t('mobile.conversions.addProduct')}
        onClose={() => setPicking(false)}
        onPick={add}
      />
      <ActionSheet
        visible={asking}
        title={t('pos.conversions.newTitle')}
        message={
          location
            ? t('pos.conversions.goesTo', {
                pipeline: location.pipelineName,
                stage: location.stageName,
                customer: location.customerName,
              })
            : undefined
        }
        actions={[
          {
            label: t('pos.conversions.sendConfirm', { count: lines.length }),
            onPress: () => void send(),
          },
        ]}
        cancelLabel={t('common.cancel')}
        onCancel={() => setAsking(false)}
      />
    </Page>
  );
}

const styles = StyleSheet.create({
  body: { padding: spacing.lg, gap: spacing.md, flexGrow: 1 },
  center: { flex: 1, justifyContent: 'center', padding: spacing.lg },
  loading: { marginTop: spacing.xl },
  grow: { flex: 1, minWidth: 0 },
  line: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  qty: {
    width: 88,
    minHeight: 48,
    paddingHorizontal: spacing.sm,
    borderRadius: radii.field,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.fill,
    color: colors.foreground,
    textAlign: 'right',
  },
  qtyBad: { borderColor: colors.destructive },
  remove: { width: TOUCH, height: TOUCH, alignItems: 'center', justifyContent: 'center' },
  note: {
    minHeight: 48,
    paddingHorizontal: spacing.lg,
    borderRadius: radii.card,
    backgroundColor: colors.card,
    color: colors.foreground,
  },
});
