import React, {useMemo, useRef, useState} from 'react';
import {PanResponder, Pressable, View, type GestureResponderEvent, type LayoutChangeEvent} from 'react-native';
import Svg, {Path} from 'react-native-svg';

import {Text} from '@components/ui';
import {useT} from '@/i18n';

export interface Signature {
  strokes: string[];
  width: number;
  height: number;
}

/** A point as the server accepts it: 0…9999, at most one decimal. */
const pt = (n: number, max: number) => String(Math.round(Math.max(0, Math.min(n, max, 9999)) * 10) / 10);

/**
 * A signature drawn with a finger. Each stroke is SVG path data ("M10 20 L11 22 …");
 * only the strokes are sent — the server draws the signature itself. Holds the touch
 * while signing, so the sheet around it doesn't scroll.
 */
export function SignaturePad({onChange, testID = 'signature-pad'}: {
  onChange: (signature: Signature | null) => void;
  testID?: string;
}): React.JSX.Element {
  const t = useT();
  const strokes = useRef<string[]>([]);
  const size = useRef({width: 300, height: 160});
  const [, redraw] = useState(0);
  const at = (e: GestureResponderEvent) =>
    `${pt(e.nativeEvent.locationX, size.current.width)} ${pt(e.nativeEvent.locationY, size.current.height)}`;

  const responder = useMemo(() => PanResponder.create({
    onStartShouldSetPanResponder: () => true,
    onMoveShouldSetPanResponder: () => true,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: e => {
      strokes.current = [...strokes.current, `M${at(e)}`];
      redraw(n => n + 1);
    },
    onPanResponderMove: e => {
      const last = strokes.current.length - 1;
      strokes.current = [...strokes.current.slice(0, last), `${strokes.current[last]} L${at(e)}`];
      redraw(n => n + 1);
    },
    onPanResponderRelease: () => onChange({strokes: strokes.current, ...size.current}),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), []);

  const clear = () => {
    strokes.current = [];
    redraw(n => n + 1);
    onChange(null);
  };
  return (
    <View>
      <View testID={testID} {...responder.panHandlers}
        onLayout={(e: LayoutChangeEvent) => {
          size.current = {width: Math.round(e.nativeEvent.layout.width), height: Math.round(e.nativeEvent.layout.height)};
        }}
        className="h-40 rounded-xl border border-dashed border-slate-400 bg-white">
        <Svg width="100%" height="100%">
          {strokes.current.map((d, i) => (
            <Path key={i} d={d} stroke="#111827" strokeWidth={3} fill="none" strokeLinecap="round" strokeLinejoin="round" />
          ))}
        </Svg>
        {strokes.current.length === 0 ? (
          <Text variant="caption" className="absolute bottom-2 left-3">{t('pod.signHere')}</Text>
        ) : null}
      </View>
      <Pressable testID={`${testID}-clear`} accessibilityRole="button" onPress={clear} className="mt-1 self-end px-2 py-1">
        <Text className="text-sm font-semibold text-primary">{t('pod.clear')}</Text>
      </Pressable>
    </View>
  );
}
