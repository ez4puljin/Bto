import { Decimal } from '@tugeel/shared/money';
import { useRouter } from 'expo-router';
import { Search } from 'lucide-react-native';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useCustomerReturnWrites, useReturnableSale } from '../../../src/api/customer-returns';
import { type AppProblem, problemFrom } from '../../../src/api/problem';
import { formatMnt, formatQty } from '../../../src/format/format';
import { colors, radii, spacing, tabular, type } from '../../../src/theme/tokens';
import { PillButton, SearchField, Toggle } from '../../../src/ui/controls';
import { Separator } from '../../../src/ui/grouped';
import { ProblemText } from '../../../src/ui/kit';
import { Page } from '../../../src/ui/layout';
import { FooterBar, Notice } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text, TextInput } from '../../../src/ui/text';
import { useToast } from '../../../src/ui/toast';

const K = 'inventory.customerReturns';
const QTY = /^\d{1,11}(\.\d{1,3})?$/;

/**
 * «Буцаалт бүртгэх» (ADR-0351): the sale found by its number (its own or its order's), then how
 * much of each sold line comes back, which lines are the keeper's own mistake, and why. One
 * return holds the lines of every warehouse of the sale. Saving moves nothing: it waits for the
 * keepers.
 */
export default function NewCustomerReturnScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const toast = useToast();
  const { create } = useCustomerReturnWrites();
  const [text, setText] = useState('');
  const [number, setNumber] = useState<string | null>(null);
  const [quantities, setQuantities] = useState<Record<number, string>>({});
  const [errors, setErrors] = useState<Record<number, boolean>>({});
  const [reason, setReason] = useState('');
  const [checked, setChecked] = useState(false);
  const [problem, setProblem] = useState<AppProblem | null>(null);
  const found = useReturnableSale(number);
  const sale = number === null ? undefined : found.data;
  // One key per screen: a second tap or a retry after a lost answer makes no second return.
  const key = useRef(`cr-${Date.now()}-${Math.random().toString(36).slice(2)}`);

  const search = () => {
    const wanted = text.trim();
    if (wanted === '') return;
    setQuantities({});
    setErrors({});
    setChecked(false);
    setProblem(null);
    setNumber(wanted);
  };

  const lines = (sale?.lines ?? [])
    .filter((line) => line.warehouseId !== null)
    .map((line) => {
      const typed = (quantities[line.invoiceLineId] ?? '').trim();
      const qty = QTY.test(typed) ? new Decimal(typed) : null;
      const valid = qty === null ? typed === '' : qty.lte(line.available);
      return { line, typed, qty, valid };
    });
  const severalWarehouses = new Set(lines.map((entry) => entry.line.warehouseId)).size > 1;
  const chosen = lines.flatMap((entry) =>
    entry.qty !== null && entry.qty.gt(0) && entry.valid ? [{ ...entry, qty: entry.qty }] : [],
  );
  const allValid = lines.every((entry) => entry.valid);
  const total = chosen.reduce(
    (sum, entry) =>
      sum.plus(
        entry.qty.gte(entry.line.qty)
          ? new Decimal(entry.line.total)
          : new Decimal(entry.line.total)
              .times(entry.qty)
              .div(entry.line.qty)
              .toDecimalPlaces(0, Decimal.ROUND_HALF_UP),
      ),
    new Decimal(0),
  );

  const submit = async () => {
    setChecked(true);
    if (!sale || chosen.length === 0 || !allValid || reason.trim() === '') return;
    setProblem(null);
    try {
      const made = await create.mutateAsync({
        key: key.current,
        body: {
          invoiceId: sale.invoiceId,
          reason: reason.trim(),
          lines: chosen.map((entry) => ({
            invoiceLineId: entry.line.invoiceLineId,
            qty: entry.qty.toFixed(),
            keeperError: errors[entry.line.invoiceLineId] === true,
          })),
        },
      });
      toast.show({ message: t(`${K}.created`) });
      router.replace(`/customer-returns/${made.id}`);
    } catch (error) {
      setProblem(problemFrom(error));
    }
  };

  return (
    <Page edges={[]}>
      <StoreHeader title={t(`${K}.create`)} onBack={() => router.back()} />
      <ScrollView
        style={styles.fill}
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
      >
        <Text style={type.secondary}>{t(`${K}.saleNumber`)}</Text>
        <View style={styles.searchRow}>
          <SearchField
            value={text}
            onChangeText={setText}
            onSubmitEditing={search}
            placeholder={t(`${K}.saleNumberHint`)}
            accessibilityLabel={t(`${K}.saleNumber`)}
            autoFocus
            style={styles.fill}
          />
          <PillButton
            title={t(`${K}.find`)}
            variant="soft"
            icon={<Search size={18} strokeWidth={2.2} color={colors.primary} />}
            loading={found.isFetching}
            onPress={search}
          />
        </View>
        {number !== null && found.error ? <ProblemText problem={problemFrom(found.error)} /> : null}
        {sale ? (
          <>
            <View style={styles.card}>
              <Text style={type.rowStrong}>{sale.customerName}</Text>
              <Text style={[type.secondary, tabular]}>
                {[sale.orderNumber ?? sale.number, sale.saleDate, `${formatMnt(sale.total)}₮`].join(
                  ' · ',
                )}
              </Text>
              <Text style={[type.secondary, tabular]}>
                {`${t(`${K}.deadline`)}: ${sale.deadline}`}
              </Text>
            </View>
            {sale.block !== null ? (
              <Notice tone="warn">{t(`${K}.block.${sale.block}`)}</Notice>
            ) : (
              <>
                <Text style={type.secondary}>{t(`${K}.saleLines`)}</Text>
                <View style={styles.group}>
                  {lines.map(({ line, typed, qty, valid }, index) => (
                    <View key={line.invoiceLineId}>
                      {index > 0 ? <Separator /> : null}
                      <View style={styles.line}>
                        <Text style={type.rowStrong} numberOfLines={2}>
                          {line.productName}
                        </Text>
                        <Text style={[type.secondary, tabular]}>
                          {[
                            ...(severalWarehouses && line.warehouseName
                              ? [line.warehouseName]
                              : []),
                            `${t(`${K}.sold`)}: ${formatQty(line.qty)} ${line.uomName}`,
                            ...(line.factor === '1'
                              ? []
                              : [
                                  t(`${K}.soldAs`, {
                                    qty: formatQty(line.soldQty),
                                    unit: line.soldUomName,
                                    factor: formatQty(line.factor),
                                  }),
                                ]),
                            `${t(`${K}.available`)}: ${formatQty(line.available)} ${line.uomName}`,
                            `${formatMnt(line.unitPrice)}₮`,
                          ].join(' · ')}
                        </Text>
                        <View style={styles.lineInputs}>
                          <TextInput
                            value={typed}
                            onChangeText={(value) =>
                              setQuantities({ ...quantities, [line.invoiceLineId]: value })
                            }
                            keyboardType="decimal-pad"
                            selectTextOnFocus
                            editable={new Decimal(line.available).gt(0)}
                            placeholder={t(`${K}.qtyToReturn`)}
                            placeholderTextColor={colors.placeholder}
                            accessibilityLabel={`${t(`${K}.qtyToReturn`)}: ${line.productName}`}
                            style={[type.row, tabular, styles.qty, !valid && styles.invalid]}
                          />
                          <View style={styles.toggle}>
                            <Text style={type.secondary}>{t(`${K}.keeperError`)}</Text>
                            <Toggle
                              value={errors[line.invoiceLineId] === true}
                              onChange={(value) =>
                                qty !== null && qty.gt(0)
                                  ? setErrors({ ...errors, [line.invoiceLineId]: value })
                                  : undefined
                              }
                              label={`${t(`${K}.keeperError`)}: ${line.productName}`}
                            />
                          </View>
                        </View>
                      </View>
                    </View>
                  ))}
                </View>
                <Text style={type.secondary}>{t(`${K}.keeperErrorHint`)}</Text>
                {checked && (chosen.length === 0 || !allValid) ? (
                  <Text style={styles.bad}>
                    {t(allValid ? `${K}.nothingChosen` : `${K}.tooMany`)}
                  </Text>
                ) : null}
                <Text style={[type.rowStrong, tabular]}>
                  {`${t(`${K}.amount`)}: ${formatMnt(total.toFixed(2))}₮`}
                </Text>
                <Text style={type.secondary}>{t(`${K}.reason`)}</Text>
                <TextInput
                  value={reason}
                  onChangeText={setReason}
                  maxLength={500}
                  multiline
                  accessibilityLabel={t(`${K}.reason`)}
                  style={[
                    type.row,
                    styles.reason,
                    checked && reason.trim() === '' && styles.invalid,
                  ]}
                />
                <Text style={type.secondary}>{t(`${K}.saveHint`)}</Text>
                <ProblemText problem={problem} />
              </>
            )}
          </>
        ) : null}
      </ScrollView>
      {sale && sale.block === null ? (
        <FooterBar>
          <PillButton
            title={t('common.save')}
            style={styles.fill}
            loading={create.isPending}
            onPress={() => void submit()}
          />
        </FooterBar>
      ) : null}
    </Page>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  body: { padding: spacing.lg, gap: spacing.sm },
  searchRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  card: {
    padding: spacing.lg,
    gap: spacing.xs,
    borderRadius: radii.card,
    backgroundColor: colors.card,
  },
  group: { borderRadius: radii.card, backgroundColor: colors.card, overflow: 'hidden' },
  line: { padding: spacing.lg, gap: spacing.xs },
  lineInputs: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginTop: spacing.xs,
  },
  qty: {
    width: 120,
    minHeight: 48,
    paddingHorizontal: spacing.md,
    borderRadius: radii.card,
    backgroundColor: colors.fill,
    color: colors.foreground,
    textAlign: 'right',
  },
  toggle: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'flex-end',
    gap: spacing.sm,
  },
  reason: {
    minHeight: 72,
    padding: spacing.lg,
    borderRadius: radii.card,
    backgroundColor: colors.card,
    color: colors.foreground,
    textAlignVertical: 'top',
  },
  invalid: { borderWidth: 1, borderColor: colors.destructive },
  bad: { ...type.secondary, color: colors.destructive },
});
