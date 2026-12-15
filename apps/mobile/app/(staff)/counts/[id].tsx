import * as Crypto from 'expo-crypto';
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import {
  CircleCheck,
  ClipboardCheck,
  CloudOff,
  Package,
  Plus,
  ScanLine,
  Send,
  TriangleAlert,
  Video,
} from 'lucide-react-native';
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
  type RecountProduct,
  type StockCountEntry,
  useCountMutations,
  useCountProductInfo,
  useCountUnits,
  useMyCount,
} from '../../../src/api/counts';
import { useProductSearch } from '../../../src/api/expiry';
import { type AppProblem, problemFrom } from '../../../src/api/problem';
import { useBarcodeLookup } from '../../../src/api/transfers';
import { findByCode, productOf, searchCatalogue } from '../../../src/counts/catalogue';
import { useCountQueue } from '../../../src/counts/count-queue';
import { type PendingCount, pendingOf } from '../../../src/counts/pending';
import { ClipCamera } from '../../../src/counts/clip-camera';
import { baseQtyOf, CLIP, isPack, sameQty, totalAfter } from '../../../src/counts/rules';
import { ubTime } from '../../../src/dates/dates';
import { useLeaveGuard } from '../../../src/expiry/leave-guard';
import { unreachable } from '../../../src/later/queue';
import { HeaderSearch } from '../../../src/expiry/parts';
import { cleanQty, createTurns, isAwaitingRows } from '../../../src/expiry/rules';
import { formatCount, formatQty } from '../../../src/format/format';
import { useSignedIn } from '../../../src/state/session';
import { useDebounced } from '../../../src/state/use-debounced';
import { colors, radii, spacing, tabular, type } from '../../../src/theme/tokens';
import { ScanSheet } from '../../../src/transfers/scan-sheet';
import { PillButton, Segmented } from '../../../src/ui/controls';
import { TextField } from '../../../src/ui/field';
import { Group, Row } from '../../../src/ui/grouped';
import { EmptyState, ProblemText, useProblemText } from '../../../src/ui/kit';
import { Page, SectionHeader } from '../../../src/ui/layout';
import { ActionSheet } from '../../../src/ui/sheet';
import { Card, FooterBar, Notice, Pill } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text } from '../../../src/ui/text';
import { useToast } from '../../../src/ui/toast';

interface Chosen {
  /** Null: a code the phone's list did not know, read without the server (ADR-0366). */
  id: number | null;
  sku: string;
  name: string;
  /** The unit the barcode was of (a box's barcode counts in boxes); null picks the base unit. */
  unitId: number | null;
  scanned: boolean;
  /** The barcode read, sent with the number: a product nobody had counted needs it (ADR-0281). */
  code: string | null;
}

/** What the last number did, shown until the next one: the scanner's hint and the list's banner. */
interface Last {
  name: string;
  qty: string;
  unit: string;
  /** Set when the count shows the stock and the two differ. */
  mismatch: { counted: string; expected: string } | null;
  /** Kept on the phone: it goes to the server by itself later (ADR-0366). */
  kept: boolean;
}

/** A unit as the screen needs it, from the server or the phone's list. */
interface CountUnit {
  id: number;
  uomName: string;
  factorToBase: string;
  isBase: boolean;
  fractional: boolean;
}

/** The single unit of a code the phone did not know: the number counts what was read. */
const SCANNED_UNIT_ID = -1;

/**
 * Counting one count (ADR-0176 #4). «Тоолж эхлэх» opens this person's session; then a scan or a
 * search picks a product and its number is typed at once, in pieces or by the box. A product read
 * again adds to its number, and every number typed stays its own row of the history, where an
 * unsent one can be taken back. «Илгээх» adds the session to the count window, and it must be
 * pressed even when nothing was counted: leaving before it reminds. The three states of the screen
 * (not begun, a product chosen, the history) share the cards, the bar under the page and one
 * button height. Without the server (ADR-0366) a scan is found in the product list kept on the
 * phone (an unknown code is kept by its digits), and every number waits on the phone and goes by
 * itself once the server answers; the history shows those as not sent yet.
 */
export default function CountScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const navigation = useNavigation();
  const toast = useToast();
  const params = useLocalSearchParams<{ id: string }>();
  const id = Number.parseInt(params.id, 10);
  const mine = useMyCount(id);
  const { start, send, add, takeBack } = useCountMutations(id);
  const lookup = useBarcodeLookup();
  const { offline } = useSignedIn();
  const problemText = useProblemText();
  const later = useCountQueue();
  const { catalogue, ensureCatalogue, forgetStarted } = later;
  const pendingHere = useMemo(() => pendingOf(later.pending, id), [later.pending, id]);
  const waitingHere = pendingHere.filter((entry) => entry.status === 'waiting').length;

  const [scanning, setScanning] = useState(false);
  const [looking, setLooking] = useState(false);
  const [turns] = useState(createTurns);
  const [text, setText] = useState('');
  const q = useDebounced(text.trim(), 350);
  const [product, setProduct] = useState<Chosen | null>(null);
  const [qty, setQty] = useState('');
  const [key, setKey] = useState(() => Crypto.randomUUID());
  const [problem, setProblem] = useState<AppProblem | null>(null);
  const [last, setLast] = useState<Last | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [taking, setTaking] = useState<StockCountEntry | null>(null);
  const [dropping, setDropping] = useState<PendingCount | null>(null);
  // The clip of the chosen product, when the count takes videos (ADR-0282).
  const [clip, setClip] = useState<string | null>(null);
  const [filming, setFilming] = useState(false);

  const count = mine.data?.count ?? null;
  const open = mine.data?.status === 'COUNTING';
  // Begun on the phone without the server: its session opens when its numbers go (ADR-0366).
  const startedHere = open && later.startedHere.has(id);
  const counting = mine.data?.session != null || startedHere;
  const noServer = offline || mine.fromPhone;
  const withVideo = count?.requireVideo === true;
  const entries = mine.data?.entries ?? [];
  const recount = mine.data?.recount ?? [];
  const guard = useLeaveGuard(counting);

  // The product list for counting without the server: downloaded while there is one.
  useEffect(() => {
    if (counting) ensureCatalogue();
  }, [counting, ensureCatalogue]);
  // The server holds the session again and nothing waits here: the phone's mark goes.
  useEffect(() => {
    if (mine.fromPhone || !mine.data) return;
    if (mine.data.session != null || pendingHere.length === 0) forgetStarted(id);
  }, [mine.fromPhone, mine.data, pendingHere.length, forgetStarted, id]);

  const results = useProductSearch(counting && !product && !offline ? q : '');
  // Without the server the search runs over the phone's list.
  const listFound = useMemo(
    () =>
      counting && !product && q !== '' && (offline || results.isError) && catalogue
        ? searchCatalogue(catalogue, q).map((item) => ({
            id: item.id,
            sku: item.sku,
            name: item.name,
            baseUnit: { uomName: item.units.find((unit) => unit.isBase)?.uomName ?? '' },
          }))
        : null,
    [counting, product, q, offline, results.isError, catalogue],
  );
  const found = listFound ?? results.data ?? [];
  const units = useCountUnits(offline ? null : (product?.id ?? null));
  const info = useCountProductInfo(id, offline ? null : (product?.id ?? null));
  const listed = product?.id != null && catalogue ? productOf(catalogue, product.id) : null;
  const unitList: CountUnit[] | null =
    product !== null && product.id === null
      ? [
          {
            id: SCANNED_UNIT_ID,
            uomName: t('mobile.counts.offline.scannedUnit'),
            factorToBase: '1',
            isBase: true,
            fractional: false,
          },
        ]
      : (units.data ?? listed?.units ?? null);
  const unitsWaiting = unitList === null && units.isPending && !offline;
  const unit =
    unitList?.find((entry) => entry.id === product?.unitId) ??
    unitList?.find((entry) => entry.isBase) ??
    null;
  const typedBase = unit ? baseQtyOf(qty, unit.factorToBase) : null;
  const base = unitList?.find((entry) => entry.isBase)?.uomName ?? '';

  const choose = (next: Chosen) => {
    turns.take();
    setLooking(false);
    setProduct(next);
    setQty('');
    setProblem(null);
    setText('');
    setKey(Crypto.randomUUID());
    setClip(null);
    // The clip comes first: the product is filmed, then its number is typed.
    setFilming(withVideo);
  };

  /** A code read without the server: the phone's list, else kept by its digits (ADR-0366). */
  const chooseHere = (code: string) => {
    const hit = catalogue ? findByCode(catalogue, code) : null;
    choose(
      hit
        ? {
            id: hit.product.id,
            sku: hit.product.sku,
            name: hit.product.name,
            unitId: hit.unit.id,
            scanned: true,
            code,
          }
        : { id: null, sku: code, name: code, unitId: null, scanned: true, code },
    );
  };

  const onCode = async (code: string) => {
    if (offline) {
      setScanning(false);
      setProblem(null);
      chooseHere(code);
      return;
    }
    const turn = turns.take();
    setScanning(false);
    setProblem(null);
    setLooking(true);
    try {
      const hit = await lookup(code);
      if (!turns.isLatest(turn)) return;
      if (hit) {
        choose({
          id: hit.product.id,
          sku: hit.product.sku,
          name: hit.product.name,
          unitId: hit.unit.id,
          scanned: true,
          code,
        });
      } else {
        toast.show({ message: t('mobile.counts.unknownBarcode') });
      }
    } catch (error) {
      if (!turns.isLatest(turn)) return;
      const failed = problemFrom(error);
      if (unreachable(failed)) {
        setLooking(false);
        chooseHere(code);
      } else {
        setProblem(failed);
      }
    } finally {
      if (turns.isLatest(turn)) setLooking(false);
    }
  };

  /** After a number is in (on the server or on the phone): ready for the next product. */
  const next = (scanned: boolean) => {
    setProduct(null);
    setQty('');
    setClip(null);
    setKey(Crypto.randomUUID());
    // Whoever scanned goes on scanning; a search goes back to the search.
    if (scanned && navigation.isFocused()) setScanning(true);
  };

  /** The number waits on the phone and goes by itself once the server answers (ADR-0366). */
  const keepHere = async (chosen: Chosen, chosenUnit: CountUnit) => {
    await later.keep({
      key,
      countId: id,
      productId: chosen.id,
      unitId: chosen.id === null ? null : chosenUnit.id,
      code: chosen.code,
      qty,
      name: chosen.name,
      sku: chosen.sku,
      unitName: chosenUnit.uomName,
      videoUri: withVideo ? clip : null,
    });
    setLast({ name: chosen.name, qty, unit: chosenUnit.uomName, mismatch: null, kept: true });
    toast.show({ message: t('mobile.counts.offline.kept') });
    next(chosen.scanned);
  };

  const save = async () => {
    if (!product || !unit || typedBase === null || add.isPending) return;
    if (withVideo && clip === null) return;
    setProblem(null);
    if (offline || product.id === null) {
      await keepHere(product, unit);
      return;
    }
    try {
      const answer = await add.mutateAsync({
        key,
        productId: product.id,
        productUnitId: unit.id,
        qty,
        barcode: product.code,
        videoUri: withVideo ? clip : null,
      });
      const mismatch =
        answer.expectedQty !== null &&
        answer.countedQty !== null &&
        !sameQty(answer.expectedQty, answer.countedQty)
          ? { counted: answer.countedQty, expected: answer.expectedQty }
          : null;
      setLast({ name: product.name, qty, unit: unit.uomName, mismatch, kept: false });
      toast.show({
        message: mismatch ? t('mobile.counts.mismatch') : t('mobile.counts.added'),
      });
      next(product.scanned);
    } catch (error) {
      const failed = problemFrom(error);
      // No server: the same key goes later, so a request that did arrive is counted once.
      if (unreachable(failed)) await keepHere(product, unit);
      else setProblem(failed);
    }
  };

  const sendNow = async (thenLeave: boolean) => {
    setConfirming(false);
    setProblem(null);
    // The numbers waiting on the phone go first; «Илгээх» waits for them (ADR-0366).
    if (waitingHere > 0) {
      await later.sendNow();
      const left = pendingOf(later.pending, id).filter((one) => one.status === 'waiting');
      if (left.length > 0 || offline) {
        guard.stay();
        toast.show({ message: t('mobile.counts.offline.sendWaits', { n: waitingHere }) });
        return;
      }
    }
    try {
      await send.mutateAsync();
      setLast(null);
      setProduct(null);
      toast.show({ message: t('mobile.counts.sent') });
      if (thenLeave) guard.leave();
    } catch (error) {
      guard.stay();
      setProblem(problemFrom(error));
    }
  };

  const begin = async () => {
    setProblem(null);
    // Without the server the count begins on the phone; the session opens with its first number.
    if (offline) {
      later.startHere(id);
      return;
    }
    try {
      await start.mutateAsync();
    } catch (error) {
      const failed = problemFrom(error);
      if (unreachable(failed)) later.startHere(id);
      else setProblem(failed);
    }
  };

  const lastText = (entry: Last) =>
    entry.kept
      ? t('mobile.counts.offline.lastKept', {
          name: entry.name,
          qty: formatQty(entry.qty),
          unit: entry.unit,
        })
      : entry.mismatch
        ? t('mobile.counts.lastMismatch', {
            name: entry.name,
            counted: formatQty(entry.mismatch.counted),
            expected: formatQty(entry.mismatch.expected),
          })
        : t('mobile.counts.lastAdded', {
            name: entry.name,
            qty: formatQty(entry.qty),
            unit: entry.unit,
          });

  const header = (
    <StoreHeader
      title={count?.warehouseName ?? t('mobile.counts.title')}
      subtitle={count?.scopeLabel ?? null}
      onBack={() => router.back()}
    >
      {counting && !product ? (
        <HeaderSearch
          value={text}
          onChangeText={setText}
          placeholder={t('mobile.counts.search')}
          label={t('mobile.shop.searchLabel')}
          onScan={() => setScanning(true)}
          scanLabel={t('mobile.counts.scan')}
        />
      ) : null}
    </StoreHeader>
  );

  const sheets = (
    <>
      <ClipCamera
        visible={filming}
        title={product?.name ?? ''}
        onClip={(uri) => {
          setClip(uri);
          setFilming(false);
        }}
        onClose={() => setFilming(false)}
      />
      <ScanSheet
        visible={scanning}
        hint={last ? lastText(last) : t('mobile.counts.scanHint')}
        onCode={(code) => void onCode(code)}
        onClose={() => setScanning(false)}
      />
      <ActionSheet
        visible={confirming}
        title={t('mobile.counts.send.title')}
        message={
          entries.some((entry) => !entry.voided)
            ? t('mobile.counts.send.message')
            : t('mobile.counts.send.messageEmpty')
        }
        actions={[{ label: t('mobile.counts.send.confirm'), onPress: () => void sendNow(false) }]}
        cancelLabel={t('common.cancel')}
        onCancel={() => setConfirming(false)}
      />
      <ActionSheet
        visible={guard.asking}
        title={t('mobile.counts.leave.title')}
        message={t('mobile.counts.leave.message')}
        actions={[
          { label: t('mobile.counts.leave.send'), onPress: () => void sendNow(true) },
          { label: t('mobile.counts.leave.later'), onPress: guard.leave },
        ]}
        cancelLabel={t('mobile.counts.leave.stay')}
        onCancel={guard.stay}
      />
      <ActionSheet
        visible={dropping !== null}
        title={dropping?.name ?? ''}
        message={
          dropping
            ? t('mobile.counts.offline.dropMessage', {
                qty: formatQty(dropping.qty),
                unit: dropping.unitName,
              })
            : ''
        }
        actions={[
          {
            label: t('mobile.counts.takeBack.confirm'),
            destructive: true,
            onPress: () => {
              const entry = dropping;
              setDropping(null);
              if (!entry) return;
              void later.remove(entry.key).then((removed) => {
                if (removed) toast.show({ message: t('mobile.counts.takeBack.done') });
              });
            },
          },
        ]}
        cancelLabel={t('common.cancel')}
        onCancel={() => setDropping(null)}
      />
      <ActionSheet
        visible={taking !== null}
        title={taking?.name ?? ''}
        message={
          taking
            ? t('mobile.counts.takeBack.message', {
                qty: formatQty(taking.enteredQty),
                unit: taking.unitName,
              })
            : ''
        }
        actions={[
          {
            label: t('mobile.counts.takeBack.confirm'),
            destructive: true,
            onPress: () => {
              const entry = taking;
              setTaking(null);
              if (!entry) return;
              takeBack.mutate(entry.id, {
                onSuccess: () => toast.show({ message: t('mobile.counts.takeBack.done') }),
                onError: (error) => setProblem(problemFrom(error)),
              });
            },
          },
        ]}
        cancelLabel={t('common.cancel')}
        onCancel={() => setTaking(null)}
      />
    </>
  );

  if (!count) {
    return (
      <Page edges={[]}>
        {header}
        <View style={styles.body}>
          {mine.error ? (
            <>
              <ProblemText problem={problemFrom(mine.error)} />
              <PillButton
                title={t('common.retry')}
                variant="soft"
                onPress={() => void mine.refetch()}
              />
            </>
          ) : (
            <ActivityIndicator style={styles.loading} color={colors.primary} />
          )}
        </View>
      </Page>
    );
  }

  const about = (
    <Card style={styles.about}>
      <Text style={type.heading}>{count.warehouseName}</Text>
      <Text style={type.secondary}>{count.scopeLabel}</Text>
      {count.note ? <Text style={type.body}>{count.note}</Text> : null}
    </Card>
  );

  // Not counting: the count was closed, or this person has not begun (or has sent and may go on).
  if (!counting) {
    return (
      <Page edges={[]}>
        {header}
        <ScrollView style={styles.flex} contentContainerStyle={styles.body}>
          {about}
          {!open ? (
            <EmptyState title={t('mobile.counts.closed')} hint={t('mobile.counts.closedHint')} />
          ) : recount.length > 0 ? (
            <>
              <Notice icon={TriangleAlert} tone="warn">
                {t('mobile.counts.recount.notice')}
              </Notice>
              <RecountList rows={recount} />
            </>
          ) : count.mine === 'SENT' ? (
            <EmptyState
              icon={<ClipboardCheck size={44} strokeWidth={1.5} color={colors.success} />}
              title={t('mobile.counts.sentTitle')}
              hint={t('mobile.counts.sentHint')}
            />
          ) : (
            <Notice tone="info">{t('mobile.counts.startHint')}</Notice>
          )}
        </ScrollView>
        {open ? (
          <FooterBar column>
            <ProblemText problem={problem} style={styles.flat} />
            <PillButton
              title={
                count.mine === 'SENT' ? t('mobile.counts.startAgain') : t('mobile.counts.start')
              }
              variant={count.mine === 'SENT' ? 'soft' : 'primary'}
              loading={start.isPending}
              onPress={() => void begin()}
            />
          </FooterBar>
        ) : null}
        {sheets}
      </Page>
    );
  }

  if (product) {
    const shown = info.data;
    // A product nobody had counted is counted only by its barcode (ADR-0281).
    const needsScan = shown?.recount === true && !product.scanned;
    const total =
      shown && shown.countedQty !== null ? totalAfter(shown.countedQty, typedBase) : null;
    const differs =
      shown && shown.expectedQty !== null && total !== null && typedBase !== null
        ? !sameQty(shown.expectedQty, total)
        : false;
    const hint = [
      unit && isPack(unit) && typedBase !== null
        ? t('mobile.counts.inBase', { qty: formatQty(typedBase), unit: base })
        : null,
      total !== null && typedBase !== null
        ? t('mobile.counts.totalAfter', { qty: formatQty(total), unit: base })
        : null,
    ]
      .filter((part): part is string => part !== null)
      .join(' · ');
    return (
      <Page edges={[]}>
        {header}
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
          style={styles.flex}
        >
          <ScrollView
            style={styles.flex}
            contentContainerStyle={styles.body}
            keyboardShouldPersistTaps="handled"
          >
            <Card style={styles.product}>
              <View style={styles.productHead}>
                <View style={styles.thumb}>
                  <Package size={24} strokeWidth={1.5} color={colors.input} />
                </View>
                <View style={styles.grow}>
                  <Text style={type.rowStrong} numberOfLines={3}>
                    {product.name}
                  </Text>
                  <Text style={type.secondary} numberOfLines={1}>
                    {product.sku}
                  </Text>
                </View>
                <PillButton
                  title={t('mobile.counts.change')}
                  variant="soft"
                  height={36}
                  style={styles.change}
                  onPress={() => setProduct(null)}
                />
              </View>
              {shown ? (
                <View style={styles.facts}>
                  <Fact label={t('mobile.counts.myQty')} value={formatQty(shown.myQty)} />
                  {shown.countedQty !== null ? (
                    <Fact label={t('mobile.counts.counted')} value={formatQty(shown.countedQty)} />
                  ) : null}
                  {shown.expectedQty !== null ? (
                    <Fact label={t('mobile.counts.stock')} value={formatQty(shown.expectedQty)} />
                  ) : null}
                </View>
              ) : null}
              <View style={styles.rule} />
              {needsScan ? (
                <View accessibilityRole="alert">
                  <Notice icon={ScanLine} tone="warn">
                    {t('mobile.counts.recount.scanOnly')}
                  </Notice>
                </View>
              ) : withVideo && clip === null ? (
                <Notice icon={Video} tone="info">
                  {t('mobile.counts.clip.needed', { min: CLIP.minSeconds, max: CLIP.maxSeconds })}
                </Notice>
              ) : unitsWaiting ? (
                <ActivityIndicator color={colors.primary} />
              ) : unitList === null ? (
                <ProblemText
                  problem={units.error ? problemFrom(units.error) : null}
                  style={styles.flat}
                />
              ) : (
                <>
                  {withVideo ? (
                    <View style={styles.clipRow}>
                      <CircleCheck size={18} strokeWidth={2.2} color={colors.success} />
                      <Text style={[type.secondary, styles.flex]}>
                        {t('mobile.counts.clip.done')}
                      </Text>
                      <PillButton
                        title={t('mobile.counts.clip.again')}
                        variant="soft"
                        height={36}
                        style={styles.change}
                        onPress={() => setFilming(true)}
                      />
                    </View>
                  ) : null}
                  {product.id === null ? (
                    <Notice icon={CloudOff} tone="warn">
                      {t('mobile.counts.offline.unknownCode')}
                    </Notice>
                  ) : null}
                  {unitList.length > 1 ? (
                    <Segmented
                      small={unitList.length > 2}
                      options={unitList.map((entry) => ({
                        value: String(entry.id),
                        label: isPack(entry)
                          ? t('mobile.counts.pack', {
                              unit: entry.uomName,
                              n: formatQty(entry.factorToBase),
                            })
                          : entry.uomName,
                      }))}
                      value={unit ? String(unit.id) : null}
                      onChange={(value) => {
                        const entry = unitList.find((option) => String(option.id) === value);
                        if (!entry) return;
                        setProduct({ ...product, unitId: entry.id });
                        setQty((current) => cleanQty(current, entry.fractional));
                      }}
                    />
                  ) : null}
                  <TextField
                    label={t('mobile.counts.qty', { unit: unit?.uomName ?? '' })}
                    value={qty}
                    onChangeText={(next) => setQty(cleanQty(next, unit?.fractional ?? false))}
                    keyboardType={unit?.fractional ? 'decimal-pad' : 'number-pad'}
                    autoFocus
                    selectTextOnFocus
                    returnKeyType="done"
                    onSubmitEditing={() => void save()}
                    hint={hint === '' ? null : hint}
                  />
                  {differs ? (
                    <View accessibilityRole="alert">
                      <Notice icon={TriangleAlert} tone="warn">
                        {t('mobile.counts.mismatch')}
                      </Notice>
                    </View>
                  ) : null}
                </>
              )}
            </Card>
          </ScrollView>
          <FooterBar column>
            <ProblemText problem={problem} style={styles.flat} />
            {!needsScan && withVideo && clip === null ? (
              <PillButton
                title={t('mobile.counts.clip.start')}
                icon={<Video size={20} strokeWidth={2.2} color={colors.primaryForeground} />}
                onPress={() => setFilming(true)}
              />
            ) : needsScan ? (
              <PillButton
                title={t('mobile.counts.scan')}
                icon={<ScanLine size={20} strokeWidth={2.2} color={colors.primaryForeground} />}
                onPress={() => {
                  setProduct(null);
                  setScanning(true);
                }}
              />
            ) : (
              <PillButton
                title={t('mobile.counts.add')}
                icon={<Plus size={20} strokeWidth={2.4} color={colors.primaryForeground} />}
                loading={add.isPending}
                disabled={typedBase === null || unit === null}
                onPress={() => void save()}
              />
            )}
          </FooterBar>
        </KeyboardAvoidingView>
        {sheets}
      </Page>
    );
  }

  return (
    <Page edges={[]}>
      {header}
      <ScrollView
        style={styles.flex}
        contentContainerStyle={styles.body}
        keyboardShouldPersistTaps="handled"
        refreshControl={
          <RefreshControl refreshing={mine.isRefetching} onRefresh={() => void mine.refetch()} />
        }
      >
        {looking ? <ActivityIndicator style={styles.loading} color={colors.primary} /> : null}
        <ProblemText problem={problem} style={styles.flat} />
        {noServer ? (
          <Notice icon={CloudOff} tone="warn">
            {t('mobile.counts.offline.notice')}
          </Notice>
        ) : null}
        {q !== '' ? (
          listFound === null && isAwaitingRows(results, found.length) ? (
            <ActivityIndicator style={styles.loading} color={colors.primary} />
          ) : listFound === null && results.error ? (
            <ProblemText problem={problemFrom(results.error)} style={styles.flat} />
          ) : found.length === 0 ? (
            <EmptyState title={t('mobile.counts.noResults')} />
          ) : (
            <Group>
              {found.map((item) => (
                <Row
                  key={item.id}
                  title={item.name}
                  subtitle={`${item.sku} · ${item.baseUnit.uomName}`}
                  onPress={() =>
                    choose({
                      id: item.id,
                      sku: item.sku,
                      name: item.name,
                      unitId: null,
                      scanned: false,
                      code: null,
                    })
                  }
                />
              ))}
            </Group>
          )
        ) : (
          <>
            {last ? (
              <View accessibilityRole={last.mismatch ? 'alert' : undefined}>
                <Notice
                  icon={last.kept ? CloudOff : last.mismatch ? TriangleAlert : CircleCheck}
                  tone={last.kept ? 'info' : last.mismatch ? 'warn' : 'ok'}
                >
                  {lastText(last)}
                </Notice>
              </View>
            ) : null}
            <PillButton
              title={t('mobile.counts.scan')}
              icon={<ScanLine size={20} strokeWidth={2.2} color={colors.primaryForeground} />}
              onPress={() => setScanning(true)}
            />
            {recount.length > 0 ? (
              <View>
                <SectionHeader style={styles.head}>
                  {t('mobile.counts.recount.title', { n: formatCount(recount.length) })}
                </SectionHeader>
                <Text style={[type.secondary, styles.recountHint]}>
                  {t('mobile.counts.recount.hint')}
                </Text>
                <RecountList rows={recount} onPress={() => setScanning(true)} />
              </View>
            ) : null}
            {pendingHere.length > 0 ? (
              <View>
                <SectionHeader style={styles.head}>
                  {t('mobile.counts.offline.title', { n: formatCount(pendingHere.length) })}
                </SectionHeader>
                <Group>
                  {pendingHere.map((entry) => (
                    <Row
                      key={entry.key}
                      title={entry.name}
                      subtitle={
                        entry.status === 'refused' && entry.problem
                          ? problemText(entry.problem)
                          : `${entry.sku} · ${ubTime(entry.writtenAt)} · ${t('mobile.counts.offline.waiting')}`
                      }
                      chevron={false}
                      right={
                        <Text style={[type.rowStrong, tabular]}>
                          {t('mobile.counts.entryQty', {
                            qty: formatQty(entry.qty),
                            unit: entry.unitName,
                          })}
                        </Text>
                      }
                      onPress={() => setDropping(entry)}
                    />
                  ))}
                </Group>
              </View>
            ) : null}
            <View>
              <SectionHeader style={styles.head}>
                {t('mobile.counts.history', { n: formatCount(entries.length) })}
              </SectionHeader>
              {entries.length === 0 ? (
                <Text style={[type.body, styles.lead]}>{t('mobile.counts.historyEmpty')}</Text>
              ) : (
                <Group>
                  {entries.map((entry) => (
                    <Row
                      key={entry.id}
                      title={entry.name}
                      subtitle={`${entry.sku} · ${ubTime(entry.createdAt)}`}
                      chevron={false}
                      titleStyle={entry.voided ? styles.struck : undefined}
                      right={
                        entry.voided ? (
                          <Pill label={t('mobile.counts.voided')} />
                        ) : (
                          <Text style={[type.rowStrong, tabular]}>
                            {t('mobile.counts.entryQty', {
                              qty: formatQty(entry.enteredQty),
                              unit: entry.unitName,
                            })}
                          </Text>
                        )
                      }
                      onPress={entry.voided ? undefined : () => setTaking(entry)}
                    />
                  ))}
                </Group>
              )}
            </View>
          </>
        )}
      </ScrollView>
      {q === '' ? (
        <FooterBar>
          <Text style={[type.secondary, styles.flex]}>{t('mobile.counts.mustSend')}</Text>
          <PillButton
            title={t('mobile.counts.send.button')}
            variant="soft"
            icon={<Send size={18} strokeWidth={2.2} color={colors.link} />}
            loading={send.isPending}
            onPress={() => setConfirming(true)}
          />
        </FooterBar>
      ) : null}
      {sheets}
    </Page>
  );
}

/** The products nobody had counted when everyone had sent, with everyone's number so far. */
function RecountList({ rows, onPress }: { rows: RecountProduct[]; onPress?: () => void }) {
  const { t } = useTranslation();
  return (
    <Group>
      {rows.map((row) => (
        <Row
          key={row.productId}
          title={row.name}
          subtitle={row.sku}
          chevron={false}
          right={
            <Text style={[type.rowStrong, tabular]}>
              {sameQty(row.countedQty, '0')
                ? t('mobile.counts.recount.none')
                : t('mobile.counts.entryQty', {
                    qty: formatQty(row.countedQty),
                    unit: row.unitName,
                  })}
            </Text>
          }
          {...(onPress ? { onPress } : {})}
        />
      ))}
    </Group>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <View style={styles.fact}>
      <Text style={[type.heading, tabular]}>{value}</Text>
      <Text style={[type.caption, styles.factLabel]} numberOfLines={2}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  grow: { flex: 1, minWidth: 0, gap: 2 },
  body: { padding: spacing.lg, paddingBottom: spacing.xl, gap: spacing.md },
  loading: { marginTop: spacing.xl },
  lead: { color: colors.muted, textAlign: 'center' },
  flat: { marginTop: 0 },
  head: { marginTop: spacing.xs },
  about: { gap: spacing.xs },
  product: { gap: spacing.md },
  productHead: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  thumb: {
    width: 52,
    height: 52,
    borderRadius: radii.field,
    backgroundColor: colors.imageFill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  change: { paddingHorizontal: spacing.lg },
  facts: { flexDirection: 'row', gap: 10 },
  fact: { flex: 1, minWidth: 0, alignItems: 'center', gap: 2 },
  factLabel: { textAlign: 'center' },
  rule: { height: StyleSheet.hairlineWidth, backgroundColor: colors.hairlineStrong },
  struck: { textDecorationLine: 'line-through', color: colors.muted },
  recountHint: { marginBottom: spacing.xs },
  clipRow: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
});
