import { isPublicReplay } from '@astro/chain/replay';
import { replayFraming } from '@astro/chain/replay-check';
import { BackToTop } from '../../components/BackToTop.tsx';
import { Opening } from '../../components/app/kit.tsx';
import { LIVE_PAGE } from '../../landing/live-page.ts';
import { appConfig } from '../../lib/config.ts';
import published from '../../replay/published.json';
import '../app.css';
import { LiveBoard } from './LiveBoard.tsx';
import { pageMeta } from '../../lib/meta.ts';

export const metadata = pageMeta({ title: 'Live', description: LIVE_PAGE.lead, path: '/live' });

/**
 * The live page: is anything wrong right now (a plain sentence and four figures), the pools, the bot and the exits, our services, and the host and build. The opening is served;
 * everything that is read (/api/board and /api/health, every 30 seconds) is read in the browser by LiveBoard and says so while it waits.
 */
export default function LivePage() {
  const data: unknown = published;
  const replay = isPublicReplay(data) ? data : undefined;
  const framing = replay !== undefined ? replayFraming(replay) : undefined;
  return (
    <>
      <main id="main" className="ap-page">
        <Opening label={LIVE_PAGE.label} heading={LIVE_PAGE.headingParts} lead={LIVE_PAGE.lead} />
        <LiveBoard {...(framing !== undefined ? { framing } : {})} build={{ commit: appConfig.build.commit, builtAt: appConfig.build.builtAt, network: appConfig.network.name }} />
      </main>
      <BackToTop />
    </>
  );
}
