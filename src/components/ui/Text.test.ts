import {heroAmountSize, textClass} from './Text';

// NativeWind settles clashing classes by CSS order, so a screen's own size, weight or colour
// must replace the variant's, not sit beside it.
test.each([
  ['body', undefined, 'text-base text-slate-900'],
  ['body', 'mt-1 text-green-300', 'text-base mt-1 text-green-300'], // the dark Reports card
  ['body', 'text-[11px] uppercase text-slate-400', 'text-[11px] uppercase text-slate-400'],
  ['title', 'text-4xl text-white/80', 'font-bold text-4xl text-white/80'],
  ['label', 'font-bold', 'text-sm text-slate-700 font-bold'],
  ['caption', 'mt-1 text-center', 'text-xs text-muted mt-1 text-center'], // alignment isn't colour
  ['caption', 'active:text-white', 'text-xs text-muted active:text-white'],
] as const)('%s + %s', (variant, className, expected) => {
  expect(textClass(variant, className)).toBe(expected);
});

// The dark cards' amounts stay big and only step down when they wouldn't fit a phone's width.
test.each([
  ['₹0', 'text-4xl'],
  ['−₹7,558', 'text-4xl'],
  ['−₹1,23,45,678', 'text-4xl'],
  ['−₹12,34,56,789', 'text-3xl'],
  ['−₹1,23,45,67,890', 'text-3xl'],
  ['₹12,34,56,78,90,123', 'text-2xl'],
])('hero amount %s', (amount, size) => {
  expect(heroAmountSize(amount)).toBe(size);
});
