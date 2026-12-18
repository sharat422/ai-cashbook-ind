/* eslint-env node */
const assert = require('node:assert/strict');
const {verify} = require('./release-env.cjs');
const prod = 'https://ai-cashbook-ind.onrender.com';
const staging = 'https://smart-cashbook-api.onrender.com';
const env = (url, target = 'production') => 'APP_ENV=' + target + '\nAPI_BASE_URL=' + url;
verify(env(prod), 'production');
verify(env(staging, 'staging'), 'staging');
for (const url of ['', staging, prod + '.invalid', prod + '@other.invalid', prod + '/path',
  prod + '?x=1', prod + '#fragment', prod.replace('https:', 'http:'), 'https://localhost']) {
  assert.throws(() => verify(env(url), 'production'));
}
for (const text of ['', 'API_BASE_URL=' + prod, env(staging, 'staging'), env(prod) + '\nAPI_BASE_URL=' + prod,
  env(prod) + '\nSTARTMESSAGING_API_KEY=fake', env(prod) + '\nAPI_VERSION=../other']) {
  assert.throws(() => verify(text, 'production'));
}
assert.throws(() => verify(env(prod), 'unknown'));
