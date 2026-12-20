import { isPublicReplay } from '@astro/chain/replay';
import { BackToTop } from '../components/BackToTop.tsx';
import { Closing } from '../components/Closing.tsx';
import { Faq } from '../components/Faq.tsx';
import { How } from '../components/How.tsx';
import { Verify } from '../components/Verify.tsx';
import { Landing } from '../components/Landing.tsx';
import { Live } from '../components/Live.tsx';
import { Magnetic } from '../components/Magnetic.tsx';
import { Trust } from '../components/Trust.tsx';
import { HERO } from '../landing/copy.ts';
import { revealCopy, windowFacts } from '../landing/facts.ts';
import { buildStory } from '../landing/story.ts';
import { buildVerify } from '../landing/verify.ts';
import { buildTrust } from '../landing/trust.ts';
import { appConfig } from '../lib/config.ts';
import published from '../replay/published.json';
import './landing.css';
import { pageMeta } from '../lib/meta.ts';

export const metadata = pageMeta({ title: 'Astro la Vista', description: HERO.sentence, path: '/', absolute: true });

export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const debug = (await searchParams).scene === 'debug';
  const data: unknown = published;
  const replay = isPublicReplay(data) ? data : undefined;
  const facts = replay !== undefined ? windowFacts(replay) : undefined;
  const story = replay !== undefined ? buildStory(replay) : undefined;
  const trust = replay !== undefined ? buildTrust(replay) : undefined;
  const verify = replay !== undefined ? buildVerify(replay, appConfig.stacks) : undefined;
  return (
    <>
      <main id="main" className="landing">
        <Landing reveal={facts !== undefined ? revealCopy(facts) : undefined} story={facts !== undefined ? story : undefined} debug={debug} />
        {verify !== undefined && <Verify verify={verify} />}
        {trust !== undefined && <Trust trust={trust} />}
        <How />
        <Live />
        <Faq />
        <Closing />
      </main>
      <Magnetic />
      <BackToTop />
    </>
  );
}
