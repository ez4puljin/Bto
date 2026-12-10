import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ActivityIndicator, FlatList, Pressable, StyleSheet, View } from 'react-native';
import { useConversionProducts } from '../api/conversions';
import { problemFrom } from '../api/problem';
import { useDebounced } from '../state/use-debounced';
import { colors, spacing, type } from '../theme/tokens';
import { SearchField } from '../ui/controls';
import { Separator } from '../ui/grouped';
import { EmptyState, ProblemText } from '../ui/kit';
import { Sheet, SheetClose, SheetHeader } from '../ui/sheet';
import { Text } from '../ui/text';

export interface PickedProduct {
  productId: number;
  productUnitId: number;
  name: string;
  sku: string;
  unitName: string;
}

/**
 * «Бараа сонгох» (ADR-0309): a product found by name, code or barcode, answered in its base unit —
 * a good to order from the warehouse, or what a conversion makes.
 */
export function ProductSheet(props: {
  visible: boolean;
  title: string;
  onClose: () => void;
  onPick: (product: PickedProduct) => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const q = useDebounced(text.trim(), 300);
  const products = useConversionProducts(props.visible ? q : '');
  const rows = q.length >= 2 ? (products.data ?? []) : [];
  return (
    <Sheet
      visible={props.visible}
      onClose={props.onClose}
      closeLabel={t('common.close')}
      header={
        <SheetHeader
          title={props.title}
          right={<SheetClose label={t('common.close')} onPress={props.onClose} />}
        />
      }
    >
      <View style={styles.search}>
        <SearchField
          value={text}
          onChangeText={setText}
          placeholder={t('mobile.conversions.search')}
          accessibilityLabel={t('mobile.conversions.search')}
          autoFocus
        />
      </View>
      <FlatList
        data={rows}
        keyExtractor={(row) => String(row.id)}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.list}
        renderItem={({ item, index }) => (
          <View>
            {index > 0 ? <Separator /> : null}
            <Pressable
              accessibilityRole="button"
              onPress={() => {
                setText('');
                props.onPick({
                  productId: item.id,
                  productUnitId: item.baseUnit.id,
                  name: item.name,
                  sku: item.sku,
                  unitName: item.baseUnit.uomName,
                });
              }}
              style={({ pressed }) => [styles.row, pressed && styles.pressed]}
            >
              <Text style={type.row} numberOfLines={2}>
                {item.name}
              </Text>
              <Text style={type.secondary} numberOfLines={1}>
                {[item.sku, item.baseUnit.uomName].join(' · ')}
              </Text>
            </Pressable>
          </View>
        )}
        ListEmptyComponent={
          q.length < 2 ? (
            <EmptyState title={t('mobile.conversions.searchHint')} />
          ) : products.isLoading ? (
            <ActivityIndicator style={styles.loading} color={colors.primary} />
          ) : products.error ? (
            <ProblemText problem={problemFrom(products.error)} />
          ) : (
            <EmptyState title={t('common.noMatches')} />
          )
        }
      />
    </Sheet>
  );
}

const styles = StyleSheet.create({
  search: { paddingHorizontal: spacing.lg, paddingBottom: spacing.sm },
  list: { paddingHorizontal: spacing.lg, paddingBottom: spacing.xl, flexGrow: 1 },
  row: { minHeight: 56, justifyContent: 'center', paddingVertical: spacing.sm, gap: 2 },
  pressed: { backgroundColor: colors.accent },
  loading: { marginTop: spacing.xl },
});
