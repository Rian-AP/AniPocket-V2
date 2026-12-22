import { GlassView } from 'expo-glass-effect';
import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SymbolView } from 'expo-symbols';
import { type ComponentRef, useCallback, useRef, useState } from 'react';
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
import {
  registerYummyAnime,
  verifyYummyRegistration,
} from '@/utils/auth-storage';

type RegisterStep = 'form' | 'verify';

export default function ProfileRegisterModal() {
  const theme = useTheme();
  const emailRef = useRef<ComponentRef<typeof TextInput>>(null);
  const passwordRef = useRef<ComponentRef<typeof TextInput>>(null);
  const confirmRef = useRef<ComponentRef<typeof TextInput>>(null);

  const [step, setStep] = useState<RegisterStep>('form');
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [verifyCode, setVerifyCode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const passwordsMatch = password === confirmPassword;
  const canRegister =
    username.trim().length >= 3 &&
    email.trim().includes('@') &&
    password.length >= 6 &&
    passwordsMatch &&
    !submitting;
  const canVerify = verifyCode.trim().length > 0 && !submitting;

  const handleClose = useCallback(() => {
    router.back();
  }, []);

  const handleRegister = useCallback(async () => {
    if (submitting) return;
    setError(null);

    if (username.trim().length < 3) {
      setError('Никнейм должен содержать минимум 3 символа');
      return;
    }
    if (!email.trim().includes('@')) {
      setError('Введите корректный email');
      return;
    }
    if (password.length < 6) {
      setError('Пароль должен быть не короче 6 символов');
      return;
    }
    if (!passwordsMatch) {
      setError('Пароли не совпадают');
      return;
    }

    setSubmitting(true);
    try {
      await registerYummyAnime({ username, email, password });
      setStep('verify');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось создать аккаунт');
    } finally {
      setSubmitting(false);
    }
  }, [email, password, passwordsMatch, submitting, username]);

  const handleVerify = useCallback(async () => {
    if (!canVerify) return;
    setError(null);
    setSubmitting(true);
    try {
      await verifyYummyRegistration(verifyCode, username.trim() || 'Пользователь');
      router.back();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Не удалось подтвердить email');
    } finally {
      setSubmitting(false);
    }
  }, [canVerify, username, verifyCode]);

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={[styles.root, { backgroundColor: '#121214' }]}>
      <StatusBar style="light" />

      {/* Apple TV modal header with Liquid Glass close button */}
      <View style={styles.header}>
        <View style={styles.headerTitleRow}>
          <SymbolView
            name="person.crop.circle.badge.plus"
            size={26}
            tintColor={theme.tint}
          />
          <ThemedText type="headline" style={styles.headerTitle}>
            {step === 'form' ? 'Создать аккаунт' : 'Подтверждение email'}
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
        {step === 'form' ? (
          <>
            <GroupedSection footer="Придумайте никнейм (от 3 символов) и пароль (от 6 символов). На ваш email придёт код подтверждения YummyAnime.">
              <View style={styles.fieldRow}>
                <TextInput
                  value={username}
                  onChangeText={setUsername}
                  placeholder="Никнейм"
                  placeholderTextColor="rgba(235, 235, 245, 0.42)"
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardAppearance="dark"
                  returnKeyType="next"
                  onSubmitEditing={() => emailRef.current?.focus()}
                  selectionColor={theme.tint}
                  style={[styles.input, { color: theme.text }]}
                />
              </View>
              <View style={styles.separator} />

              <View style={styles.fieldRow}>
                <TextInput
                  ref={emailRef}
                  value={email}
                  onChangeText={setEmail}
                  placeholder="Email"
                  placeholderTextColor="rgba(235, 235, 245, 0.42)"
                  keyboardType="email-address"
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardAppearance="dark"
                  returnKeyType="next"
                  onSubmitEditing={() => passwordRef.current?.focus()}
                  selectionColor={theme.tint}
                  style={[styles.input, { color: theme.text }]}
                />
              </View>
              <View style={styles.separator} />

              <View style={styles.fieldRow}>
                <TextInput
                  ref={passwordRef}
                  value={password}
                  onChangeText={setPassword}
                  placeholder="Пароль"
                  placeholderTextColor="rgba(235, 235, 245, 0.42)"
                  secureTextEntry
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardAppearance="dark"
                  returnKeyType="next"
                  onSubmitEditing={() => confirmRef.current?.focus()}
                  selectionColor={theme.tint}
                  style={[styles.input, { color: theme.text }]}
                />
              </View>
              <View style={styles.separator} />

              <View style={styles.fieldRow}>
                <TextInput
                  ref={confirmRef}
                  value={confirmPassword}
                  onChangeText={setConfirmPassword}
                  placeholder="Повторите пароль"
                  placeholderTextColor="rgba(235, 235, 245, 0.42)"
                  secureTextEntry
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardAppearance="dark"
                  returnKeyType="done"
                  onSubmitEditing={handleRegister}
                  selectionColor={theme.tint}
                  style={[styles.input, { color: theme.text }]}
                />
              </View>
            </GroupedSection>

            {confirmPassword.length > 0 && !passwordsMatch ? (
              <ThemedText type="footnote" style={styles.errorText}>
                Пароли не совпадают
              </ThemedText>
            ) : error ? (
              <ThemedText type="footnote" style={styles.errorText}>
                {error}
              </ThemedText>
            ) : null}

            <Pressable
              disabled={!canRegister}
              onPress={handleRegister}
              style={({ pressed }) => [
                styles.submitButton,
                { backgroundColor: canRegister ? theme.tint : 'rgba(255, 255, 255, 0.14)' },
                pressed && styles.pressed,
              ]}>
              {submitting ? (
                <NativeSpinner />
              ) : (
                <ThemedText
                  type="headline"
                  style={{ color: canRegister ? '#FFFFFF' : 'rgba(235, 235, 245, 0.4)' }}>
                  Создать аккаунт
                </ThemedText>
              )}
            </Pressable>

            <Pressable
              onPress={() => {
                setError(null);
                setStep('verify');
              }}
              style={({ pressed }) => [styles.secondaryLink, pressed && styles.pressed]}>
              <ThemedText type="subheadline" style={{ color: theme.tint }}>
                Уже есть код подтверждения?
              </ThemedText>
            </Pressable>
          </>
        ) : (
          <>
            <GroupedSection
              footer={
                email.trim()
                  ? `Мы отправили письмо на ${email.trim()}. Вставьте код или ссылку подтверждения из письма.`
                  : 'Вставьте код подтверждения или полную ссылку из письма от YummyAnime.'
              }>
              <View style={styles.fieldRow}>
                <TextInput
                  value={verifyCode}
                  onChangeText={setVerifyCode}
                  placeholder="Код или ссылка из письма"
                  placeholderTextColor="rgba(235, 235, 245, 0.42)"
                  autoCapitalize="none"
                  autoCorrect={false}
                  keyboardAppearance="dark"
                  returnKeyType="done"
                  onSubmitEditing={handleVerify}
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
              disabled={!canVerify}
              onPress={handleVerify}
              style={({ pressed }) => [
                styles.submitButton,
                { backgroundColor: canVerify ? theme.tint : 'rgba(255, 255, 255, 0.14)' },
                pressed && styles.pressed,
              ]}>
              {submitting ? (
                <NativeSpinner />
              ) : (
                <ThemedText
                  type="headline"
                  style={{ color: canVerify ? '#FFFFFF' : 'rgba(235, 235, 245, 0.4)' }}>
                  Подтвердить и войти
                </ThemedText>
              )}
            </Pressable>

            <Pressable
              onPress={() => {
                setError(null);
                setStep('form');
              }}
              style={({ pressed }) => [styles.secondaryLink, pressed && styles.pressed]}>
              <ThemedText type="subheadline" style={{ color: theme.tint }}>
                Вернуться к данным регистрации
              </ThemedText>
            </Pressable>
          </>
        )}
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
  secondaryLink: {
    alignItems: 'center',
    paddingVertical: 6,
  },
  pressed: {
    opacity: 0.78,
  },
});
