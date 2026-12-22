import {
  FACILITY_EQUIPMENT_STATES,
  FACILITY_NOTE_MAX,
  type FacilityEquipmentState,
} from '@tugeel/shared';
import * as Crypto from 'expo-crypto';
import { Image } from 'expo-image';
import { useRouter } from 'expo-router';
import { AlertTriangle, Camera, ClipboardCheck, Wrench } from 'lucide-react-native';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  View,
} from 'react-native';
import { useMyEquipment, useSendEquipment, useSendPhoto } from '../../../src/api/facility';
import { problemFrom } from '../../../src/api/problem';
import { dayOf, EquipmentStatusPill } from '../../../src/facility/equipment-parts';
import { PhotoViewer } from '../../../src/facility/photo-viewer';
import { type Shot, ShotCamera } from '../../../src/facility/shot-camera';
import { useSignedIn } from '../../../src/state/session';
import { colors, radii, spacing, type } from '../../../src/theme/tokens';
import { ChoiceChip, PillButton } from '../../../src/ui/controls';
import { TextField } from '../../../src/ui/field';
import { Group, ICON_INSET, IconTile, Row } from '../../../src/ui/grouped';
import { ProblemText, useProblemText } from '../../../src/ui/kit';
import { Page, SectionHeader } from '../../../src/ui/layout';
import { Card, FooterBar, Notice } from '../../../src/ui/staff-kit';
import { StoreHeader } from '../../../src/ui/store-header';
import { Text } from '../../../src/ui/text';
import { useToast } from '../../../src/ui/toast';

interface Draft {
  state: FacilityEquipmentState | null;
  note: string;
  photo: { id: number; url: string | null } | null;
}
const EMPTY: Draft = { state: null, note: '', photo: null };

/**
 * The camera operator's weekly sheet (ADR-0393): every piece of the store's equipment «Хэвийн» or
 * «Гэмтэлтэй», what is wrong and a photo from the app's camera. Any day of the week; sent again it
 * replaces itself until the organiser confirms it, and one sent back opens again with the reason.
 */
export default function MyEquipmentScreen() {
  const { t } = useTranslation();
  const router = useRouter();
  const toast = useToast();
  const problemText = useProblemText();
  const { server } = useSignedIn();
  const mine = useMyEquipment();
  const send = useSendEquipment();
  const photo = useSendPhoto();
  const data = mine.data;
  const open = data?.open ?? null;
  const [drafts, setDrafts] = useState<Record<number, Draft>>({});
  const [note, setNote] = useState('');
  /** The sheet the drafts were filled from: another week, or an answer to it, fills them again. */
  const [filled, setFilled] = useState<string | null>(null);
  const [shooting, setShooting] = useState<{ id: number; name: string } | null>(null);
  const [viewing, setViewing] = useState<string | null>(null);

  const version = open
    ? `${open.weekDate}:${open.check?.status ?? ''}:${open.check?.sentAt ?? ''}`
    : null;
  useEffect(() => {
    if (!open || version === null || filled === version) return;
    setDrafts(
      Object.fromEntries(
        (open.check?.answers ?? []).map((answer) => [
          answer.itemId,
          {
            state: answer.state,
            note: answer.note ?? '',
            photo: answer.photoId === null ? null : { id: answer.photoId, url: answer.photoUrl },
          },
        ]),
      ),
    );
    setNote(open.check?.note ?? '');
    setFilled(version);
  }, [open, version, filled]);

  const items = data?.items ?? [];
  const draftOf = (id: number): Draft => drafts[id] ?? EMPTY;
  const change = (id: number, values: Partial<Draft>) =>
    setDrafts((all) => ({ ...all, [id]: { ...(all[id] ?? EMPTY), ...values } }));
  const left = items.filter((item) => draftOf(item.id).state === null).length;
  const unsaid = items.some((item) => {
    const draft = draftOf(item.id);
    return draft.state === 'FAULTY' && draft.note.trim() === '';
  });

  const onShot = (shot: Shot) => {
    if (!shooting) return;
    const { id } = shooting;
    photo.mutate(
      { key: Crypto.randomUUID(), kind: 'EQUIPMENT', ...shot },
      {
        onSuccess: (taken) => {
          change(id, { photo: { id: taken.id, url: taken.url } });
          setShooting(null);
        },
        onError: (error) => toast.show({ message: problemText(problemFrom(error)) }),
      },
    );
  };

  const onSend = () => {
    if (!open || left > 0 || unsaid) return;
    send.mutate(
      {
        weekDate: open.weekDate,
        note: note.trim() || null,
        answers: items.flatMap((item) => {
          const draft = draftOf(item.id);
          if (draft.state === null) return [];
          const faulty = draft.state === 'FAULTY';
          return [
            {
              itemId: item.id,
              state: draft.state,
              note: faulty ? draft.note.trim() : null,
              photoId: faulty ? (draft.photo?.id ?? null) : null,
            },
          ];
        }),
      },
      {
        onSuccess: () => toast.show({ message: t('mobile.facility.equipment.sent') }),
        onError: (error) => toast.show({ message: problemText(problemFrom(error)) }),
      },
    );
  };

  const earlier = (data?.checks ?? []).filter((check) => check.weekDate !== open?.weekDate);

  return (
    <Page edges={[]}>
      <StoreHeader
        title={t('mobile.staffMenu.items.equipmentCheck')}
        onBack={() => router.back()}
      />
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.flex}
      >
        <ScrollView
          style={styles.flex}
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled"
          refreshControl={
            <RefreshControl refreshing={mine.isRefetching} onRefresh={() => void mine.refetch()} />
          }
        >
          {mine.isPending ? (
            <ActivityIndicator style={styles.loading} color={colors.primary} />
          ) : !data ? (
            <>
              <ProblemText problem={problemFrom(mine.error)} />
              <PillButton
                title={t('common.retry')}
                variant="soft"
                onPress={() => void mine.refetch()}
              />
            </>
          ) : open === null ? (
            <Notice icon={ClipboardCheck} tone="ok">
              {t('mobile.facility.equipment.doneNotice')}
            </Notice>
          ) : (
            <>
              {open.check?.status === 'RETURNED' ? (
                <Notice icon={AlertTriangle} tone="bad">
                  {t('mobile.facility.equipment.returnedNotice', {
                    note: open.check.decisionNote ?? '',
                  })}
                </Notice>
              ) : open.check?.status === 'SENT' ? (
                <Notice tone="warn">{t('mobile.facility.equipment.sentNotice')}</Notice>
              ) : (
                <Notice>{t('mobile.facility.equipment.hint')}</Notice>
              )}
              <SectionHeader>
                {t('mobile.facility.equipment.week', {
                  from: dayOf(open.weekFrom),
                  to: dayOf(open.weekDate),
                })}
              </SectionHeader>
              {items.map((item) => {
                const draft = draftOf(item.id);
                const uri = draft.photo?.url ? `${server}${draft.photo.url}` : null;
                return (
                  <Card key={item.id}>
                    <View style={styles.item}>
                      <Text style={type.bodyStrong}>{item.name}</Text>
                      <View style={styles.choices}>
                        {FACILITY_EQUIPMENT_STATES.map((state) => (
                          <ChoiceChip
                            key={state}
                            label={t(`mobile.facility.equipment.item.${state}`)}
                            selected={draft.state === state}
                            onWhite
                            onPress={() => change(item.id, { state })}
                          />
                        ))}
                      </View>
                      {draft.state === 'FAULTY' ? (
                        <>
                          <TextField
                            label={t('mobile.facility.equipment.what')}
                            value={draft.note}
                            onChangeText={(text) => change(item.id, { note: text })}
                            maxLength={FACILITY_NOTE_MAX}
                            multiline
                          />
                          <View style={styles.photo}>
                            {uri ? (
                              <Pressable
                                accessibilityRole="imagebutton"
                                accessibilityLabel={t('mobile.facility.viewer.open')}
                                onPress={() => setViewing(uri)}
                              >
                                <Image source={{ uri }} style={styles.thumb} contentFit="cover" />
                              </Pressable>
                            ) : null}
                            <PillButton
                              title={t(
                                draft.photo
                                  ? 'mobile.facility.equipment.photoAgain'
                                  : 'mobile.facility.equipment.photo',
                              )}
                              variant="soft"
                              icon={<Camera size={18} strokeWidth={2.2} color={colors.primary} />}
                              onPress={() => setShooting(item)}
                              style={styles.flex}
                            />
                          </View>
                        </>
                      ) : null}
                    </View>
                  </Card>
                );
              })}
              <TextField
                label={t('mobile.facility.equipment.note')}
                value={note}
                onChangeText={setNote}
                maxLength={FACILITY_NOTE_MAX}
                multiline
              />
            </>
          )}
          {earlier.length > 0 ? (
            <View>
              <SectionHeader>{t('mobile.facility.equipment.earlier')}</SectionHeader>
              <Group inset={ICON_INSET}>
                {earlier.map((check) => (
                  <Row
                    key={check.id}
                    icon={
                      <IconTile color={colors.tint.brown}>
                        <Wrench size={18} strokeWidth={2.2} color={colors.primaryForeground} />
                      </IconTile>
                    }
                    title={t('mobile.facility.equipment.week', {
                      from: dayOf(check.weekFrom),
                      to: dayOf(check.weekDate),
                    })}
                    subtitle={
                      check.decisionNote ??
                      (check.faulty > 0
                        ? t('mobile.facility.equipment.faulty', { count: check.faulty })
                        : t('mobile.facility.equipment.noFaulty'))
                    }
                    minHeight={56}
                    right={<EquipmentStatusPill status={check.status} />}
                  />
                ))}
              </Group>
            </View>
          ) : null}
        </ScrollView>
        {open ? (
          <FooterBar>
            <PillButton
              title={
                left > 0
                  ? t('mobile.facility.equipment.notAll', { count: left })
                  : unsaid
                    ? t('mobile.facility.equipment.whatMissing')
                    : t(
                        open.check
                          ? 'mobile.facility.equipment.sendAgain'
                          : 'mobile.facility.equipment.send',
                      )
              }
              disabled={left > 0 || unsaid}
              loading={send.isPending}
              onPress={onSend}
              style={styles.flex}
            />
          </FooterBar>
        ) : null}
      </KeyboardAvoidingView>
      <PhotoViewer uri={viewing} onClose={() => setViewing(null)} />
      <ShotCamera
        visible={shooting !== null}
        title={shooting?.name ?? ''}
        hint={t('mobile.facility.equipment.photoHint')}
        busy={photo.isPending}
        onShot={onShot}
        onClose={() => {
          if (!photo.isPending) setShooting(null);
        }}
      />
    </Page>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  body: { padding: spacing.lg, gap: spacing.md, flexGrow: 1 },
  loading: { marginTop: spacing.xl },
  item: { gap: spacing.sm },
  choices: { flexDirection: 'row', gap: spacing.sm, flexWrap: 'wrap' },
  photo: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  thumb: { width: 63, height: 84, borderRadius: radii.control, backgroundColor: colors.fill },
});
