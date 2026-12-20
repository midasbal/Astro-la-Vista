import { BackToTop } from '../../components/BackToTop.tsx';
import { Opening } from '../../components/app/kit.tsx';
import { GATE_PAGE } from '../../landing/gate-page.ts';
import '../app.css';
import { GateClient } from './GateClient.tsx';
import { pageMeta } from '../../lib/meta.ts';

export const metadata = pageMeta({ title: 'Passkey check', description: 'Find out in about a minute whether this browser and device can make and use a passkey, the way a wallet here opens. It sends nothing and writes nothing to any chain.', path: '/passkey-check' });

export default function Gate() {
  return (
    <>
      <main id="main" className="ap-page">
        <Opening label={GATE_PAGE.label} heading={GATE_PAGE.heading} lead={GATE_PAGE.lead} small={GATE_PAGE.small} />
        <GateClient />
      </main>
      <BackToTop />
    </>
  );
}
