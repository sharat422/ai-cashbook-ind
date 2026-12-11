import React, {createContext, useContext} from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  View,
} from 'react-native';
import {Edge, SafeAreaView} from 'react-native-safe-area-context';

import {BackButton} from './BackButton';

export interface ScreenProps {
  children: React.ReactNode;
  /** Wrap content in a ScrollView (default true). Disable for fixed layouts. */
  scroll?: boolean;
  /** Extra classes on the inner content container. */
  className?: string;
  edges?: readonly Edge[];
  /** The "<" back button at the top (default true; hidden when there's nowhere to go back to). */
  back?: boolean;
}

/** True on a screen with the main tab bar under it: the bar takes the bottom safe area. */
export const TabBarContext = createContext(false);

/**
 * Page wrapper: applies safe-area insets, the app background, the "<" back
 * button, keyboard avoidance and optional scrolling so screens stay focused on content.
 */
export function Screen({
  children,
  scroll = true,
  className,
  edges = ['top', 'bottom'],
  back = true,
}: ScreenProps): React.JSX.Element {
  const underTabBar = useContext(TabBarContext);
  const content = (
    <View className={`flex-1 px-5 ${className ?? ''}`}>{children}</View>
  );

  return (
    <SafeAreaView className="flex-1 bg-background" edges={underTabBar ? edges.filter(e => e !== 'bottom') : edges}>
      {back ? <BackButton /> : null}
      <KeyboardAvoidingView
        className="flex-1"
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        {scroll ? (
          <ScrollView
            className="flex-1"
            contentContainerStyle={{flexGrow: 1}}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}>
            {content}
          </ScrollView>
        ) : (
          content
        )}
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}
