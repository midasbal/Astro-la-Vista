import { isPublicReplay } from '@astro/chain/replay';
import { replayFraming } from '@astro/chain/replay-check';
import { BackToTop } from '../../components/BackToTop.tsx';
import { LIVE_PAGE } from '../../landing/live-page.ts';
import { appConfig } from '../../lib/config.ts';
import published from '../../replay/published.json';
import { BoardPanel } from '../BoardPanel.tsx';
import { HealthPanel } from '../HealthPanel.tsx';
import { HostPanel } from '../HostPanel.tsx';
import './live.css';

export const metadata = { title: 'Live', description: LIVE_PAGE.intro };

/**
 * The live page: the board, the health lines, the host and the build, moved here from the home page without a change of meaning, data source or refresh. The panels keep their
 * own markup and their own reads (/api/board and /api/health every 30 seconds); this file only gives the page its heading, its two plain lines and its blocks.
 */
export default function LivePage() {
  const data: unknown = published;
  const replay = isPublicReplay(data) ? data : undefined;
  const framing = replay !== undefined ? replayFraming(replay) : undefined;
  return (
    <>
      <main id="main" className="live-page">
        <header className="lp-head">
          <p className="lp-label">{LIVE_PAGE.label}</p>
          <h1>{LIVE_PAGE.heading}</h1>
          <p className="lp-intro">{LIVE_PAGE.intro}</p>
          <p className="lp-note">{LIVE_PAGE.note}</p>
        </header>
        <div className="lp-grid">
          <div className="lp-block lp-board">
            <p className="lp-label">{LIVE_PAGE.blocks[0]}</p>
            <BoardPanel {...(framing !== undefined ? { framing } : {})} />
          </div>
          <div className="lp-side">
            <div className="lp-block">
              <p className="lp-label">{LIVE_PAGE.blocks[1]}</p>
              <HealthPanel />
            </div>
            <div className="lp-block">
              <p className="lp-label">{LIVE_PAGE.blocks[2]}</p>
              <HostPanel />
            </div>
            <div className="lp-block">
              <p className="lp-label">{LIVE_PAGE.blocks[3]}</p>
              <h2>Build</h2>
              <ul>
                <li>Commit: {appConfig.build.commit}</li>
                <li>Built at: {appConfig.build.builtAt}</li>
                <li>Network: {appConfig.network.name}</li>
              </ul>
            </div>
          </div>
        </div>
      </main>
      <BackToTop />
    </>
  );
}
