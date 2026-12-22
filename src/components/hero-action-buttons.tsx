import { GlassView } from 'expo-glass-effect';
import { SymbolView } from 'expo-symbols';
import { memo, useEffect, useRef } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import Animated, {
  cancelAnimation,
  Easing,
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withSpring,
  withTiming,
} from 'react-native-reanimated';

import { ThemedText } from '@/components/themed-text';

type HeroActionButtonsProps = {
  animeId: number;
  isInWatchlist: boolean;
  onPressWatch?: () => void;
  onToggleWatchlist: (animeId: number) => void;
};

// 24x24 icon geometry matching Apple SF Symbols stroke weight & rounded caps
const ICON_BOX = 24;
const STROKE = 2.3;
const HALF_STROKE = STROKE / 2;

// Plus (+) spans 3..21 (18pt) centered at (12, 12); each half-arm extends from tip to center + cap
const PLUS_INSET = 3;
const PLUS_ARM_LEN = ICON_BOX / 2 - PLUS_INSET + HALF_STROKE; // 10.15pt

// Checkmark (✓) points on 24x24 canvas: P0(4.5, 13.0) -> P1(9.6, 18.1) -> P2(19.5, 6.2)
const CHECK_LEG1_LEN = 7.21 + STROKE; // 9.51pt
const CHECK_LEG1_LEFT = 7.05 - CHECK_LEG1_LEN / 2;
const CHECK_LEG1_TOP = 15.55 - HALF_STROKE;

const CHECK_LEG2_LEN = 15.48 + STROKE; // 17.78pt
const CHECK_LEG2_LEFT = 14.55 - CHECK_LEG2_LEN / 2;
const CHECK_LEG2_TOP = 12.15 - HALF_STROKE;

const DRAW_EASING = Easing.bezier(0.25, 0.1, 0.25, 1.0);
const DRAW_OUT_EASING = Easing.bezier(0.22, 1.0, 0.36, 1.0);

/**
 * Apple TV iOS 27 Hero CTA buttons:
 * - "Смотреть": crisp white capsule with pure opacity highlight (NO scale shrinking)
 * - "+" / "✓": Liquid Glass circular button where "+" erases from the center outward
 *   and "✓" draws smoothly along its stroke (pure 120fps GPU transforms)
 */
export const HeroActionButtons = memo(function HeroActionButtons({
  animeId,
  isInWatchlist,
  onPressWatch,
  onToggleWatchlist,
}: HeroActionButtonsProps) {
  // "Смотреть" — opacity highlight only, zero scaling
  const watchOpacity = useSharedValue(1);

  // "+" / "✓" — asymmetric Apple TV animation:
  //   Add (+ -> ✓):    "+" erases from center outward, then "✓" draws along its stroke
  //   Remove (✓ -> +): "✓" erases itself, then "+" zooms/pops back in from center
  const addScale = useSharedValue(1);
  const plusErase = useSharedValue(isInWatchlist ? 1 : 0);
  const plusZoom = useSharedValue(isInWatchlist ? 0 : 1);
  const checkDraw = useSharedValue(isInWatchlist ? 1 : 0);
  const prevAnimeIdRef = useRef(animeId);

  useEffect(() => {
    cancelAnimation(plusErase);
    cancelAnimation(plusZoom);
    cancelAnimation(checkDraw);

    if (prevAnimeIdRef.current !== animeId) {
      prevAnimeIdRef.current = animeId;
      plusErase.value = isInWatchlist ? 1 : 0;
      plusZoom.value = isInWatchlist ? 0 : 1;
      checkDraw.value = isInWatchlist ? 1 : 0;
      return;
    }

    if (isInWatchlist) {
      // + -> ✓: smoothly erase "+" from center outward, then draw "✓"
      plusZoom.value = 1;
      plusErase.value = 0;
      checkDraw.value = 0;
      plusErase.value = withTiming(1, { duration: 230, easing: DRAW_EASING });
      checkDraw.value = withDelay(
        185,
        withTiming(1, { duration: 300, easing: DRAW_OUT_EASING }),
      );
    } else {
      // ✓ -> +: smoothly erase "✓", then softly zoom "+" back in
      checkDraw.value = withTiming(0, { duration: 230, easing: DRAW_EASING });
      plusErase.value = 0;
      plusZoom.value = 0;
      plusZoom.value = withDelay(
        195,
        withSpring(1, { damping: 16, stiffness: 250 }),
      );
    }
  }, [animeId, isInWatchlist, plusErase, plusZoom, checkDraw]);

  const watchAnimatedStyle = useAnimatedStyle(() => ({
    opacity: watchOpacity.value,
  }));

  const addContainerStyle = useAnimatedStyle(() => ({
    transform: [{ scale: addScale.value }],
  }));

  // Zoom wrapper for "+" (used when removing ✓ -> +)
  const plusGroupStyle = useAnimatedStyle(() => {
    const scale = interpolate(plusZoom.value, [0, 1], [0.35, 1], Extrapolation.CLAMP);
    const opacity = interpolate(plusZoom.value, [0, 0.35], [0, 1], Extrapolation.CLAMP);
    return {
      opacity,
      transform: [{ scale }],
    };
  });

  // Plus arms erase from the center (12, 12) outward toward all 4 tips
  const plusTopStyle = useAnimatedStyle(() => {
    const erase = plusErase.value;
    const opacity = interpolate(erase, [0.85, 1], [1, 0], Extrapolation.CLAMP);
    return {
      opacity,
      transform: [{ translateY: -PLUS_ARM_LEN * erase }],
    };
  });

  const plusBottomStyle = useAnimatedStyle(() => {
    const erase = plusErase.value;
    const opacity = interpolate(erase, [0.85, 1], [1, 0], Extrapolation.CLAMP);
    return {
      opacity,
      transform: [{ translateY: PLUS_ARM_LEN * erase }],
    };
  });

  const plusLeftStyle = useAnimatedStyle(() => {
    const erase = plusErase.value;
    const opacity = interpolate(erase, [0.85, 1], [1, 0], Extrapolation.CLAMP);
    return {
      opacity,
      transform: [{ translateX: -PLUS_ARM_LEN * erase }],
    };
  });

  const plusRightStyle = useAnimatedStyle(() => {
    const erase = plusErase.value;
    const opacity = interpolate(erase, [0.85, 1], [1, 0], Extrapolation.CLAMP);
    return {
      opacity,
      transform: [{ translateX: PLUS_ARM_LEN * erase }],
    };
  });

  // Checkmark draws continuously along Leg 1 (0 -> 0.40) then Leg 2 (0.36 -> 1.0), and erases in reverse
  const checkLeg1Style = useAnimatedStyle(() => {
    const draw = interpolate(checkDraw.value, [0, 0.4], [0, 1], Extrapolation.CLAMP);
    const opacity = draw > 0.01 ? 1 : 0;
    return {
      opacity,
      transform: [{ translateX: -CHECK_LEG1_LEN * (1 - draw) }],
    };
  });

  const checkLeg2Style = useAnimatedStyle(() => {
    const draw = interpolate(checkDraw.value, [0.36, 1], [0, 1], Extrapolation.CLAMP);
    const opacity = draw > 0.01 ? 1 : 0;
    return {
      opacity,
      transform: [{ translateX: -CHECK_LEG2_LEN * (1 - draw) }],
    };
  });

  const handleWatchPressIn = () => {
    watchOpacity.value = withTiming(0.76, { duration: 115, easing: DRAW_EASING });
  };

  const handleWatchPressOut = () => {
    watchOpacity.value = withTiming(1, { duration: 220, easing: DRAW_EASING });
  };

  const handleAddPressIn = () => {
    addScale.value = withSpring(0.92, { damping: 20, stiffness: 340 });
  };

  const handleAddPressOut = () => {
    addScale.value = withSpring(1, { damping: 16, stiffness: 260 });
  };

  const handleAddPress = () => {
    onToggleWatchlist(animeId);
  };

  return (
    <View pointerEvents="box-none" style={styles.row}>
      <Pressable
        onPress={onPressWatch}
        onPressIn={handleWatchPressIn}
        onPressOut={handleWatchPressOut}>
        <Animated.View style={[styles.playButton, watchAnimatedStyle]}>
          <SymbolView name="play.fill" size={16} tintColor="#000000" />
          <ThemedText type="headline" style={styles.playButtonText}>
            Смотреть
          </ThemedText>
        </Animated.View>
      </Pressable>

      <Pressable
        onPress={handleAddPress}
        onPressIn={handleAddPressIn}
        onPressOut={handleAddPressOut}>
        <Animated.View style={addContainerStyle}>
          <GlassView
            glassEffectStyle="regular"
            colorScheme="dark"
            tintColor="rgba(44, 44, 48, 0.55)"
            isInteractive
            style={styles.addGlassButton}>
            <View style={styles.iconCanvas} pointerEvents="none">
              {/* Plus (+): erases center-out on add, zooms cleanly in on remove */}
              <Animated.View style={[StyleSheet.absoluteFill, plusGroupStyle]}>
                <View style={styles.plusTopClip}>
                  <Animated.View style={[styles.strokeFillVertical, plusTopStyle]} />
                </View>
                <View style={styles.plusBottomClip}>
                  <Animated.View style={[styles.strokeFillVertical, plusBottomStyle]} />
                </View>
                <View style={styles.plusLeftClip}>
                  <Animated.View style={[styles.strokeFillHorizontal, plusLeftStyle]} />
                </View>
                <View style={styles.plusRightClip}>
                  <Animated.View style={[styles.strokeFillHorizontal, plusRightStyle]} />
                </View>
              </Animated.View>

              {/* Checkmark (✓): 2 sequential stroke draw-on / erase legs */}
              <View style={styles.checkLeg1Clip}>
                <Animated.View style={[styles.strokeFillHorizontal, checkLeg1Style]} />
              </View>
              <View style={styles.checkLeg2Clip}>
                <Animated.View style={[styles.strokeFillHorizontal, checkLeg2Style]} />
              </View>
            </View>
          </GlassView>
        </Animated.View>
      </Pressable>
    </View>
  );
});

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  playButton: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#FFFFFF',
    height: 48,
    minWidth: 210,
    paddingHorizontal: 32,
    borderRadius: 24,
  },
  playButtonText: {
    color: '#000000',
    fontWeight: '600',
  },
  addGlassButton: {
    width: 48,
    height: 48,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  iconCanvas: {
    width: ICON_BOX,
    height: ICON_BOX,
  },
  plusTopClip: {
    position: 'absolute',
    left: ICON_BOX / 2 - HALF_STROKE,
    top: PLUS_INSET,
    width: STROKE,
    height: PLUS_ARM_LEN,
    borderRadius: HALF_STROKE,
    overflow: 'hidden',
  },
  plusBottomClip: {
    position: 'absolute',
    left: ICON_BOX / 2 - HALF_STROKE,
    bottom: PLUS_INSET,
    width: STROKE,
    height: PLUS_ARM_LEN,
    borderRadius: HALF_STROKE,
    overflow: 'hidden',
  },
  plusLeftClip: {
    position: 'absolute',
    left: PLUS_INSET,
    top: ICON_BOX / 2 - HALF_STROKE,
    width: PLUS_ARM_LEN,
    height: STROKE,
    borderRadius: HALF_STROKE,
    overflow: 'hidden',
  },
  plusRightClip: {
    position: 'absolute',
    right: PLUS_INSET,
    top: ICON_BOX / 2 - HALF_STROKE,
    width: PLUS_ARM_LEN,
    height: STROKE,
    borderRadius: HALF_STROKE,
    overflow: 'hidden',
  },
  checkLeg1Clip: {
    position: 'absolute',
    left: CHECK_LEG1_LEFT,
    top: CHECK_LEG1_TOP,
    width: CHECK_LEG1_LEN,
    height: STROKE,
    borderRadius: HALF_STROKE,
    overflow: 'hidden',
    transform: [{ rotate: '45deg' }],
  },
  checkLeg2Clip: {
    position: 'absolute',
    left: CHECK_LEG2_LEFT,
    top: CHECK_LEG2_TOP,
    width: CHECK_LEG2_LEN,
    height: STROKE,
    borderRadius: HALF_STROKE,
    overflow: 'hidden',
    transform: [{ rotate: '-50.24deg' }],
  },
  strokeFillVertical: {
    width: '100%',
    height: '100%',
    backgroundColor: '#FFFFFF',
    borderRadius: HALF_STROKE,
  },
  strokeFillHorizontal: {
    width: '100%',
    height: '100%',
    backgroundColor: '#FFFFFF',
    borderRadius: HALF_STROKE,
  },
});
