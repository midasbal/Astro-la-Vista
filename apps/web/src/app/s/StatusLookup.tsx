'use client';

import { useState } from 'react';

const CONTRACT = /^C[A-Z2-7]{55}$/;

/** One field: a wallet address, which opens that wallet's status page. */
export function StatusLookup() {
  const [value, setValue] = useState('');
  const [problem, setProblem] = useState('');
  const go = (event: { preventDefault: () => void }) => {
    event.preventDefault();
    const address = value.trim();
    if (!CONTRACT.test(address)) {
      setProblem('That is not a wallet address. A wallet address starts with C and is 56 characters long.');
      return;
    }
    window.location.assign(`/s/${address}`);
  };
  return (
    <form onSubmit={go}>
      <label>
        Wallet address{' '}
        <input name="address" value={value} onChange={(event) => setValue(event.target.value)} size={60} autoComplete="off" spellCheck={false} />
      </label>{' '}
      <button type="submit" className="primary">Check this wallet</button>
      {problem !== '' && (
        <p role="alert" className="alert">
          {problem}
        </p>
      )}
    </form>
  );
}
