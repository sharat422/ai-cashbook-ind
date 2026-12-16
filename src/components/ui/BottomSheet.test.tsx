/**
 * Customer → Limit opened a dimmed blank screen on iPhone: the sheet opens with
 * the keyboard up and sat behind it. Sheets now move up with the keyboard.
 */
import React from 'react';
import {KeyboardAvoidingView, Modal, Text, TextInput} from 'react-native';
import {act, create, type ReactTestRenderer} from 'react-test-renderer';

import {CreditLimitSheet} from '@features/customer-intel/presentation/components/CreditLimitSheet';
import {BottomSheet, closesOnRelease} from './BottomSheet';

jest.mock('react-native-image-picker', () => ({launchCamera: jest.fn(), launchImageLibrary: jest.fn()}));
jest.mock('@react-native-community/datetimepicker', () => 'DateTimePicker');

test('the credit-limit sheet sits inside a keyboard-avoiding view (iOS)', async () => {
  let r!: ReactTestRenderer;
  await act(async () => {
    r = create(<CreditLimitSheet visible customerName="Bharath" onClose={jest.fn()} onSave={jest.fn()} onRemove={jest.fn()} />);
  });
  const lift = r.root.findByType(KeyboardAvoidingView);
  expect(lift.props.behavior).toBe('padding');
  expect(lift.findAllByType(TextInput)).toHaveLength(1); // the limit amount, autofocused
  act(() => r.unmount());
});

/** Dashboard Prompt 2: a sheet closes four ways, and none of them navigates (the caller's onClose only hides it). */
test('closes on a tap outside, Android back, the screen-reader escape and a swipe down', () => {
  const onClose = jest.fn();
  let r!: ReactTestRenderer;
  act(() => {
    r = create(<BottomSheet visible onClose={onClose} title="Stock & Delivery"><Text>row</Text></BottomSheet>);
  });
  r.root.findByType(Modal).props.onRequestClose(); // Android back
  r.root.findAll(n => typeof n.props.className === 'string' && n.props.className.includes('bg-black/40'))[0].props.onPress();
  r.root.findAll(n => typeof n.props.onAccessibilityEscape === 'function')[0].props.onAccessibilityEscape();
  expect(onClose).toHaveBeenCalledTimes(3);
  // A tap inside the sheet is the sheet's own: it never reaches the backdrop.
  expect(r.root.findAll(n => typeof n.props.onStartShouldSetResponder === 'function')[0].props.onStartShouldSetResponder()).toBe(true);
  // Swipe down on the handle or title: far enough, or flicked fast, closes; a nudge springs back.
  expect(r.root.findByProps({testID: 'sheet-drag-area'}).props.onMoveShouldSetResponder).toEqual(expect.any(Function));
  expect([closesOnRelease(120, 0), closesOnRelease(30, 1.5), closesOnRelease(30, 0.2)]).toEqual([true, true, false]);
  act(() => r.unmount());
});
