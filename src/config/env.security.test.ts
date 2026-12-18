describe('mobile env secret guard', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = {...originalEnv};
    delete process.env.OPENAI_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    delete process.env.JWT_SECRET;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('refuses service secrets in the React Native bundle', () => {
    jest.doMock('react-native-config', () => ({
      __esModule: true,
      default: {
        API_BASE_URL: 'https://example.com',
        OPENAI_API_KEY: 'sk-test-secret',
        ANTHROPIC_API_KEY: 'sk-other-secret',
      },
    }));

    expect(() => require('./env')).toThrow(/secret|bundle/i);
  });
});

describe('release API origin', () => {
  const dev = __DEV__;
  afterEach(() => {
    Object.assign(global, {__DEV__: dev});
    jest.resetModules();
  });

  function load(config: Record<string, string>, development = false) {
    jest.resetModules();
    Object.assign(global, {__DEV__: development});
    jest.doMock('react-native-config', () => ({__esModule: true, default: config}));
    return require('./env').ENV.apiBaseUrl;
  }

  const production = 'https://ai-cashbook-ind.onrender.com';
  const staging = 'https://smart-cashbook-api.onrender.com';
  it('requires explicit release configuration', () => {
    expect(() => load({})).toThrow(/release API/);
  });
  it('rejects staging in production', () => {
    expect(() => load({APP_ENV: 'production', API_BASE_URL: staging})).toThrow(/release API/);
  });
  it('allows the approved production origin', () => {
    expect(load({APP_ENV: 'production', API_BASE_URL: production})).toBe(production);
  });
  it('preserves local development', () => {
    expect(load({API_BASE_URL: 'http://localhost:8000'}, true)).toBe('http://localhost:8000');
  });
});
