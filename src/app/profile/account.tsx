import { Button, Divider, Host, Image as SwiftImage, Menu } from '@expo/ui/swift-ui';
import {
  buttonStyle,
  frame,
  glassEffect,
  menuIndicator,
  menuStyle,
} from '@expo/ui/swift-ui/modifiers';
import { Image } from 'expo-image';
import { manipulateAsync, SaveFormat } from 'expo-image-manipulator';
import * as ImagePicker from 'expo-image-picker';
import { router, Stack, useFocusEffect } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Alert,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ThemedText } from '@/components/themed-text';
import { EmptyState } from '@/components/ui/empty-state';
import { GroupedRow, GroupedSection } from '@/components/ui/grouped-list';
import {
  type NativeMenuOption,
  NativeMenuPicker,
} from '@/components/ui/native-menu-picker';
import { NativeSpinner } from '@/components/ui/native-spinner';
import { BottomTabInset, Layout, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import {
  type AuthSession,
  changeYummyPassword,
  deleteYummyAvatar,
  fetchFullYummyAccount,
  type FullYummyAccount,
  patchYummyAccount,
  readAuthSession,
  type SocialProvider,
  subscribeAuthSession,
  unlinkYummySocial,
  updateYummyNickname,
  uploadYummyAvatar,
  type UserSex,
} from '@/utils/auth-storage';

const SEX_LABELS: Record<UserSex, string> = {
  0: 'Не указан',
  1: 'Мужской',
  2: 'Женский',
};

const SEX_OPTIONS: readonly NativeMenuOption<UserSex>[] = [
  { value: 0, label: 'Не указан' },
  { value: 1, label: 'Мужской' },
  { value: 2, label: 'Женский' },
];

export default function YummyAccountScreen() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [session, setSession] = useState<AuthSession | null>(() => readAuthSession());
  const token = session?.token;

  const [account, setAccount] = useState<FullYummyAccount | null>(null);
  const [loading, setLoading] = useState(Boolean(token));
  const [error, setError] = useState<string | null>(null);

  const [nicknameDraft, setNicknameDraft] = useState('');
  const [savingNickname, setSavingNickname] = useState(false);

  const [aboutDraft, setAboutDraft] = useState('');
  const [savingAbout, setSavingAbout] = useState(false);
  const [updatingAvatar, setUpdatingAvatar] = useState(false);

  const [showPasswordForm, setShowPasswordForm] = useState(false);
  const [oldPassword, setOldPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [savingPassword, setSavingPassword] = useState(false);
  const hasLoadedRef = useRef(false);

  useEffect(() => {
    return subscribeAuthSession((next) => {
      setSession(next);
      if (next?.user) {
        setAccount((prev) =>
          prev
            ? {
                ...prev,
                avatarUrl: next.user.avatarUrl,
                nickname: next.user.nickname || prev.nickname,
              }
            : prev,
        );
      }
    });
  }, []);

  const loadAccount = useCallback(async () => {
    if (!token) {
      setLoading(false);
      return;
    }
    if (!hasLoadedRef.current) {
      setLoading(true);
    }
    setError(null);
    try {
      const data = await fetchFullYummyAccount(token);
      const cachedUrl = readAuthSession()?.user.avatarUrl;
      if (data.avatarUrl && cachedUrl && cachedUrl.split('?')[0] === data.avatarUrl.split('?')[0]) {
        data.avatarUrl = cachedUrl;
      }
      hasLoadedRef.current = true;
      setAccount(data);
      setNicknameDraft(data.nickname);
      setAboutDraft(data.about);
    } catch (err) {
      if (!hasLoadedRef.current) {
        setError(err instanceof Error ? err.message : 'Не удалось загрузить профиль');
      }
    } finally {
      setLoading(false);
    }
  }, [token]);

  useFocusEffect(
    useCallback(() => {
      void loadAccount();
    }, [loadAccount]),
  );

  const handlePickFromGallery = useCallback(async () => {
    if (!token || !account || updatingAvatar) return;

    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) {
      Alert.alert(
        'Нет доступа к фото',
        'Разрешите AniPocket доступ к медиатеке в Настройках iPhone.',
      );
      return;
    }

    const picked = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: true,
      aspect: [1, 1],
      quality: 1,
    });
    if (picked.canceled || !picked.assets?.[0]?.uri) return;

    setUpdatingAvatar(true);
    try {
      // YummyAnime requires 250x250 px JPEG/PNG up to 2MB
      const resized = await manipulateAsync(
        picked.assets[0].uri,
        [{ resize: { width: 250, height: 250 } }],
        { compress: 0.9, format: SaveFormat.JPEG },
      );
      const blob = await (await fetch(resized.uri)).blob();
      const avatarUrl = await uploadYummyAvatar(token, account.id, blob);
      if (avatarUrl) {
        setAccount((prev) => (prev ? { ...prev, avatarUrl } : prev));
      }
    } catch (err) {
      Alert.alert('Ошибка', err instanceof Error ? err.message : 'Не удалось загрузить аватар');
    } finally {
      setUpdatingAvatar(false);
    }
  }, [account, token, updatingAvatar]);

  const handleDeleteAvatar = useCallback(() => {
    if (!token || !account || updatingAvatar) return;
    setUpdatingAvatar(true);
    void deleteYummyAvatar(token, account.id)
      .then(() => {
        setAccount((prev) => (prev ? { ...prev, avatarUrl: undefined } : prev));
      })
      .catch((err) => {
        Alert.alert('Ошибка', err instanceof Error ? err.message : 'Не удалось удалить аватар');
      })
      .finally(() => {
        setUpdatingAvatar(false);
      });
  }, [account, token, updatingAvatar]);

  const handleSaveNickname = useCallback(async () => {
    if (!token || !account || savingNickname) return;
    const cleaned = nicknameDraft.trim();
    if (cleaned.length < 3) {
      Alert.alert('Слишком короткий никнейм', 'Никнейм должен содержать минимум 3 символа.');
      return;
    }
    setSavingNickname(true);
    try {
      await updateYummyNickname(token, account.id, cleaned);
      setAccount({ ...account, nickname: cleaned });
      setNicknameDraft(cleaned);
    } catch (err) {
      setNicknameDraft(account.nickname);
      Alert.alert('Не удалось изменить никнейм', err instanceof Error ? err.message : 'Ошибка');
    } finally {
      setSavingNickname(false);
    }
  }, [account, nicknameDraft, savingNickname, token]);

  const handleSaveAbout = useCallback(async () => {
    if (!token || !account || savingAbout) return;
    setSavingAbout(true);
    try {
      const nextAbout = aboutDraft.trim();
      await patchYummyAccount(token, { about: nextAbout });
      setAccount({ ...account, about: nextAbout });
      setAboutDraft(nextAbout);
    } catch (err) {
      Alert.alert('Ошибка', err instanceof Error ? err.message : 'Не удалось сохранить');
    } finally {
      setSavingAbout(false);
    }
  }, [aboutDraft, account, savingAbout, token]);

  const handleSelectSex = useCallback(
    (picked: UserSex) => {
      if (!token || !account || picked === account.sex) return;
      const prev = account;
      setAccount({ ...account, sex: picked });
      void patchYummyAccount(token, { sex: picked }).catch((err) => {
        setAccount(prev);
        Alert.alert('Ошибка', err instanceof Error ? err.message : 'Не удалось сохранить');
      });
    },
    [account, token],
  );

  const handleToggleNotification = useCallback(
    (channel: 'tg' | 'vk', value: boolean) => {
      if (!token || !account) return;
      const prev = account;
      const nextNotifs = { ...account.notifications, [channel]: value };
      setAccount({ ...account, notifications: nextNotifs });
      void patchYummyAccount(token, { notifications: nextNotifs }).catch((err) => {
        setAccount(prev);
        Alert.alert('Ошибка', err instanceof Error ? err.message : 'Не удалось сохранить');
      });
    },
    [account, token],
  );

  const handleUnlinkSocial = useCallback(
    (provider: SocialProvider, label: string) => {
      if (!token || !account) return;
      Alert.alert(
        `Отвязать ${label}?`,
        `Вы сможете привязать ${label} снова в любое время на этом экране.`,
        [
          { text: 'Отмена', style: 'cancel' },
          {
            text: 'Отвязать',
            style: 'destructive',
            onPress: () => {
              void unlinkYummySocial(token, provider)
                .then(() => {
                  setAccount((prev) =>
                    prev
                      ? {
                          ...prev,
                          linked: { ...prev.linked, [provider]: undefined },
                          notifications:
                            provider === 'tg' || provider === 'vk'
                              ? { ...prev.notifications, [provider]: false }
                              : prev.notifications,
                        }
                      : prev,
                  );
                })
                .catch((err) => {
                  Alert.alert('Ошибка', err instanceof Error ? err.message : 'Не удалось отвязать');
                });
            },
          },
        ],
      );
    },
    [account, token],
  );

  const handlePressSocial = useCallback(
    (provider: SocialProvider, label: string, isLinked: boolean) => {
      if (isLinked) {
        handleUnlinkSocial(provider, label);
      } else {
        router.push({
          pathname: '/profile/oauth',
          params: { provider },
        });
      }
    },
    [handleUnlinkSocial],
  );

  const handleChangePassword = useCallback(async () => {
    if (!token || savingPassword) return;
    if (oldPassword.length === 0 || newPassword.length < 6) {
      Alert.alert('Проверьте пароль', 'Новый пароль должен быть не короче 6 символов.');
      return;
    }
    setSavingPassword(true);
    try {
      await changeYummyPassword(token, oldPassword, newPassword);
      setOldPassword('');
      setNewPassword('');
      setShowPasswordForm(false);
      Alert.alert('Пароль обновлён', 'Новый пароль успешно сохранён в вашем аккаунте YummyAnime.');
    } catch (err) {
      Alert.alert('Ошибка', err instanceof Error ? err.message : 'Не удалось сменить пароль');
    } finally {
      setSavingPassword(false);
    }
  }, [newPassword, oldPassword, savingPassword, token]);

  const initial = (account?.nickname?.trim()?.[0] ?? session?.user.nickname?.[0] ?? 'A').toUpperCase();
  const nicknameDirty = account !== null && nicknameDraft.trim() !== account.nickname.trim();
  const aboutDirty = account !== null && aboutDraft.trim() !== account.about.trim();

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      style={[styles.root, { backgroundColor: theme.background }]}>
      <StatusBar style="light" />
      <Stack.Screen options={{ title: '', headerLargeTitleEnabled: false }} />

      {!session ? (
        <EmptyState
          title="Вы не вошли в аккаунт"
          description="Войдите в аккаунт YummyAnime, чтобы управлять данными профиля."
        />
      ) : loading ? (
        <View style={styles.center}>
          <NativeSpinner />
        </View>
      ) : error || !account ? (
        <EmptyState
          title="Не удалось загрузить"
          description={error ?? 'Ошибка загрузки профиля'}
          systemImage="wifi.exclamationmark"
          actionLabel="Повторить"
          onAction={loadAccount}
        />
      ) : (
        <ScrollView
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          contentInsetAdjustmentBehavior="never"
          contentContainerStyle={[
            styles.scrollContent,
            {
              paddingTop: insets.top + 52,
              paddingBottom: insets.bottom + BottomTabInset + Spacing.five,
            },
          ]}>
          {/* Stationary large hero avatar + Liquid Glass camera Menu badge */}
          <View style={styles.heroAvatarBlock}>
            <View style={styles.avatarWrap}>
              {account.avatarUrl ? (
                <Image
                  source={{ uri: account.avatarUrl }}
                  style={styles.heroAvatar}
                  contentFit="cover"
                  cachePolicy="memory-disk"
                />
              ) : (
                <View style={styles.heroAvatarFallback}>
                  <ThemedText style={styles.heroAvatarLetter}>{initial}</ThemedText>
                </View>
              )}

              {updatingAvatar ? (
                <View style={styles.avatarSpinnerOverlay}>
                  <NativeSpinner />
                </View>
              ) : null}

              <Host style={styles.avatarEditBadge} colorScheme="dark" ignoreSafeArea="all">
                <Menu
                  label={
                    <SwiftImage
                      systemName="camera.fill"
                      size={16}
                      color="#FFFFFF"
                      modifiers={[
                        frame({ width: 38, height: 38 }),
                        glassEffect({
                          glass: { variant: 'regular', interactive: true },
                          shape: 'circle',
                        }),
                      ]}
                    />
                  }
                  modifiers={[menuStyle('button'), buttonStyle('plain'), menuIndicator('hidden')]}>
                  <Button
                    label="Выбрать из галереи"
                    systemImage="photo.on.rectangle"
                    onPress={() => void handlePickFromGallery()}
                  />
                  {account.avatarUrl ? (
                    <>
                      <Divider />
                      <Button
                        label="Удалить аватар"
                        systemImage="trash"
                        role="destructive"
                        onPress={handleDeleteAvatar}
                      />
                    </>
                  ) : null}
                </Menu>
              </Host>
            </View>

            <ThemedText type="title1" style={styles.heroNickname}>
              {account.nickname}
            </ThemedText>
          </View>

          {/* Identity & personal details */}
          <GroupedSection footer="Смена никнейма доступна, если разрешена правилами вашего аккаунта на YummyAnime. Поле «О себе» и пол видны в публичном профиле.">
            <View style={styles.nicknameRow}>
              <TextInput
                value={nicknameDraft}
                onChangeText={setNicknameDraft}
                placeholder="Никнейм"
                placeholderTextColor="rgba(235, 235, 245, 0.42)"
                autoCapitalize="none"
                autoCorrect={false}
                keyboardAppearance="dark"
                selectionColor={theme.tint}
                style={[styles.inlineInput, { color: theme.text }]}
              />
              {nicknameDirty && (
                <Pressable
                  onPress={handleSaveNickname}
                  disabled={savingNickname}
                  style={({ pressed }) => [styles.inlineSaveChip, pressed && styles.pressed]}>
                  {savingNickname ? (
                    <NativeSpinner />
                  ) : (
                    <ThemedText type="footnote" style={{ color: theme.tint, fontWeight: '600' }}>
                      Сохранить
                    </ThemedText>
                  )}
                </Pressable>
              )}
            </View>
            <View style={styles.separator} />

            <View style={styles.aboutWrap}>
              <TextInput
                value={aboutDraft}
                onChangeText={setAboutDraft}
                placeholder="О себе"
                placeholderTextColor="rgba(235, 235, 245, 0.42)"
                multiline
                keyboardAppearance="dark"
                selectionColor={theme.tint}
                style={[styles.aboutInput, { color: theme.text }]}
              />
              {aboutDirty && (
                <Pressable
                  onPress={handleSaveAbout}
                  disabled={savingAbout}
                  style={({ pressed }) => [styles.saveChip, pressed && styles.pressed]}>
                  {savingAbout ? (
                    <NativeSpinner />
                  ) : (
                    <ThemedText type="footnote" style={{ color: theme.tint, fontWeight: '600' }}>
                      Сохранить
                    </ThemedText>
                  )}
                </Pressable>
              )}
            </View>
            <View style={styles.separator} />

            <GroupedRow
              title="Пол"
              isLast
              rightElement={
                <NativeMenuPicker
                  selectedValue={account.sex}
                  selectedLabel={SEX_LABELS[account.sex]}
                  options={SEX_OPTIONS}
                  onSelect={handleSelectSex}
                />
              }
            />
          </GroupedSection>

          {/* Linked external accounts — clickable for both OAuth linking & API unlinking */}
          <GroupedSection footer="Нажмите, чтобы привязать через OAuth YummyAnime или отвязать сервис. Привязка Telegram или VK открывает уведомления о новых сериях.">
            <GroupedRow
              title="Shikimori"
              showChevron
              onPress={() => handlePressSocial('shiki', 'Shikimori', Boolean(account.linked.shiki))}
              rightElement={
                <ThemedText
                  type="body"
                  style={{ color: account.linked.shiki ? theme.textSecondary : theme.tint }}>
                  {account.linked.shiki ?? 'Привязать'}
                </ThemedText>
              }
            />
            <GroupedRow
              title="Telegram"
              showChevron
              onPress={() => handlePressSocial('tg', 'Telegram', Boolean(account.linked.tg))}
              rightElement={
                <ThemedText
                  type="body"
                  style={{ color: account.linked.tg ? theme.textSecondary : theme.tint }}>
                  {account.linked.tg ? `@${account.linked.tg}` : 'Привязать'}
                </ThemedText>
              }
            />
            <GroupedRow
              title="VK"
              showChevron
              onPress={() => handlePressSocial('vk', 'VK', Boolean(account.linked.vk))}
              rightElement={
                <ThemedText
                  type="body"
                  style={{ color: account.linked.vk ? theme.textSecondary : theme.tint }}>
                  {account.linked.vk ? `id${account.linked.vk}` : 'Привязать'}
                </ThemedText>
              }
            />
            <GroupedRow
              title="Discord"
              showChevron
              isLast
              onPress={() =>
                handlePressSocial('discord', 'Discord', Boolean(account.linked.discord))
              }
              rightElement={
                <ThemedText
                  type="body"
                  style={{ color: account.linked.discord ? theme.textSecondary : theme.tint }}>
                  {account.linked.discord ? 'Привязан' : 'Привязать'}
                </ThemedText>
              }
            />
          </GroupedSection>

          {/* YummyAnime notifications — only shown for messengers actually linked to the account */}
          {(account.linked.tg || account.linked.vk) && (
            <GroupedSection footer="Серверные уведомления YummyAnime о выходе новых серий через привязанные мессенджеры.">
              {account.linked.tg ? (
                <GroupedRow
                  title="Уведомления в Telegram"
                  isLast={!account.linked.vk}
                  rightElement={
                    <Switch
                      value={account.notifications.tg}
                      onValueChange={(v) => handleToggleNotification('tg', v)}
                    />
                  }
                />
              ) : null}
              {account.linked.vk ? (
                <GroupedRow
                  title="Уведомления в VK"
                  isLast
                  rightElement={
                    <Switch
                      value={account.notifications.vk}
                      onValueChange={(v) => handleToggleNotification('vk', v)}
                    />
                  }
                />
              ) : null}
            </GroupedSection>
          )}

          {/* Password change (PATCH /profile/password) */}
          <GroupedSection>
            <GroupedRow
              title="Сменить пароль"
              tone="accent"
              isLast={!showPasswordForm}
              onPress={() => setShowPasswordForm((v) => !v)}
            />
            {showPasswordForm && (
              <>
                <View style={styles.fieldRow}>
                  <TextInput
                    value={oldPassword}
                    onChangeText={setOldPassword}
                    placeholder="Текущий пароль"
                    placeholderTextColor="rgba(235, 235, 245, 0.42)"
                    secureTextEntry
                    autoCapitalize="none"
                    keyboardAppearance="dark"
                    selectionColor={theme.tint}
                    style={[styles.input, { color: theme.text }]}
                  />
                </View>
                <View style={styles.separator} />
                <View style={styles.fieldRow}>
                  <TextInput
                    value={newPassword}
                    onChangeText={setNewPassword}
                    placeholder="Новый пароль (от 6 символов)"
                    placeholderTextColor="rgba(235, 235, 245, 0.42)"
                    secureTextEntry
                    autoCapitalize="none"
                    keyboardAppearance="dark"
                    selectionColor={theme.tint}
                    style={[styles.input, { color: theme.text }]}
                  />
                </View>
                <View style={styles.separator} />
                <GroupedRow
                  title={savingPassword ? 'Сохранение…' : 'Обновить пароль'}
                  tone="accent"
                  isLast
                  onPress={handleChangePassword}
                />
              </>
            )}
          </GroupedSection>
        </ScrollView>
      )}
    </KeyboardAvoidingView>
  );
}

const AVATAR_SIZE = 148;

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  scrollContent: {
    paddingHorizontal: Layout.screenGutter,
    gap: 24,
  },
  heroAvatarBlock: {
    alignItems: 'center',
    gap: 8,
    paddingTop: 4,
    paddingBottom: 2,
  },
  avatarWrap: {
    width: AVATAR_SIZE,
    height: AVATAR_SIZE,
    position: 'relative',
    marginBottom: 6,
  },
  avatarSpinnerOverlay: {
    ...StyleSheet.absoluteFill,
    borderRadius: AVATAR_SIZE / 2,
    backgroundColor: 'rgba(0, 0, 0, 0.45)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroAvatar: {
    width: AVATAR_SIZE,
    height: AVATAR_SIZE,
    borderRadius: AVATAR_SIZE / 2,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.16)',
  },
  heroAvatarFallback: {
    width: AVATAR_SIZE,
    height: AVATAR_SIZE,
    borderRadius: AVATAR_SIZE / 2,
    backgroundColor: '#8B97C2',
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroAvatarLetter: {
    fontSize: 64,
    lineHeight: 72,
    fontWeight: '700',
    color: '#FFFFFF',
  },
  avatarEditBadge: {
    position: 'absolute',
    right: 4,
    bottom: 4,
    width: 38,
    height: 38,
  },
  heroNickname: {
    textAlign: 'center',
  },
  nicknameRow: {
    minHeight: 54,
    paddingHorizontal: 18,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  inlineInput: {
    flex: 1,
    fontSize: 17,
    paddingVertical: 12,
  },
  aboutWrap: {
    paddingHorizontal: 18,
    paddingVertical: 12,
    gap: 8,
  },
  aboutInput: {
    fontSize: 16,
    lineHeight: 22,
    minHeight: 54,
    textAlignVertical: 'top',
  },
  inlineSaveChip: {
    alignSelf: 'center',
    justifyContent: 'center',
    paddingVertical: 6,
    paddingHorizontal: 2,
  },
  saveChip: {
    alignSelf: 'flex-end',
    paddingVertical: 4,
    paddingHorizontal: 2,
  },
  fieldRow: {
    minHeight: 52,
    paddingHorizontal: 18,
    justifyContent: 'center',
  },
  input: {
    fontSize: 17,
    paddingVertical: 10,
  },
  separator: {
    height: StyleSheet.hairlineWidth,
    backgroundColor: 'rgba(84, 84, 88, 0.48)',
    marginLeft: 18,
  },
  pressed: {
    opacity: 0.72,
  },
});
