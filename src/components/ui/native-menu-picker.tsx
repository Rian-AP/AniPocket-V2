import {
  Button,
  Divider,
  Host,
  HStack,
  Image as SwiftImage,
  Menu,
  Text as SwiftText,
} from '@expo/ui/swift-ui';
import {
  buttonStyle,
  font,
  foregroundStyle,
  menuIndicator,
  menuStyle,
} from '@expo/ui/swift-ui/modifiers';
import type { SFSymbol } from 'expo-symbols';
import { memo } from 'react';

export interface NativeMenuOption<T extends string | number = string> {
  value: T;
  label: string;
  systemImage?: SFSymbol;
  destructive?: boolean;
}

type NativeMenuPickerProps<T extends string | number> = {
  selectedValue: T;
  selectedLabel: string;
  options: readonly NativeMenuOption<T>[];
  onSelect: (value: T) => void;
};

/**
 * Native Apple iOS 27 Liquid Glass dropdown `Menu` picker with checkmarks & `chevron.up.chevron.down`
 * for GroupedRow right-hand selectors ("Пол", "Видимость списков", etc.).
 */
export const NativeMenuPicker = memo(function NativeMenuPicker<T extends string | number>({
  selectedValue,
  selectedLabel,
  options,
  onSelect,
}: NativeMenuPickerProps<T>) {
  return (
    <Host matchContents colorScheme="dark" ignoreSafeArea="all">
      <Menu
        label={
          <HStack spacing={6}>
            <SwiftText
              modifiers={[
                font({ size: 17, weight: 'regular' }),
                foregroundStyle('rgba(235, 235, 245, 0.6)'),
              ]}>
              {selectedLabel}
            </SwiftText>
            <SwiftImage
              systemName="chevron.up.chevron.down"
              size={12}
              color="rgba(235, 235, 245, 0.4)"
            />
          </HStack>
        }
        modifiers={[menuStyle('button'), buttonStyle('plain'), menuIndicator('hidden')]}>
        {options.map((opt) => (
          <Button
            key={String(opt.value)}
            label={opt.label}
            systemImage={
              opt.value === selectedValue ? 'checkmark' : opt.systemImage
            }
            role={opt.destructive ? 'destructive' : undefined}
            onPress={() => {
              if (opt.value !== selectedValue) {
                onSelect(opt.value);
              }
            }}
          />
        ))}
      </Menu>
    </Host>
  );
}) as <T extends string | number>(props: NativeMenuPickerProps<T>) => React.JSX.Element;

export interface NativeActionMenuItem {
  id: string;
  label: string;
  systemImage?: SFSymbol;
  destructive?: boolean;
  dividerBefore?: boolean;
  onPress: () => void;
}

type NativeActionMenuTextProps = {
  label: string;
  color: string;
  items: readonly NativeActionMenuItem[];
};

/**
 * Native Apple iOS 27 Liquid Glass action `Menu` triggered by a tinted text label (e.g. "Изменить фото").
 */
export const NativeActionMenuText = memo(function NativeActionMenuText({
  label,
  color,
  items,
}: NativeActionMenuTextProps) {
  return (
    <Host matchContents colorScheme="dark" ignoreSafeArea="all">
      <Menu
        label={
          <SwiftText
            modifiers={[font({ size: 15, weight: 'medium' }), foregroundStyle(color)]}>
            {label}
          </SwiftText>
        }
        modifiers={[menuStyle('button'), buttonStyle('plain'), menuIndicator('hidden')]}>
        {items.map((item) => (
          <MenuItemWithOptionalDivider key={item.id} item={item} />
        ))}
      </Menu>
    </Host>
  );
});

function MenuItemWithOptionalDivider({ item }: { item: NativeActionMenuItem }) {
  if (item.dividerBefore) {
    return (
      <>
        <Divider />
        <Button
          label={item.label}
          systemImage={item.systemImage}
          role={item.destructive ? 'destructive' : undefined}
          onPress={item.onPress}
        />
      </>
    );
  }
  return (
    <Button
      label={item.label}
      systemImage={item.systemImage}
      role={item.destructive ? 'destructive' : undefined}
      onPress={item.onPress}
    />
  );
}
