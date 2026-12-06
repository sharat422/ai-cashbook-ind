import {createNavigationContainerRef} from '@react-navigation/native';

import type {AppStackParamList} from './types';

/** For navigating from outside a screen (a file opened with Bolcash, I1). */
export const navigationRef = createNavigationContainerRef<AppStackParamList>();
