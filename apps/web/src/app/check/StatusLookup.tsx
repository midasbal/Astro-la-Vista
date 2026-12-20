'use client';

import { useState } from 'react';
import { Notice } from '../../components/app/kit.tsx';
import { STATUS_PAGE } from '../../landing/wallet-status.ts';

const CONTRACT = /^C[A-Z2-7]{55}$/;

/** One field: a wallet address, which opens that wallet's status page. The label says what to paste, the hint says what it looks like, a problem says what is wrong and what to do. */
export function StatusLookup({ example }: { example?: { href: string; short: string } }) {
  const words = STATUS_PAGE.lookup;
  const [value, setValue] = useState('');
  const [problem, setProblem] = useState('');
  const go = (event: { preventDefault: () => void }) => {
    event.preventDefault();
    const address = value.trim();
    if (address === '') {
      setProblem(words.empty);
      return;
    }
    if (!CONTRACT.test(address)) {
      setProblem(words.invalid);
      return;
    }
    window.location.assign(`/check/${address}`);
  };
  return (
    <form className="ap-lookup" onSubmit={go} noValidate>
      <label className="ap-field-label" htmlFor="wallet-address">
        {words.label}
      </label>
      <div className="ap-lookup-row">
        <input
          id="wallet-address"
          className="ap-input"
          name="address"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          autoComplete="off"
          autoCapitalize="characters"
          spellCheck={false}
          placeholder="C..."
          aria-describedby={problem === '' ? 'wallet-hint' : 'wallet-hint wallet-problem'}
          aria-invalid={problem !== ''}
        />
        <button type="submit" className="primary">
          {words.button}
        </button>
      </div>
      <p className="ap-hint" id="wallet-hint">
        {words.hint}
        {example !== undefined && (
          <>
            {' '}
            {words.example}: <a href={example.href}>{example.short}</a>.
          </>
        )}
      </p>
      {problem !== '' && (
        <div id="wallet-problem">
          <Notice tone="error" alert>
            <p>{problem}</p>
          </Notice>
        </div>
      )}
    </form>
  );
}
