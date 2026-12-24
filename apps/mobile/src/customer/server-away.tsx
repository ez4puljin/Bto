import { useQueryClient } from '@tanstack/react-query';
import { usePathname, useRouter } from 'expo-router';
import { CircleAlert, CloudOff } from 'lucide-react-native';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { STORE_KEY } from '../api/customer';
import type { AppProblem } from '../api/problem';
import { keyLives } from '../cart/send';
import { useCustomerSendOrder } from '../cart/use-customer-send';
import { useCustomer } from '../state/session';
import { useShop } from '../state/shop';
import { colors, fonts, spacing, type } from '../theme/tokens';
import { useProblemText } from '../ui/kit';
import { Text } from '../ui/text';
import { useToast } from '../ui/toast';

/**
 * «Оргил» while the server is away (ADR-0397): the line under every screen that says so, with
 * «Дахин оролдох»; and, once the server answers again (or the app opens with an order still
 * waiting), the order that waited is sent by itself with its own key, so it never comes twice, and
 * every list is read again. An order the server then refuses stays in the cart, and the line says
 * why until it is tapped away.
 */
export function ServerAwayBar() {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const path = usePathname();
  const toast = useToast();
  const problemText = useProblemText();
  const queryClient = useQueryClient();
  const { session, offline } = useCustomer();
  const { ready, pending } = useShop();
  const { resend } = useCustomerSendOrder();
  const [refused, setRefused] = useState<AppProblem | null>(null);

  const settle = async () => {
    if (!pending || !keyLives(pending, new Date())) return;
    const result = await resend();
    if (result?.kind === 'sent') {
      const id = result.order.id;
      const message = t('mobile.customer.away.sent');
      if (path === '/checkout') {
        router.replace(`/order/${id}`);
        toast.show({ message });
      } else {
        const label = t('mobile.checkout.viewOrder');
        toast.show({ message, action: { label, onPress: () => router.push(`/order/${id}`) } });
      }
    } else if (result?.kind === 'refused') setRefused(result.problem);
  };
  const latest = useRef(settle);
  useEffect(() => {
    latest.current = settle;
  });

  const wasAway = useRef(false);
  useEffect(() => {
    if (offline) {
      wasAway.current = true;
      return;
    }
    if (!ready) return;
    if (wasAway.current) {
      wasAway.current = false;
      void queryClient.invalidateQueries({ queryKey: STORE_KEY });
    }
    void latest.current();
  }, [offline, ready, queryClient]);

  if (!offline && refused === null) return null;
  const bottom = { paddingBottom: Math.max(insets.bottom, spacing.sm) };
  if (!offline && refused !== null) {
    return (
      <View accessibilityRole="alert" style={[styles.bar, styles.refused, bottom]}>
        <CircleAlert size={18} strokeWidth={2} color={colors.destructive} />
        <Text style={[styles.text, styles.refusedText]}>
          {t('mobile.customer.away.refused', { reason: problemText(refused) })}
        </Text>
        <Pressable
          accessibilityRole="button"
          hitSlop={10}
          onPress={() => {
            setRefused(null);
            router.navigate('/cart');
          }}
        >
          <Text style={[styles.action, styles.refusedText]}>{t('mobile.tabs.cart')}</Text>
        </Pressable>
      </View>
    );
  }
  return (
    <View accessibilityRole="alert" style={[styles.bar, bottom]}>
      <CloudOff size={18} strokeWidth={2} color={colors.warningText} />
      <Text style={styles.text}>
        {pending ? t('mobile.customer.away.waiting') : t('mobile.customer.away.note')}
      </Text>
      <Pressable accessibilityRole="button" hitSlop={10} onPress={() => void session.reconnect()}>
        <Text style={styles.action}>{t('mobile.customer.away.retry')}</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingTop: spacing.sm,
    paddingHorizontal: spacing.lg,
    backgroundColor: colors.warningSoft,
  },
  refused: { backgroundColor: colors.card },
  text: { ...type.secondary, flex: 1, color: colors.warningText },
  refusedText: { color: colors.destructive },
  action: { ...type.secondary, fontFamily: fonts.semibold, color: colors.warningText },
});
