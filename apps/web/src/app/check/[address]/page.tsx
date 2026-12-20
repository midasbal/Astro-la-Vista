import { isPublicReplay } from '@astro/chain/replay';
import type { Metadata } from 'next';
import { replayReaction } from '@astro/chain/replay-check';
import { BackToTop } from '../../../components/BackToTop.tsx';
import { Notice, Opening } from '../../../components/app/kit.tsx';
import { STATUS_PAGE, namedStack } from '../../../landing/wallet-status.ts';
import published from '../../../replay/published.json';
import '../../app.css';
import { StatusLookup } from '../StatusLookup.tsx';
import { StatusClient } from './StatusClient.tsx';
import { pageMeta } from '../../../lib/meta.ts';

const CONTRACT = /^C[A-Z2-7]{55}$/;

export async function generateMetadata({ params }: { params: Promise<{ address: string }> }): Promise<Metadata> {
  const { address } = await params;
  return pageMeta({
    title: 'Wallet status',
    description: 'Whether this wallet has an exit rule armed on its lending pool, whether an alarm is on, and what would happen if one went on, read from the test network.',
    path: CONTRACT.test(address) ? `/check/${address}` : '/check',
    hidden: true,
  });
}

export default async function StatusPage({ params, searchParams }: { params: Promise<{ address: string }>; searchParams: Promise<{ stack?: string | string[] }> }) {
  const { address } = await params;
  const { stack } = await searchParams;
  if (!CONTRACT.test(address)) {
    return (
      <>
        <main id="main" className="ap-page">
          <Opening label={STATUS_PAGE.label} heading={STATUS_PAGE.invalidHeading} lead={STATUS_PAGE.invalidNext} />
          <Notice tone="error" alert>
            <p>{STATUS_PAGE.lookup.invalid}</p>
          </Notice>
          <StatusLookup />
        </main>
        <BackToTop />
      </>
    );
  }
  const record: unknown = published;
  const reaction = isPublicReplay(record) ? replayReaction(record) : undefined;
  const named = namedStack(stack);
  const recordedWallet = isPublicReplay(record) ? record.wallets.find((w) => w.address === address) : undefined;
  const recordedExit = isPublicReplay(record) && recordedWallet !== undefined ? record.exits.find((e) => e.wallet.toLowerCase() === recordedWallet.wallet.toLowerCase() && e.by !== 'owner' && e.tx !== undefined) : undefined;
  const recorded = recordedWallet !== undefined ? { name: recordedWallet.wallet.toUpperCase(), ledger: recordedExit?.ledger, tx: recordedExit?.tx } : undefined;
  return (
    <>
      <main id="main" className="ap-page">
        <Opening label={STATUS_PAGE.label} heading={STATUS_PAGE.statusHeadingParts} lead={STATUS_PAGE.statusLead} />
        <StatusClient address={address} {...(named !== undefined ? { named } : {})} {...(reaction !== undefined ? { reaction } : {})} {...(recorded !== undefined ? { recorded } : {})} />
      </main>
      <BackToTop />
    </>
  );
}
