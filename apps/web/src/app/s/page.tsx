import { StatusLookup } from './StatusLookup.tsx';

export const metadata = { title: 'Check a wallet' };

export default function StatusIndex() {
  return (
    <main id="main">
      <h1>Check a wallet</h1>
      <p>Paste a wallet address to see, from the chain, whether its exit rule is armed, what alarm it is under, and whether a stranger could exit it now. Testnet only. Nothing here is signed.</p>
      <StatusLookup />
    </main>
  );
}
