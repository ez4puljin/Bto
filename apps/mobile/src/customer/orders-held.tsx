import { LockKeyhole } from 'lucide-react-native';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';
import { useContacts } from '../api/customer';
import { useCustomer } from '../state/session';
import { colors, radii, spacing, type } from '../theme/tokens';
import { StoreHeader } from '../ui/store-header';
import { Page } from '../ui/layout';
import { ActionSheet } from '../ui/sheet';
import { Text } from '../ui/text';
import { useToast } from '../ui/toast';
import { Contacts } from './contacts';
import { accountantsFirst } from './home';

/**
 * The month's settlement hold (owner 2026-12-18, ADR-0377): the store signs in with its own account
 * but sees only the accountant's message, the people to call (the accountant first) and «Гарах»;
 * every other screen of «Оргил» stays closed until the office turns «Апп ашиглах» on again.
 * «Дахин шалгах» asks the server at once; the app also asks on its own every two minutes.
 */
export function OrdersHeldScreen({ onCheck }: { onCheck: () => Promise<boolean> }) {
  const { t } = useTranslation();
  const toast = useToast();
  const { session } = useCustomer();
  const contacts = useContacts();
  const [checking, setChecking] = useState(false);
  const [leaving, setLeaving] = useState(false);

  const check = async () => {
    setChecking(true);
    try {
      const stillHeld = await onCheck();
      if (stillHeld) toast.show({ message: t('mobile.customer.held.stillHeld') });
    } finally {
      setChecking(false);
    }
  };

  return (
    <Page edges={[]}>
      <StoreHeader title={t('mobile.customer.appName')} right={null} />
      <ScrollView contentContainerStyle={styles.body}>
        <View style={styles.card}>
          <View style={styles.icon}>
            <LockKeyhole size={28} strokeWidth={2.2} color={colors.warning} />
          </View>
          <Text accessibilityRole="header" style={[type.title3, styles.center]}>
            {t('mobile.customer.held.title')}
          </Text>
          <Text style={[type.body, styles.message]}>{t('mobile.customer.held.message')}</Text>
        </View>

        <Contacts contacts={contacts.data ? accountantsFirst(contacts.data) : undefined} />

        <Pressable
          accessibilityRole="button"
          disabled={checking}
          onPress={() => void check()}
          style={({ pressed }) => [styles.primary, pressed && styles.primaryPressed]}
        >
          <Text style={[type.button, styles.primaryText]}>
            {checking ? t('mobile.customer.held.checking') : t('mobile.customer.held.check')}
          </Text>
        </Pressable>

        <Pressable
          accessibilityRole="button"
          onPress={() => setLeaving(true)}
          style={({ pressed }) => [styles.logout, pressed && styles.pressed]}
        >
          <Text style={[type.button, styles.logoutText]}>{t('mobile.profile.logout')}</Text>
        </Pressable>
      </ScrollView>
      <ActionSheet
        visible={leaving}
        title={t('mobile.customer.profile.logoutTitle')}
        message={t('mobile.customer.profile.logoutMessage')}
        actions={[
          {
            label: t('mobile.profile.logout'),
            destructive: true,
            onPress: () => {
              setLeaving(false);
              void session.logout();
            },
          },
        ]}
        cancelLabel={t('common.cancel')}
        onCancel={() => setLeaving(false)}
      />
    </Page>
  );
}

const styles = StyleSheet.create({
  body: { paddingHorizontal: spacing.lg, paddingBottom: 40 },
  card: {
    marginTop: spacing.lg,
    padding: spacing.xl,
    gap: spacing.md,
    alignItems: 'center',
    borderRadius: radii.card,
    backgroundColor: colors.card,
  },
  icon: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: colors.warningSoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  center: { textAlign: 'center' },
  message: { textAlign: 'center', color: colors.foreground },
  primary: {
    marginTop: 22,
    minHeight: 52,
    borderRadius: radii.card,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryPressed: { backgroundColor: colors.primaryPressed },
  primaryText: { color: colors.primaryForeground },
  logout: {
    marginTop: spacing.md,
    minHeight: 52,
    borderRadius: radii.card,
    backgroundColor: colors.card,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { backgroundColor: colors.accent },
  logoutText: { color: colors.destructive },
});
