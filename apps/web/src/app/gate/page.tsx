import { GateClient } from './GateClient.tsx';

export default function Gate() {
  return (
    <main id="main">
      <h1>Passkey gate</h1>
      <p>
        This page makes a throwaway passkey, signs a random challenge with it, checks the signature in your browser and reads the latest ledger from the public testnet.
        It sends no transaction and writes nothing to any chain. Do not use a passkey made here for anything else.
      </p>
      <GateClient />
    </main>
  );
}
