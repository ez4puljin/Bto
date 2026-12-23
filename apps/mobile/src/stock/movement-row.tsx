import { useTranslation } from 'react-i18next';
import { StyleSheet, View } from 'react-native';
import type { StockMovement } from '../api/stock';
import { shortDate, ubDate, ubTime } from '../dates/dates';
import { formatQty } from '../format/format';
import { colors, spacing, tabular, type } from '../theme/tokens';
import { Text } from '../ui/text';
import { signedQty } from './rules';

/**
 * One movement of «Үлдэгдэл»: what it was and its document, when, the product (in the location's
 * list), and on the right the quantity with its sign and, for one product, the balance after it.
 */
export function MovementRow({
  movement,
  showProduct,
  location,
}: {
  movement: StockMovement;
  showProduct: boolean;
  /** The warehouse's name, where the list holds several. */
  location?: string | undefined;
}) {
  const { t } = useTranslation();
  const qty = signedQty(movement.qtyBase);
  return (
    <View style={styles.row}>
      <View style={styles.grow}>
        {showProduct ? (
          <Text style={type.rowStrong} numberOfLines={2}>
            {movement.product.name}
          </Text>
        ) : null}
        <Text style={showProduct ? type.body : type.rowStrong} numberOfLines={1}>
          {t(`inventory.movements.types.${movement.movementType}`, {
            defaultValue: movement.movementType,
          })}
        </Text>
        <Text style={[type.secondary, tabular]} numberOfLines={1}>
          {[
            `${shortDate(ubDate(movement.postedAt))} ${ubTime(movement.postedAt)}`,
            movement.docNumber,
          ]
            .filter(Boolean)
            .join(' · ')}
        </Text>
        {location ? (
          <Text style={type.secondary} numberOfLines={1}>
            {location}
          </Text>
        ) : null}
      </View>
      <View style={styles.right}>
        <Text
          style={[
            type.rowStrong,
            tabular,
            qty.sign > 0 && styles.plus,
            qty.sign < 0 && styles.minus,
          ]}
        >
          {`${qty.text} ${movement.product.baseUnitName}`}
        </Text>
        {movement.warehouseBalance !== null ? (
          <Text style={[type.secondary, tabular]}>
            {t('mobile.stock.balanceAfter', { qty: formatQty(movement.warehouseBalance) })}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    paddingVertical: spacing.md,
    paddingHorizontal: spacing.lg,
    backgroundColor: colors.card,
  },
  grow: { flex: 1, minWidth: 0, gap: 2 },
  right: { alignItems: 'flex-end', gap: 2 },
  plus: { color: colors.success },
  minus: { color: colors.destructive },
});
