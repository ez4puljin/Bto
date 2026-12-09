import { CONVERSION_LIMITS } from '@tugeel/shared/pos';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { Clock, Plus, Repeat, Trash2, X } from 'lucide-react-native';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import {
  type ConversionDetail,
  type ConversionInput,
  useConversion,
  useConversionWrites,
} from '../../../src/api/conversions';
import { type AppProblem, problemFrom } from '../../../src/api/problem';
import {
  amountOf,
  changeOf,
  type DraftGroup,
  draftProblem,
  groupNumbers,
  groupsBody,
  typedQty,
  validQty,
} from '../../../src/conversions/draft';
import { type PickedProduct, ProductSheet } from '../../../src/conversions/product-sheet';
import { CONVERSION_TONE } from '../../../src/conversions/tones';
import { shortDate, ubDate, ubTime } from '../../../src/dates/dates';
import { formatMnt, formatQty } from '../../../src/format/format';
import { colors, radii, spacing, tabular, TOUCH, type } from '../../../src/theme/tokens';
import { PillButton } from '../../../src/ui/controls';
import { ProblemText } from '../../../src/ui/kit';
import { Page } from '../../../src/ui/layout';
import { ActionSheet } from '../../../src/ui/sheet';
import { Card, FooterBar, Notice, Pill } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text, TextInput } from '../../../src/ui/text';
import { useToast } from '../../../src/ui/toast';

const draftOf = (detail: ConversionDetail): DraftGroup[] =>
  detail.groups.map((group) => ({
    key: group.id,
    productIds: group.productIds,
    outputs: group.outputs.map((output) => ({
      productId: output.productId,
      name: output.name,
      unitName: output.unitName,
      price: output.price,
      qty: output.qty,
    })),
  }));

const newKey = () => `cvs-${Date.now()}-${Math.random().toString(36).slice(2)}`;

/**
 * One conversion order (ADR-0309) on the phone: the goods it ordered with what the warehouse
 * changed, what each was turned into (several goods may make one product, a good may stay as it
 * is), the balance at the hall's prices, and «Хөрвүүлэлт батлах» once the goods are in the hall.
 */
export default function ConversionScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const params = useLocalSearchParams<{ id: string }>();
  const id = Number.parseInt(params.id, 10);
  const entry = useConversion(Number.isInteger(id) && id > 0 ? id : null);
  const detail = entry.data;
  return (
    <Page edges={[]}>
      <StoreHeader
        title={t('pos.conversions.detailTitle', { id: params.id })}
        subtitle={detail?.warehouseName ?? null}
        onBack={() => router.back()}
      />
      {detail ? (
        // A saved or posted order comes back with a new `updatedAt`: the draft starts from it.
        <ConversionBody
          key={detail.updatedAt}
          detail={detail}
          refreshing={entry.isRefetching}
          onRefresh={() => void entry.refetch()}
        />
      ) : entry.error ? (
        <View style={styles.body}>
          <ProblemText problem={problemFrom(entry.error)} />
          <PillButton
            title={t('common.retry')}
            variant="soft"
            onPress={() => void entry.refetch()}
          />
        </View>
      ) : (
        <ActivityIndicator style={styles.loading} color={colors.primary} />
      )}
    </Page>
  );
}

function ConversionBody(props: {
  detail: ConversionDetail;
  refreshing: boolean;
  onRefresh: () => void;
}) {
  const { detail } = props;
  const { t } = useTranslation();
  const toast = useToast();
  const { saveGroups, step } = useConversionWrites();
  const open = detail.status === 'OPEN';
  const [groups, setGroups] = useState<DraftGroup[]>(() => draftOf(detail));
  const [dirty, setDirty] = useState(false);
  const [problem, setProblem] = useState<AppProblem | null>(null);
  const [asking, setAsking] = useState<'post' | 'cancel' | null>(null);
  /** The conversion a good or a product is being added to. */
  const [addingFrom, setAddingFrom] = useState<number | null>(null);
  const [addingInto, setAddingInto] = useState<number | null>(null);
  const nextKey = useRef(-1);
  const stepKey = useRef(newKey());

  const inputs = new Map(detail.inputs.map((input) => [input.productId, input]));
  const numbers = groupNumbers(groups);
  const free = detail.inputs.filter((input) => !numbers.has(input.productId));
  const change = (update: (current: DraftGroup[]) => DraftGroup[]) => {
    setGroups(update);
    setDirty(true);
    setProblem(null);
  };
  const patch = (key: number, update: (group: DraftGroup) => DraftGroup) =>
    change((current) => current.map((group) => (group.key === key ? update(group) : group)));
  const newGroup = (productIds: number[]) => {
    const key = nextKey.current;
    nextKey.current -= 1;
    change((current) => [...current, { key, productIds, outputs: [] }]);
  };
  const flaw = draftProblem(groups);

  const save = async () => {
    setProblem(null);
    try {
      await saveGroups.mutateAsync({ id: detail.id, body: groupsBody(groups) });
      setDirty(false);
      toast.show({ message: t('pos.conversions.saved') });
    } catch (error) {
      setProblem(problemFrom(error));
    }
  };
  const confirm = async (which: 'post' | 'cancel') => {
    setAsking(null);
    setProblem(null);
    try {
      const done = await step.mutateAsync({ id: detail.id, step: which, key: stepKey.current });
      toast.show({
        message:
          which === 'post'
            ? t('pos.conversions.posted', { number: done.number ?? '' })
            : t('pos.conversions.cancelled'),
      });
    } catch (error) {
      stepKey.current = newKey();
      setProblem(problemFrom(error));
    }
  };
  const addOutput = (product: PickedProduct) => {
    const key = addingInto;
    setAddingInto(null);
    if (key === null) return;
    patch(key, (group) =>
      group.outputs.some((output) => output.productId === product.productId) ||
      group.outputs.length >= CONVERSION_LIMITS.maxOutputs
        ? group
        : {
            ...group,
            outputs: [
              ...group.outputs,
              {
                productId: product.productId,
                name: product.name,
                unitName: product.unitName,
                price: null,
                qty: '',
              },
            ],
          },
    );
  };

  const facts = [
    [detail.orderNumber, detail.stageName].filter(Boolean).join(' · '),
    [detail.createdByName, `${shortDate(ubDate(detail.createdAt))} ${ubTime(detail.createdAt)}`]
      .filter(Boolean)
      .join(' · '),
    detail.number ? [detail.number, detail.postedByName].filter(Boolean).join(' · ') : null,
    detail.note,
  ].filter((line): line is string => Boolean(line));

  return (
    <>
      <ScrollView
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          dirty ? undefined : (
            <RefreshControl refreshing={props.refreshing} onRefresh={props.onRefresh} />
          )
        }
      >
        <Card style={styles.facts}>
          <View style={styles.head}>
            <Text style={[type.rowStrong, styles.grow]} numberOfLines={1}>
              {detail.warehouseName}
            </Text>
            <Pill
              label={t(`pos.conversions.statuses.${detail.status}`)}
              tone={CONVERSION_TONE[detail.status]}
            />
          </View>
          {facts.map((line) => (
            <Text key={line} style={[type.secondary, tabular]}>
              {line}
            </Text>
          ))}
        </Card>
        {open && !detail.arrived ? (
          <Notice icon={Clock} tone="warn">
            {t('pos.conversions.notArrived', { stage: detail.stageName ?? '' })}
          </Notice>
        ) : null}

        <Text style={type.sectionHeader}>
          {t('pos.conversions.orderedGoods', { count: detail.inputs.length })}
        </Text>
        {detail.inputs.map((input) => (
          <InputCard
            key={input.productId}
            input={input}
            groupNo={numbers.get(input.productId) ?? null}
            onConvert={open ? () => newGroup([input.productId]) : null}
          />
        ))}

        <Text style={type.sectionHeader}>{t('pos.conversions.groupsTitle')}</Text>
        {groups.length === 0 ? (
          <Text style={type.secondary}>{t('pos.conversions.noGroups')}</Text>
        ) : null}
        {groups.map((group, index) => (
          <Card key={group.key} style={styles.group}>
            <View style={styles.head}>
              <Text style={[type.rowStrong, styles.grow]}>
                {t('pos.conversions.groupNo', { no: index + 1 })}
              </Text>
              {open ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t('pos.conversions.removeGroup')}
                  hitSlop={4}
                  onPress={() =>
                    change((current) => current.filter((one) => one.key !== group.key))
                  }
                  style={styles.icon}
                >
                  <Trash2 size={20} strokeWidth={2} color={colors.destructive} />
                </Pressable>
              ) : null}
            </View>
            <Text style={type.label}>{t('pos.conversions.from')}</Text>
            {group.productIds.map((productId) => {
              const input = inputs.get(productId);
              return (
                <View key={productId} style={styles.row}>
                  <View style={styles.grow}>
                    <Text style={type.row} numberOfLines={2}>
                      {input?.name ?? String(productId)}
                    </Text>
                    {input ? (
                      <Text style={[type.secondary, tabular]}>
                        {`${formatQty(input.postedQty ?? input.qty)} ${input.unitName}`}
                      </Text>
                    ) : null}
                  </View>
                  {open ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={t('pos.conversions.removeFrom', {
                        name: input?.name ?? '',
                      })}
                      hitSlop={4}
                      onPress={() =>
                        patch(group.key, (one) => ({
                          ...one,
                          productIds: one.productIds.filter((entry) => entry !== productId),
                        }))
                      }
                      style={styles.icon}
                    >
                      <X size={18} strokeWidth={2.4} color={colors.muted} />
                    </Pressable>
                  ) : null}
                </View>
              );
            })}
            {open && free.length > 0 ? (
              <PillButton
                title={t('mobile.conversions.addFrom')}
                variant="soft"
                height={40}
                onPress={() => setAddingFrom(group.key)}
              />
            ) : null}
            <Text style={type.label}>{t('pos.conversions.into')}</Text>
            {group.outputs.map((output) => {
              const total = amountOf(output.qty, output.price);
              return (
                <View key={output.productId} style={styles.row}>
                  <View style={styles.grow}>
                    <Text style={type.row} numberOfLines={2}>
                      {output.name}
                    </Text>
                    <Text style={[type.secondary, tabular]}>
                      {[output.unitName, total === null ? null : `${formatMnt(total)}₮`]
                        .filter(Boolean)
                        .join(' · ')}
                    </Text>
                  </View>
                  {open ? (
                    <>
                      <TextInput
                        value={output.qty}
                        onChangeText={(text) =>
                          patch(group.key, (one) => ({
                            ...one,
                            outputs: one.outputs.map((entry) =>
                              entry.productId === output.productId
                                ? { ...entry, qty: typedQty(text) }
                                : entry,
                            ),
                          }))
                        }
                        keyboardType="decimal-pad"
                        maxLength={15}
                        selectTextOnFocus
                        placeholder={t('pos.conversions.fields.qty')}
                        placeholderTextColor={colors.placeholder}
                        accessibilityLabel={`${output.name}: ${t('pos.conversions.fields.qty')}`}
                        style={[
                          type.rowStrong,
                          tabular,
                          styles.qty,
                          output.qty !== '' && !validQty(output.qty) && styles.qtyBad,
                        ]}
                      />
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={`${t('pos.conversions.removeLine')}: ${output.name}`}
                        hitSlop={4}
                        onPress={() =>
                          patch(group.key, (one) => ({
                            ...one,
                            outputs: one.outputs.filter(
                              (entry) => entry.productId !== output.productId,
                            ),
                          }))
                        }
                        style={styles.icon}
                      >
                        <X size={18} strokeWidth={2.4} color={colors.muted} />
                      </Pressable>
                    </>
                  ) : (
                    <Text style={[type.rowStrong, tabular]}>{formatQty(output.qty)}</Text>
                  )}
                </View>
              );
            })}
            {open ? (
              <PillButton
                title={t('mobile.conversions.addInto')}
                variant="soft"
                height={40}
                icon={<Plus size={16} strokeWidth={2.4} color={colors.link} />}
                onPress={() => setAddingInto(group.key)}
              />
            ) : null}
          </Card>
        ))}
        {open ? (
          <PillButton
            title={t('pos.conversions.addGroup')}
            variant="white"
            icon={<Repeat size={18} strokeWidth={2.2} color={colors.link} />}
            disabled={groups.length >= CONVERSION_LIMITS.maxGroups}
            onPress={() => newGroup([])}
          />
        ) : null}

        <Text style={type.sectionHeader}>{t('pos.conversions.balance.title')}</Text>
        <Card style={styles.balance}>
          {(['ordered', 'converted', 'produced', 'difference'] as const).map((field) => (
            <View key={field} style={styles.head}>
              <Text style={[type.row, styles.grow]}>{t(`pos.conversions.balance.${field}`)}</Text>
              <Text
                style={[type.rowStrong, tabular]}
              >{`${formatMnt(detail.balance[field])}₮`}</Text>
            </View>
          ))}
          <Text style={type.secondary}>
            {t(dirty ? 'pos.conversions.balance.afterSave' : 'pos.conversions.balance.hint')}
          </Text>
        </Card>
        {flaw && dirty ? (
          <Text style={[type.secondary, styles.bad]}>{t(`mobile.conversions.flaws.${flaw}`)}</Text>
        ) : null}
        <ProblemText problem={problem} />
        {open ? (
          <PillButton
            title={t('pos.conversions.cancel')}
            variant="destructive"
            height={44}
            disabled={step.isPending}
            onPress={() => setAsking('cancel')}
          />
        ) : null}
      </ScrollView>
      {open ? (
        <FooterBar>
          {dirty ? (
            <PillButton
              title={t('common.save')}
              style={styles.grow}
              disabled={flaw !== null}
              loading={saveGroups.isPending}
              onPress={() => void save()}
            />
          ) : (
            <PillButton
              title={t('pos.conversions.post')}
              style={styles.grow}
              disabled={!detail.arrived || groups.length === 0}
              loading={step.isPending}
              onPress={() => setAsking('post')}
            />
          )}
        </FooterBar>
      ) : null}

      <ProductSheet
        visible={addingInto !== null}
        title={t('pos.conversions.into')}
        onClose={() => setAddingInto(null)}
        onPick={addOutput}
      />
      <ActionSheet
        visible={addingFrom !== null}
        title={t('pos.conversions.from')}
        actions={free.map((input) => ({
          label: `${input.name} · ${formatQty(input.qty)} ${input.unitName}`,
          onPress: () => {
            const key = addingFrom;
            setAddingFrom(null);
            if (key !== null) {
              patch(key, (one) => ({ ...one, productIds: [...one.productIds, input.productId] }));
            }
          },
        }))}
        cancelLabel={t('common.cancel')}
        onCancel={() => setAddingFrom(null)}
      />
      <ActionSheet
        visible={asking === 'post'}
        title={t('pos.conversions.postTitle')}
        message={t('pos.conversions.postHint', {
          warehouse: detail.warehouseName,
          difference: `${formatMnt(detail.balance.difference)}₮`,
        })}
        actions={[{ label: t('pos.conversions.post'), onPress: () => void confirm('post') }]}
        cancelLabel={t('common.cancel')}
        onCancel={() => setAsking(null)}
      />
      <ActionSheet
        visible={asking === 'cancel'}
        title={t('pos.conversions.cancelTitle')}
        message={t('pos.conversions.cancelHint')}
        actions={[
          {
            label: t('pos.conversions.cancel'),
            destructive: true,
            onPress: () => void confirm('cancel'),
          },
        ]}
        cancelLabel={t('common.cancel')}
        onCancel={() => setAsking(null)}
      />
    </>
  );
}

function InputCard(props: {
  input: ConversionInput;
  groupNo: number | null;
  onConvert: (() => void) | null;
}) {
  const { input } = props;
  const { t } = useTranslation();
  const qty = input.postedQty ?? input.qty;
  const change = changeOf(input.orderedQty, qty);
  const total = amountOf(qty, input.price);
  return (
    <Card style={styles.input}>
      <View style={styles.grow}>
        <Text style={type.rowStrong} numberOfLines={2}>
          {input.name}
        </Text>
        <Text style={[type.secondary, tabular]}>
          {[`${formatQty(qty)} ${input.unitName}`, total === null ? null : `${formatMnt(total)}₮`]
            .filter(Boolean)
            .join(' · ')}
        </Text>
        {change ? (
          <Text style={[type.secondary, tabular, styles.changed]}>
            {change.kind === 'added'
              ? t('pos.conversions.added')
              : t(`pos.conversions.${change.kind}`, {
                  qty: `${formatQty(change.by)} ${input.unitName}`,
                })}
          </Text>
        ) : null}
      </View>
      {props.groupNo !== null ? (
        <Pill label={t('pos.conversions.groupNo', { no: props.groupNo })} tone="info" />
      ) : props.onConvert ? (
        <PillButton
          title={t('pos.conversions.convert')}
          variant="soft"
          height={40}
          onPress={props.onConvert}
        />
      ) : (
        <Pill label={t('pos.conversions.notConverted')} tone="neutral" />
      )}
    </Card>
  );
}

const styles = StyleSheet.create({
  body: { padding: spacing.lg, gap: spacing.md, flexGrow: 1 },
  loading: { marginTop: spacing.xl },
  grow: { flex: 1, minWidth: 0 },
  facts: { gap: spacing.xs },
  head: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  input: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  changed: { color: colors.warning },
  group: { gap: spacing.sm },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: TOUCH },
  icon: { width: TOUCH, height: TOUCH, alignItems: 'center', justifyContent: 'center' },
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
  balance: { gap: spacing.sm },
  bad: { color: colors.destructive },
});
