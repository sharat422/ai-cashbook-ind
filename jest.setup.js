/* eslint-env jest */
/* Global Jest setup for the React Native app.
 * Mocks the native modules our logic layers touch so unit/integration tests
 * can run under Node without a device: AsyncStorage (Zustand persistence) and
 * NetInfo (connectivity). Individual tests override NetInfo return values.
 */

// Persisted Zustand stores write through AsyncStorage — use the official mock.
jest.mock('@react-native-async-storage/async-storage', () =>
  require('@react-native-async-storage/async-storage/jest/async-storage-mock'),
);

// Never fall back to the staging API during unit tests. Suites exercising
// the API must supply their own local fetch responses.
jest.mock('react-native-config', () => ({
  __esModule: true,
  default: {API_BASE_URL: 'https://offline.invalid'},
}));
global.fetch = async () => {
  throw new Error('Network disabled in Jest. Provide a local fetch mock.');
};

// react-native-keychain wraps the Android Keystore / iOS Keychain — no native
// module under Jest. This in-memory stand-in lets the app-lock logic be tested;
// biometrics default to "supported + succeeds" and can be overridden per-test.
jest.mock('react-native-keychain', () => {
  const store = {};
  return {
    ACCESSIBLE: {WHEN_UNLOCKED_THIS_DEVICE_ONLY: 'whenUnlockedThisDeviceOnly'},
    ACCESS_CONTROL: {BIOMETRY_ANY_OR_DEVICE_PASSCODE: 'bioOrPasscode'},
    BIOMETRY_TYPE: {FACE_ID: 'FaceID', TOUCH_ID: 'TouchID', FINGERPRINT: 'Fingerprint'},
    setGenericPassword: jest.fn(async (username, password, opts = {}) => {
      store[opts.service || 'default'] = {username, password};
      return true;
    }),
    getGenericPassword: jest.fn(async (opts = {}) => store[opts.service || 'default'] || false),
    resetGenericPassword: jest.fn(async (opts = {}) => {
      delete store[opts.service || 'default'];
      return true;
    }),
    getSupportedBiometryType: jest.fn(async () => 'Fingerprint'),
    __store: store,
  };
});

// Mark the audio native module as "linked" so isVoiceAvailable() is true in tests
// (the recorder methods themselves are stubbed via the module mock below).
try {
  const {NativeModules} = require('react-native');
  NativeModules.RNAudioRecorderPlayer = NativeModules.RNAudioRecorderPlayer || {};
} catch (e) {
  // ignore
}

// jail-monkey (root/jailbreak detection) is native; default to a clean device.
jest.mock('jail-monkey', () => ({
  __esModule: true,
  default: {isJailBroken: jest.fn(() => false)},
}));

// react-native-audio-recorder-player v3 exports a class; stub it so every
// instance shares the same jest.fn recorders (tests read them off the class).
jest.mock('react-native-audio-recorder-player', () => {
  const startRecorder = jest.fn(async () => '/tmp/voice.m4a');
  const stopRecorder = jest.fn(async () => '/tmp/voice.m4a');
  function AudioRecorderPlayer() {
    return {
      startRecorder,
      stopRecorder,
      addRecordBackListener: jest.fn(),
      removeRecordBackListener: jest.fn(),
    };
  }
  AudioRecorderPlayer.__startRecorder = startRecorder;
  AudioRecorderPlayer.__stopRecorder = stopRecorder;
  return {
    __esModule: true,
    default: AudioRecorderPlayer,
    // Named enums used to build the AudioSet (16 kHz mono AAC + noise source).
    AudioSourceAndroidType: {VOICE_RECOGNITION: 6},
    OutputFormatAndroidType: {MPEG_4: 2},
    AudioEncoderAndroidType: {AAC: 3},
    AVEncoderAudioQualityIOSType: {high: 96},
    AVEncodingOption: {aac: 'aac'},
  };
});

// Connectivity wrapper calls NetInfo.fetch()/addEventListener(). Default to
// "online"; tests that exercise the offline path override fetch per-case.
jest.mock('@react-native-community/netinfo', () => ({
  __esModule: true,
  default: {
    fetch: jest.fn(() =>
      Promise.resolve({isConnected: true, isInternetReachable: true}),
    ),
    addEventListener: jest.fn(() => () => {}),
  },
  fetch: jest.fn(() =>
    Promise.resolve({isConnected: true, isInternetReachable: true}),
  ),
  addEventListener: jest.fn(() => () => {}),
}));

// IM2: the 2-second server check before a save. Default "the server answers";
// weak-signal tests override it.
jest.mock('@/services/network/probe', () => ({probeServer: jest.fn(() => Promise.resolve(true))}));

// The app opens in Telugu, but most tests assert English copy. Tests start in
// English; Telugu tests switch with useAuthStore.setState({preferredLanguage: 'te'}).
jest.mock('@features/auth/utils/languagePreference', () => ({
  ...jest.requireActual('@features/auth/utils/languagePreference'),
  DEFAULT_APP_LANGUAGE: 'en',
}));

// W7 visit location: a fixed reading (tests that need a refusal override it).
jest.mock('@react-native-community/geolocation', () => ({
  __esModule: true,
  default: {
    getCurrentPosition: jest.fn(ok => ok({coords: {latitude: 17.38527, longitude: 78.4867, accuracy: 10}, timestamp: 0})),
  },
}));

// Tests get a fresh client. Avoid five-minute garbage-collection timers holding
// the Jest process open. Explicit cache lifetimes still take precedence.
jest.mock('@tanstack/react-query', () => {
  const actual = jest.requireActual('@tanstack/react-query');
  class TestQueryClient extends actual.QueryClient {
    constructor(config = {}) {
      const defaults = config.defaultOptions ?? {};
      super({
        ...config,
        defaultOptions: {
          ...defaults,
          queries: {gcTime: Infinity, ...defaults.queries},
          mutations: {gcTime: Infinity, ...defaults.mutations},
        },
      });
    }
  }
  return {...actual, QueryClient: TestQueryClient};
});
