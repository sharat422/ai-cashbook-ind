import React, {useLayoutEffect, useRef} from 'react';
import {Animated, KeyboardAvoidingView, Modal, PanResponder, Platform, Pressable, View} from 'react-native';

import {Text} from './Text';

export interface BottomSheetProps {
  visible: boolean;
  onClose: () => void;
  title?: string;
  children: React.ReactNode;
  /** Tailwind max-height class for the sheet body. */
  maxHeightClassName?: string;
}

/** A drag down on the handle or title closes the sheet once it's this far, or flicked fast. */
export function closesOnRelease(dy: number, vy: number): boolean {
  return dy > 80 || vy > 1;
}

/**
 * Reusable bottom-sheet modal: slides up from the bottom, dimmed backdrop,
 * rounded top. Closes on a tap outside, a swipe down on the handle or title, the
 * Android back button, or the screen reader's escape gesture — never by itself
 * navigating anywhere. A tap inside the sheet doesn't reach the backdrop.
 */
export function BottomSheet({
  visible,
  onClose,
  title,
  children,
  maxHeightClassName = 'max-h-[85%]',
}: BottomSheetProps): React.JSX.Element {
  const drag = useRef(new Animated.Value(0)).current;
  const close = useRef(onClose);
  close.current = onClose;
  const pan = useRef(PanResponder.create({
    // Only a mostly-vertical drag: taps on the title still work, sideways moves are ignored.
    onMoveShouldSetPanResponder: (_, g) => g.dy > 4 && Math.abs(g.dy) > Math.abs(g.dx),
    onPanResponderMove: (_, g) => drag.setValue(Math.max(0, g.dy)),
    onPanResponderRelease: (_, g) => {
      if (closesOnRelease(g.dy, g.vy)) {
        close.current();
      } else {
        Animated.spring(drag, {toValue: 0, useNativeDriver: false}).start();
      }
    },
    onPanResponderTerminate: () => Animated.spring(drag, {toValue: 0, useNativeDriver: false}).start(),
  })).current;
  // Opened again after a swipe: start at the top, not where the finger left it.
  useLayoutEffect(() => {
    if (visible) {
      drag.setValue(0);
    }
  }, [visible, drag]);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
      statusBarTranslucent>
      {/* iOS: lift the sheet above the keyboard. A sheet that opens with the
          keyboard up (credit limit) was hidden behind it — a blank screen. */}
      <KeyboardAvoidingView style={{flex: 1}} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <Pressable className="flex-1 justify-end bg-black/40" onPress={onClose}>
        <Animated.View
          onStartShouldSetResponder={() => true}
          accessibilityViewIsModal
          onAccessibilityEscape={onClose}
          className={`rounded-t-3xl bg-white ${maxHeightClassName}`}
          style={{transform: [{translateY: drag}]}}>
          <View testID="sheet-drag-area" {...pan.panHandlers}>
            {/* Grab handle */}
            <View className="items-center pt-3">
              <View className="h-1 w-10 rounded-full bg-slate-300" />
            </View>

            {title ? (
              <View className="px-5 pb-2 pt-3">
                <Text variant="title" className="text-lg" accessibilityRole="header">
                  {title}
                </Text>
              </View>
            ) : null}
          </View>

          {children}
        </Animated.View>
      </Pressable>
      </KeyboardAvoidingView>
    </Modal>
  );
}
