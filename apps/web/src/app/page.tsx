import { BoardPanel } from './BoardPanel.tsx';
import { HealthPanel } from './HealthPanel.tsx';
import { HostPanel } from './HostPanel.tsx';
import { isPublicReplay } from '@astro/chain/replay';
import { replayFraming } from '@astro/chain/replay-check';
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

export const metadata = { title: 'Astro la Vista', description: HERO.sentence };

export default async function Home({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const debug = (await searchParams).scene === 'debug';
  const data: unknown = published;
  const replay = isPublicReplay(data) ? data : undefined;
  const framing = replay !== undefined ? replayFraming(replay) : undefined;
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
        <div className="home-rest">
          <div className="home-rest-inner">
            <HostPanel />
            <BoardPanel {...(framing !== undefined ? { framing } : {})} />
            <HealthPanel />
            <h2>Build</h2>
            <ul>
              <li>Commit: {appConfig.build.commit}</li>
              <li>Built at: {appConfig.build.builtAt}</li>
              <li>Network: {appConfig.network.name}</li>
            </ul>
          </div>
        </div>
      </main>
      <Magnetic />
      <BackToTop />
    </>
  );
}
