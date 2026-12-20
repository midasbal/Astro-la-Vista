import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { amountText, exactText, feeText, percentText, priceText, tidy, trimZeros, wholeText } from '../../apps/web/src/lib/numbers.ts';

test('an amount has no padded zeros: whole numbers stay whole, decimals only when they carry meaning', () => {
  assert.equal(amountText(0n), '0');
  assert.equal(amountText(200_000_000n), '20');
  assert.equal(amountText(1_000_000_000n), '100');
  assert.equal(amountText(100_000_000n), '10');
  assert.equal(amountText(5_000_000n), '0.5');
  assert.equal(amountText(99_914_000n), '9.9914');
  assert.equal(amountText(12_345_678_901n), '1,234.5678');
  assert.equal(amountText(-15_000_000n), '-1.5');
  assert.equal(amountText(-0), '0');
});

test('an amount is cut, never rounded up, and a dust amount says it is dust instead of reading as zero', () => {
  assert.equal(amountText(99_999_999n), '9.9999');
  assert.equal(amountText(5n), 'under 0.0001');
  assert.equal(amountText(5n, 2), 'under 0.01');
});

test('the full precision is one call away, for a title', () => {
  assert.equal(exactText(99_999_999n), '9.9999999');
  assert.equal(exactText(100_000_000n), '10');
  assert.equal(exactText(5n), '0.0000005');
});

test('a network fee is rounded up to two decimals and trimmed, so it never understates', () => {
  assert.equal(feeText(900_001), '0.1');
  assert.equal(feeText(850_000), '0.09');
  assert.equal(feeText(2_000_000), '0.2');
  assert.equal(feeText(12_000_000), '1.2');
  assert.equal(feeText(4_200_000_000), '420');
  assert.equal(feeText(0), '0');
});

test('prices, percents and counts are trimmed the same way', () => {
  assert.equal(priceText(1_200_000_000_000_0n, 14), '0.12');
  assert.equal(priceText(undefined, 14), 'none');
  assert.equal(percentText(350_000), '3.5 percent');
  assert.equal(percentText(200_000), '2 percent');
  assert.equal(wholeText(2520), '2,520');
  assert.equal(trimZeros('100'), '100');
  assert.equal(trimZeros('10.0000'), '10');
  assert.equal(trimZeros('0.1000'), '0.1');
});

test('tidy takes padded zeros out of a sentence written elsewhere and leaves whole numbers, ledgers and ids alone', () => {
  assert.equal(tidy('Taking out all of the 10.0000 XLM'), 'Taking out all of the 10 XLM');
  assert.equal(tidy('price 100.00 and 0.5000'), 'price 100 and 0.5');
  assert.equal(tidy('at ledger 6312117 and 1,000 units'), 'at ledger 6312117 and 1,000 units');
  assert.equal(tidy('about 2.5 minutes'), 'about 2.5 minutes');
});

// no page may format an amount its own way: the number formatter is the one way
const WEB = join(import.meta.dirname, '../../apps/web/src');
const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : /\.(ts|tsx)$/.test(name) ? [path] : [];
  });

test('no page formats an amount with toFixed, fmt or its own padding: the app pages use lib/numbers.ts', () => {
  const pages = files(join(WEB, 'app')).concat(files(join(WEB, 'components')));
  const offenders: string[] = [];
  for (const file of pages) {
    const text = readFileSync(file, 'utf8');
    if (/\.toFixed\(|\.toLocaleString\(|\bfmt\(|minimumFractionDigits/.test(text.replace(/\/\/.*$/gm, ''))) offenders.push(file.slice(WEB.length));
  }
  // these two write a style variable (the feed's square opacity, a notice's spring position), not an amount: listed here, not skipped by a pattern
  assert.deepEqual(offenders.filter((f) => !['/components/LiveFeed.tsx', '/components/app/Notices.tsx'].includes(f)), []);
});

test('the wallet page formats a status with the same words as the landing and /check (one formatter)', () => {
  for (const file of ['app/check/[address]/StatusView.tsx', 'app/wallet/PoolPanel.tsx', 'app/wallet/WalletClient.tsx', 'app/wallet/PracticePanel.tsx']) {
    const text = readFileSync(join(WEB, file), 'utf8');
    assert.doesNotMatch(text, /from '@astro\/chain'[^;]*\bfmt\b/, file);
  }
});
