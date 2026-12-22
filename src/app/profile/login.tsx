import { GlassView } from 'expo-glass-effect';
import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SymbolView } from 'expo-symbols';
import { useCallback, useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  TextInput,
  View,
} from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { GroupedSection } from '@/components/ui/grouped-list';
import { NativeSpinner } from '@/components/ui/native-spinner';
import { Layout, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { loginYummyAnime } from '@/utils/auth-storage';

export default function ProfileLoginModal() {
  const theme = useTheme();
  const [login, setLogin] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canSubmit = login.trim().length > 0 && password.length > 0 && !submitting;

  const handleClose = useCallback(() => {
    router.back();
  }, []);

  const handleSubmit = useCallback(async () => {
    if (!canSubmit) return;
    setError(null);
    setSubmitting(true);
    try {
      await loginYummyAnime(login, password);
      router.back();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось войти');
    } finally {
      setSubmitting(false);
    }
  }, [canSubmit, login, password]);

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={[styles.root, { backgroundColor: '#121214' }]}>
      <StatusBar style="light" />

      {/* Apple TV modal top bar with Liquid Glass close button */}
      <View style={styles.header}>
        <View style={styles.headerTitleRow}>
          <SymbolView
            name="person.crop.circle.fill"
            size={26}
            tintColor={theme.tint}
          />
          <ThemedText type="headline" style={styles.headerTitle}>
            Аккаунт YummyAnime
          </ThemedText>
        </View>

        <Pressable
          onPress={handleClose}
          hitSlop={8}
          style={({ pressed }) => pressed && styles.pressed}>
          <GlassView
            glassEffectStyle="regular"
            colorScheme="dark"
            isInteractive
            style={styles.closeGlass}>
            <SymbolView name="xmark" size={20} weight="medium" tintColor="#FFFFFF" />
          </GlassView>
        </Pressable>
      </View>

      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.content}>
        <GroupedSection footer="Введите email или логин и пароль от вашего аккаунта на сайте YummyAnime.">
          <View style={styles.fieldRow}>
            <TextInput
              value={login}
              onChangeText={setLogin}
              placeholder="Email или логин"
              placeholderTextColor="rgba(235, 235, 245, 0.42)"
              keyboardType="email-address"
              autoCapitalize="none"
              autoCorrect={false}
              keyboardAppearance="dark"
              returnKeyType="next"
              selectionColor={theme.tint}
              style={[styles.input, { color: theme.text }]}
            />
          </View>
          <View style={styles.separator} />
          <View style={styles.fieldRow}>
            <TextInput
              value={password}
              onChangeText={setPassword}
              placeholder="Пароль"
              placeholderTextColor="rgba(235, 235, 245, 0.42)"
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              keyboardAppearance="dark"
              returnKeyType="done"
              onSubmitEditing={handleSubmit}
              selectionColor={theme.tint}
              style={[styles.input, { color: theme.text }]}
            />
          </View>
        </GroupedSection>

        {!!error && (
          <ThemedText type="footnote" style={styles.errorText}>
            {error}
          </ThemedText>
        )}

        <Pressable
          disabled={!canSubmit}
          onPress={handleSubmit}
          style={({ pressed }) => [
            styles.submitButton,
            { backgroundColor: canSubmit ? theme.tint : 'rgba(255, 255, 255, 0.14)' },
            pressed && styles.pressed,
          ]}>
          {submitting ? (
            <NativeSpinner />
          ) : (
            <ThemedText
              type="headline"
              style={{ color: canSubmit ? '#FFFFFF' : 'rgba(235, 235, 245, 0.4)' }}>
              Войти
            </ThemedText>
          )}
        </Pressable>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingTop: 18,
    paddingBottom: 14,
  },
  headerTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  headerTitle: {
    fontSize: 18,
    fontWeight: '600',
  },
  closeGlass: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  content: {
    paddingHorizontal: Layout.screenGutter,
    paddingTop: 12,
    paddingBottom: Spacing.five,
    gap: 18,
  },
  fieldRow: {
    minHeight: 54,
    paddingHorizontal: 18,
    justifyContent: 'center',
  },
  input: {
    fontSize: 17,
    paddingVertical: 12,
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(84, 84, 88, 0.48)',
    marginLeft: 18,
  },
  errorText: {
    color: '#FF453A',
    paddingHorizontal: 18,
  },
  submitButton: {
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    marginTop: 4,
  },
  pressed: {
    opacity: 0.78,
  },
});
