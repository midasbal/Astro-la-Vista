import { BackToTop } from '../../components/BackToTop.tsx';
import { NoticeProvider } from '../../components/app/Notices.tsx';
import { Opening } from '../../components/app/kit.tsx';
import { WALLET_PAGE } from '../../landing/wallet-page.ts';
import '../app.css';
import { WalletClient } from './WalletClient.tsx';
import { pageMeta } from '../../lib/meta.ts';

export const metadata = pageMeta({ title: 'Your wallet', description: 'Create a wallet with a passkey on the test network, supply to a pool, arm an exit rule and try an alarm. Practice money only.', path: '/w' });

export default function WalletPage() {
  return (
    <NoticeProvider>
      <main id="main" className="ap-page">
        <Opening label={WALLET_PAGE.label} heading={WALLET_PAGE.heading} lead={WALLET_PAGE.lead} small={WALLET_PAGE.small} />
        <WalletClient />
      </main>
      <BackToTop />
    </NoticeProvider>
  );
}
