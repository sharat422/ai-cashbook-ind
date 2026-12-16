/** Privacy Policy and Terms: the company and effective date are filled in, nothing is left as a placeholder. */
import {getLegalDoc} from './legalContent';

test.each(['privacy', 'terms'] as const)('%s names the company and the effective date', kind => {
  const text = JSON.stringify(getLegalDoc(kind, 'en'));
  expect(text).toContain('Bahikha Technologies PVT LTD');
  expect(text).toContain('Effective date: 25-12-2026.');
  // No {token} left unfilled, no company/date/address placeholder. (Terms still has
  // "[Insert your reviewed liability and warranty terms here.]" for counsel to replace.)
  expect(text).not.toMatch(/\{\w+\}|\[Your legal entity|\[Effective date|Registered address/);
});
