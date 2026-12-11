import React from 'react';

import {BackContext} from '@components/ui';
import {MAIN_TAB_OF, MainTabFrame, type TabNav} from './MainTabs';

/**
 * Every screen gets its navigation in BackContext, for the "<" back button. The
 * four main screens (Dashboard, Today's beat, Khata, Daily close) also get the
 * bottom tab bar; every other route is untouched.
 */
export function screenLayout({children, navigation, route}: {
  children: React.ReactElement;
  navigation: TabNav & {canGoBack: () => boolean; goBack: () => void};
  route: {name: string};
}): React.JSX.Element {
  const tab = MAIN_TAB_OF[route.name];
  return (
    <BackContext.Provider value={navigation}>
      {tab ? <MainTabFrame tab={tab} navigation={navigation}>{children}</MainTabFrame> : children}
    </BackContext.Provider>
  );
}
