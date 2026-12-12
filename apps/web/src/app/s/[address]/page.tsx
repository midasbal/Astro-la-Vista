import { StatusClient } from './StatusClient.tsx';

const CONTRACT = /^C[A-Z2-7]{55}$/;

export const metadata = { title: 'Wallet status' };

export default async function StatusPage({ params, searchParams }: { params: Promise<{ address: string }>; searchParams: Promise<{ stack?: string | string[] }> }) {
  const { address } = await params;
  const { stack } = await searchParams;
  if (!CONTRACT.test(address)) {
    return (
      <main>
        <h1>Wallet status</h1>
        <p role="alert" className="alert">
          That is not a wallet address. A wallet address starts with C and is 56 characters long.
        </p>
      </main>
    );
  }
  const chosen = stack === 'stack2' ? 'stack2' : 'stack1';
  return (
    <main>
      <h1>Wallet status</h1>
      <p>Testnet only. Anyone who has the address can read this page; nothing here is signed with your wallet. The practice buttons at the bottom are sent by a practice account of this site, not by your wallet.</p>
      <StatusClient address={address} initialStack={chosen} />
    </main>
  );
}
