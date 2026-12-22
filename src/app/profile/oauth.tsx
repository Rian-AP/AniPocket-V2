import { GlassView } from 'expo-glass-effect';
import { router, useLocalSearchParams } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import { SymbolView } from 'expo-symbols';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Alert, Pressable, StyleSheet, View } from 'react-native';
import { WebView, type WebViewNavigation } from 'react-native-webview';
import type { ShouldStartLoadRequest } from 'react-native-webview/lib/WebViewTypes';

import { ThemedText } from '@/components/themed-text';
import { EmptyState } from '@/components/ui/empty-state';
import { NativeSpinner } from '@/components/ui/native-spinner';
import { useTheme } from '@/hooks/use-theme';
import {
  getOAuthState,
  linkYummySocial,
  readAuthSession,
  type SocialProvider,
} from '@/utils/auth-storage';

const PROVIDER_TITLES: Record<SocialProvider, string> = {
  shiki: 'Привязать Shikimori',
  tg: 'Привязать Telegram',
  vk: 'Привязать VK',
  discord: 'Привязать Discord',
};

const SHIKI_CLIENT_ID = 'LqS4zn7Mp2dQM1tq_WVvASb8SUhO5b9lhSYpWJF_lUc';
const DISCORD_CLIENT_ID = '1140596411956744202';
const VK_CLIENT_ID = '51869388';
const VK_CODE_CHALLENGE = 'dhz9Tsame7XZPtgmaQ5hwk9b49X2AbOk2hoKMZvLAAY';
const TG_BOT_ID = '5676305505';

function decodeBase64Json(b64: string): Record<string, unknown> | null {
  try {
    const normalized = b64.replace(/-/g, '+').replace(/_/g, '/');
    const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
    const decoded = atob(padded);
    const bytes = Uint8Array.from(decoded, (c) => c.charCodeAt(0));
    const text = new TextDecoder('utf-8').decode(bytes);
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export default function SocialOAuthModal() {
  const theme = useTheme();
  const params = useLocalSearchParams<{ provider?: string }>();
  const provider = (params.provider as SocialProvider) || 'shiki';

  const [session] = useState(() => readAuthSession());
  const token = session?.token;

  const [authUrl, setAuthUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [linking, setLinking] = useState(false);
  const handledRef = useRef(false);

  useEffect(() => {
    if (!token) {
      setError('Войдите в аккаунт YummyAnime, чтобы привязать сервис');
      return;
    }

    let cancelled = false;

    const buildUrl = async () => {
      try {
        if (provider === 'shiki') {
          const redirect = encodeURIComponent('https://ru.yummyani.me/login/shiki');
          const url =
            `https://shikimori.io/oauth/authorize?client_id=${SHIKI_CLIENT_ID}` +
            `&redirect_uri=${redirect}&response_type=code&scope=user_rates+email`;
          if (!cancelled) setAuthUrl(url);
          return;
        }

        if (provider === 'tg') {
          const qs = new URLSearchParams({
            bot_id: TG_BOT_ID,
            origin: 'https://ru.yummyani.me',
            return_to: 'https://ru.yummyani.me/',
            lang: 'ru',
            request_access: 'write',
          }).toString();
          if (!cancelled) setAuthUrl(`https://oauth.telegram.org/auth?${qs}`);
          return;
        }

        if (provider === 'discord') {
          const state = await getOAuthState(token, 'discord');
          const qs = new URLSearchParams({
            client_id: DISCORD_CLIENT_ID,
            redirect_uri: 'https://ru.yummyani.me/login/discord',
            response_type: 'code',
            scope: 'identify email guilds.join role_connections.write',
            state,
          }).toString();
          if (!cancelled) setAuthUrl(`https://discord.com/api/oauth2/authorize?${qs}`);
          return;
        }

        if (provider === 'vk') {
          const state = await getOAuthState(token, 'vk');
          const redirect = encodeURIComponent('https://ru.yummyani.me/login-vk');
          const url =
            `https://id.vk.com/authorize?response_type=code&client_id=${VK_CLIENT_ID}` +
            `&redirect_uri=${redirect}&state=${encodeURIComponent(state)}` +
            `&code_challenge=${VK_CODE_CHALLENGE}&code_challenge_method=S256&scheme=dark`;
          if (!cancelled) setAuthUrl(url);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Не удалось открыть авторизацию');
        }
      }
    };

    void buildUrl();
    return () => {
      cancelled = true;
    };
  }, [provider, token]);

  const tryInterceptCallback = useCallback(
    (url: string): boolean => {
      if (!token || handledRef.current) return false;

      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        return false;
      }

      if (parsed.hostname !== 'ru.yummyani.me' && parsed.hostname !== 'yummyani.me') {
        return false;
      }

      let payload: Record<string, unknown> | null = null;

      if (provider === 'shiki' && parsed.pathname.startsWith('/login/shiki')) {
        const code = parsed.searchParams.get('code');
        if (code) payload = { code };
      } else if (provider === 'discord' && parsed.pathname.startsWith('/login/discord')) {
        const code = parsed.searchParams.get('code');
        const state = parsed.searchParams.get('state');
        if (code) payload = { code, ...(state ? { state } : {}) };
      } else if (provider === 'vk' && parsed.pathname.startsWith('/login-vk')) {
        const code = parsed.searchParams.get('code');
        const state = parsed.searchParams.get('state');
        const device_id = parsed.searchParams.get('device_id');
        if (code) {
          payload = {
            code,
            ...(state ? { state } : {}),
            ...(device_id ? { device_id } : {}),
          };
        }
      } else if (provider === 'tg' && parsed.hash.includes('tgAuthResult=')) {
        const rawB64 = parsed.hash.split('tgAuthResult=')[1]?.split('&')[0];
        if (rawB64) {
          payload = decodeBase64Json(decodeURIComponent(rawB64));
        }
      }

      if (!payload) return false;

      handledRef.current = true;
      setLinking(true);
      void linkYummySocial(token, provider, payload)
        .then(() => {
          router.back();
        })
        .catch((err) => {
          setLinking(false);
          handledRef.current = false;
          Alert.alert(
            'Не удалось привязать',
            err instanceof Error ? err.message : 'Попробуйте снова',
          );
        });

      return true;
    },
    [provider, token],
  );

  const handleShouldStartLoad = useCallback(
    (request: ShouldStartLoadRequest) => {
      if (tryInterceptCallback(request.url)) {
        return false;
      }
      return true;
    },
    [tryInterceptCallback],
  );

  const handleNavStateChange = useCallback(
    (navState: WebViewNavigation) => {
      if (navState.url) {
        tryInterceptCallback(navState.url);
      }
    },
    [tryInterceptCallback],
  );

  return (
    <View style={[styles.root, { backgroundColor: '#121214' }]}>
      <StatusBar style="light" />

      <View style={styles.header}>
        <ThemedText type="headline" style={styles.headerTitle}>
          {PROVIDER_TITLES[provider] ?? 'Привязать аккаунт'}
        </ThemedText>

        <Pressable
          onPress={() => router.back()}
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

      {error ? (
        <EmptyState title="Ошибка" description={error} />
      ) : !authUrl || linking ? (
        <View style={styles.center}>
          <NativeSpinner />
        </View>
      ) : (
        <WebView
          source={{ uri: authUrl }}
          style={[styles.webview, { backgroundColor: theme.background }]}
          onShouldStartLoadWithRequest={handleShouldStartLoad}
          onNavigationStateChange={handleNavStateChange}
          sharedCookiesEnabled
          thirdPartyCookiesEnabled
          startInLoadingState
          renderLoading={() => (
            <View style={[StyleSheet.absoluteFill, styles.loadingOverlay]}>
              <NativeSpinner />
            </View>
          )}
        />
      )}
    </View>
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
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  webview: {
    flex: 1,
  },
  loadingOverlay: {
    backgroundColor: '#121214',
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: {
    opacity: 0.78,
  },
});
