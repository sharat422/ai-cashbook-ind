/* eslint-env node */
const fs = require('node:fs');
const path = require('node:path');
const {origins, keys} = require('../src/config/release.json');

function verify(text, target) {
  if (!Object.hasOwn(origins, target)) {
    throw new Error('Choose production or staging explicitly.');
  }
  const values = new Map();
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.trim().startsWith('#')) {continue;}
    const match = /^([A-Z_]+)=([^\s"'#]+)$/.exec(line);
    if (!match || !keys.includes(match[1]) || values.has(match[1])) {
      throw new Error('Invalid, duplicate or private setting in mobile release environment.');
    }
    values.set(match[1], match[2]);
  }
  if (values.get('APP_ENV') !== target || values.get('API_BASE_URL') !== origins[target]) {
    throw new Error('Release requires the approved HTTPS origin and matching APP_ENV.');
  }
  if (values.has('API_VERSION') && !/^v\d+$/.test(values.get('API_VERSION'))) {
    throw new Error('Invalid API_VERSION.');
  }
}

if (require.main === module) {
  const target = process.env.RELEASE_TARGET ?? 'production';
  const file = path.join(__dirname, '..', '.env');
  if (process.env.ENVFILE && process.env.ENVFILE !== '.env') {
    throw new Error('Release builds must use the validated root .env.');
  }
  if (process.argv[2] === '--seed') {
    const url = process.env.API_BASE_URL;
    if (!Object.hasOwn(origins, target) || url !== origins[target]) {
      throw new Error('Missing or unapproved release origin.');
    }
    const text = fs.readFileSync(file + '.example', 'utf8')
      .replace(/^API_BASE_URL=.*$/m, 'API_BASE_URL=' + url) + '\nAPP_ENV=' + target + '\n';
    verify(text, target);
    fs.writeFileSync(file, text);
  } else {
    verify(fs.readFileSync(file, 'utf8'), target);
  }
}
module.exports = {verify};
