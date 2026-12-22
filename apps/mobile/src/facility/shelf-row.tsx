import type { FacilityRating } from '@tugeel/shared';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';
import { type FacilityPhoto, useRatePhoto } from '../api/facility';
import { problemFrom } from '../api/problem';
import { spacing } from '../theme/tokens';
import { PillButton } from '../ui/controls';
import { TextField } from '../ui/field';
import { useProblemText } from '../ui/kit';
import { Sheet, SheetClose, SheetHeader } from '../ui/sheet';
import { useToast } from '../ui/toast';
import { PhotoRow } from './parts';

/**
 * A seller's counter video or photo with the organiser's rating, which is part of the seller's KPI
 * (ADR-0392): «Сайн» is one tap, «Дунд» and «Муу» say why.
 */
export function ShelfRow({ photo }: { photo: FacilityPhoto }) {
  const { t } = useTranslation();
  const toast = useToast();
  const problemText = useProblemText();
  const rate = useRatePhoto();
  const [asked, setAsked] = useState<FacilityRating>('FAIR');
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState('');

  const send = (rating: FacilityRating, why: string | null) =>
    rate.mutate(
      { id: photo.id, rating, note: why },
      {
        onSuccess: () => setOpen(false),
        onError: (error) => toast.show({ message: problemText(problemFrom(error)) }),
      },
    );

  return (
    <>
      <PhotoRow
        photo={photo}
        showWho={false}
        rating={rate.isPending}
        onRate={(rating) => {
          if (rating === 'GOOD') {
            send(rating, null);
            return;
          }
          setAsked(rating);
          setNote(photo.ratingNote ?? '');
          setOpen(true);
        }}
      />
      <Sheet
        fit
        visible={open}
        onClose={() => setOpen(false)}
        closeLabel={t('common.close')}
        header={
          <SheetHeader
            title={t('mobile.facility.shelf.whyTitle', {
              rating: t(`mobile.facility.rating.${asked}`),
            })}
            right={<SheetClose label={t('common.close')} onPress={() => setOpen(false)} />}
          />
        }
        footer={
          <PillButton
            title={t('mobile.facility.saveRating')}
            disabled={note.trim() === ''}
            loading={rate.isPending}
            onPress={() => send(asked, note.trim())}
          />
        }
      >
        <View style={styles.form}>
          <TextField
            label={t('mobile.facility.shelf.why')}
            value={note}
            onChangeText={setNote}
            maxLength={300}
            multiline
          />
        </View>
      </Sheet>
    </>
  );
}

const styles = StyleSheet.create({ form: { padding: spacing.lg } });
