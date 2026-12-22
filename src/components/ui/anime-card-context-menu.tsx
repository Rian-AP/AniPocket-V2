import { Button, ContextMenu, Host, Menu, RNHostView } from '@expo/ui/swift-ui';
import { contentShape, frame, onTapGesture, shapes } from '@expo/ui/swift-ui/modifiers';
import { memo, type ReactElement, useCallback, useMemo, useRef } from 'react';
import { Platform, Pressable, Share } from 'react-native';

import { Layout, Radii } from '@/constants/theme';
import { YUMMY_LISTS, type YummyListId } from '@/utils/library-store';

import { getAppleTVContextMenuView } from '../../../modules/local-hls-server';

type AnimeCardContextMenuProps = {
  animeId: number;
  animeUrl?: string;
  title: string;
  subtitle?: string;
  posterUri: string;
  width?: number;
  height?: number;
  isInWatchlist?: boolean;
  currentListId?: YummyListId | null;
  isFav?: boolean;
  onOpen?: () => void;
  onToggleWatchlist?: () => void;
  onSelectList?: (listId: YummyListId) => void;
  onToggleFav?: () => void;
  onRemoveFromLibrary?: () => void;
  children: ReactElement;
};

/**
 * Native Apple iOS 27 card context menu + 0ms tap:
 * - Uses pure UIKit `AppleTVContextMenuView` (`UIContextMenuInteraction` + `UITapGestureRecognizer`)
 *   for zero `UIHostingController` / SwiftUI overhead during fast vertical/horizontal scrolling.
 * - `UIMenu` is built lazily ONLY on long-press, keeping 60/120fps scrolling butter-smooth.
 * - Falls back to SwiftUI `ContextMenu` if running on an older native binary.
 */
export const AnimeCardContextMenu = memo(function AnimeCardContextMenu({
  animeUrl,
  title,
  width = Layout.posterCardWidth,
  height = Layout.posterCardHeight,
  isInWatchlist = false,
  currentListId,
  isFav = false,
  onOpen,
  onToggleWatchlist,
  onSelectList,
  onToggleFav,
  onRemoveFromLibrary,
  children,
}: AnimeCardContextMenuProps) {
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;
  const hasOnOpen = Boolean(onOpen);

  const handleShare = useCallback(() => {
    const shareUrl = animeUrl
      ? `https://ru.yummyani.me/catalog/item/${animeUrl}`
      : `https://ru.yummyani.me/`;
    void Share.share({
      title,
      message: `${title}\n${shareUrl}`,
      url: shareUrl,
    });
  }, [animeUrl, title]);

  const handleNativeTap = useCallback(() => {
    onOpenRef.current?.();
  }, []);

  const handleNativeMenuAction = useCallback(
    (event: {
      nativeEvent: {
        action: 'open' | 'selectList' | 'toggleWatchlist' | 'toggleFav' | 'share' | 'remove';
        listId?: number;
      };
    }) => {
      const { action, listId } = event.nativeEvent;
      if (action === 'open') {
        onOpenRef.current?.();
      } else if (action === 'selectList' && typeof listId === 'number') {
        onSelectList?.(listId as YummyListId);
      } else if (action === 'toggleWatchlist') {
        onToggleWatchlist?.();
      } else if (action === 'toggleFav') {
        onToggleFav?.();
      } else if (action === 'share') {
        handleShare();
      } else if (action === 'remove') {
        onRemoveFromLibrary?.();
      }
    },
    [handleShare, onRemoveFromLibrary, onSelectList, onToggleFav, onToggleWatchlist],
  );

  const hostModifiers = useMemo(
    () => [
      contentShape(
        shapes.roundedRectangle({ cornerRadius: Radii.card, roundedCornerStyle: 'continuous' }),
        'interaction',
      ),
      ...(hasOnOpen ? [onTapGesture(() => onOpenRef.current?.())] : []),
    ],
    [hasOnOpen],
  );

  if (Platform.OS !== 'ios') {
    return onOpen ? <Pressable onPress={onOpen}>{children}</Pressable> : children;
  }

  const NativeContextMenu = getAppleTVContextMenuView();
  if (NativeContextMenu) {
    return (
      <NativeContextMenu
        style={{ width, height }}
        cornerRadius={Radii.card}
        hasOpen={hasOnOpen}
        hasSelectList={Boolean(onSelectList)}
        currentListId={currentListId ?? -1}
        hasToggleWatchlist={Boolean(onToggleWatchlist)}
        isInWatchlist={isInWatchlist}
        hasToggleFav={Boolean(onToggleFav)}
        isFav={isFav}
        hasRemoveFromLibrary={Boolean(onRemoveFromLibrary)}
        onTap={handleNativeTap}
        onMenuAction={handleNativeMenuAction}>
        {children}
      </NativeContextMenu>
    );
  }

  return (
    <Host
      style={{ width, height }}
      colorScheme="dark"
      ignoreSafeArea="all"
      modifiers={hostModifiers}>
      <ContextMenu modifiers={[frame({ width, height })]}>
        <ContextMenu.Trigger>
          <RNHostView>{children}</RNHostView>
        </ContextMenu.Trigger>

        <ContextMenu.Items>
          <Button
            label="Перейти к аниме"
            systemImage="info.circle"
            onPress={() => onOpen?.()}
          />
          {onSelectList ? (
            <Menu label="Статус списка" systemImage="list.bullet">
              {YUMMY_LISTS.map((list) => (
                <Button
                  key={list.id}
                  label={list.title}
                  systemImage={currentListId === list.id ? 'checkmark' : (list.symbol as never)}
                  onPress={() => onSelectList(list.id)}
                />
              ))}
            </Menu>
          ) : (
            <Button
              label={isInWatchlist ? 'Убрать из Моего списка' : 'Добавить в Мой список'}
              systemImage={isInWatchlist ? 'minus.circle' : 'plus.circle'}
              onPress={() => onToggleWatchlist?.()}
            />
          )}
          {onToggleFav && (
            <Button
              label={isFav ? 'Убрать из избранного' : 'В избранное'}
              systemImage={isFav ? 'heart.slash' : 'heart'}
              onPress={onToggleFav}
            />
          )}
          <Button
            label="Поделиться"
            systemImage="square.and.arrow.up"
            onPress={handleShare}
          />
          {onRemoveFromLibrary && (
            <Button
              label="Убрать из медиатеки"
              systemImage="trash"
              role="destructive"
              onPress={onRemoveFromLibrary}
            />
          )}
        </ContextMenu.Items>
      </ContextMenu>
    </Host>
  );
});
