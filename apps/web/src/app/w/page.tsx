import { WalletClient } from './WalletClient.tsx';

export default function WalletPage() {
  return (
    <main id="main">
      <h1>Your wallet</h1>
      <p>
        Testnet only, with play money. A wallet is a smart account on the Stellar test network that only your passkey can sign for.
        Creating one costs you nothing: a throwaway account kept in this browser pays the network fees.
      </p>
      <WalletClient />
    </main>
  );
}
