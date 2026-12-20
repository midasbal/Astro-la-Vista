import { isPublicReplay } from '@astro/chain/replay';
import { BackToTop } from '../../components/BackToTop.tsx';
import { Bullets, Opening, Section } from '../../components/app/kit.tsx';
import { buildVerify, shorten } from '../../landing/verify.ts';
import { STATUS_PAGE } from '../../landing/wallet-status.ts';
import { stacks } from '../../lib/client.ts';
import published from '../../replay/published.json';
import '../app.css';
import { StatusLookup } from './StatusLookup.tsx';
import { pageMeta } from '../../lib/meta.ts';

export const metadata = pageMeta({ title: 'Check a wallet', description: STATUS_PAGE.lead, path: '/check' });

/** The lookup: one field, an example that is a real wallet of the recorded rescue (the one the landing's third check opens), and what the answer will contain. */
export default function StatusIndex() {
  const data: unknown = published;
  const verify = isPublicReplay(data) ? buildVerify(data, stacks()) : undefined;
  const check = verify?.checks.find((c) => c.id === 'status');
  const example = check?.code !== undefined ? { href: check.link.href, short: shorten(check.code.full) } : undefined;
  return (
    <>
      <main id="main" className="ap-page">
        <Opening label={STATUS_PAGE.label} heading={STATUS_PAGE.headingParts} lead={STATUS_PAGE.lead} />
        <StatusLookup {...(example !== undefined ? { example } : {})} />
        <Section id="what" label={STATUS_PAGE.what.label} title={STATUS_PAGE.what.title}>
          <Bullets items={STATUS_PAGE.what.items} />
        </Section>
      </main>
      <BackToTop />
    </>
  );
}
