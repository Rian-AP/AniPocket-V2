# AniPocket

Нативное мобильное приложение для просмотра аниме (YummyAnime API) на React Native / Expo.

## Готовый релиз (iOS)

- Подписанный Release-билд: [`releases/AniPocket.ipa`](releases/AniPocket.ipa) (автономный, со встроенным `main.jsbundle`, не требует Metro).

## Структура проекта

- `src/app/` — экраны Expo Router (Главная, Медиатека, Поиск, Загрузки, Профиль, Настройки).
- `src/api/` — клиент YummyAnime API, поиск и резолверы потоков (Kodik, CDNVideoHub, Aksor, VK).
- `src/components/` — нативный UI в стиле Apple TV / iOS (`#0A84FF`), видеоплеер, контекстные меню, карточки.
- `src/utils/` — локальные сторы (история, медиатека, оффлайн-загрузки, кэш).
- `modules/local-hls-server/` — локальный нативный Expo-модуль (iOS Swift/UIKit: локальный HLS-прокси, фоновый загрузчик, HTTP/3 клиент, `UIContextMenu`, анимация загрузки).
- `ios/` — нативный Xcode-проект (включая `AniPocket.icon` и Liquid Glass `SplashScreen.storyboard`).
- `patches/` — патчи `patch-package` для `expo-modules-autolinking` и `react-native-screens`.

## Запуск на macOS (iOS)

```bash
npm install
cd ios && pod install && cd ..
npx expo run:ios --device
```

Сборка автономного Release:

```bash
npx expo run:ios --device --configuration Release
```

## Подготовка к портированию на Android (Windows)

```bash
npm install
npx expo prebuild --platform android
npx expo run:android
```

Что потребуется адаптировать под Android:
- `modules/local-hls-server/android/` — Android-реализация локального HLS-прокси и фонового загрузчика (на iOS реализовано в `modules/local-hls-server/ios/`).
- Нативные iOS-обёртки (`@expo/ui/swift-ui`, `AppleTVContextMenuView`, `AppleTVDownloadRingView`, `expo-router/unstable-native-tabs`) — добавить Android-аналоги или кроссплатформенные ветки по `Platform.OS`.
