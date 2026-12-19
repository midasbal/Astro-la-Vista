'use client';

import type { MouseEvent, ReactNode } from 'react';
import { Mark } from './Mark.tsx';

// The specimen: the pieces of the future site at real sizes, with specimen text only (no live data). Every link in it is inert.

const inert = (e: MouseEvent) => e.preventDefault();
const Dead = ({ className, children, current }: { className?: string; children: ReactNode; current?: boolean }) => (
  <a href="#" className={className} onClick={inert} {...(current === true ? { 'aria-current': 'page' as const } : {})}>
    {children}
  </a>
);

const NAV = ['Home', 'App', 'Replay', 'Live', 'Docs'];

/** One square per ledger: the exit is the accent square, the accepted price and the borrow are filled. */
const LEDGERS: readonly ('off' | 'on' | 'hit')[] = Array.from({ length: 28 }, (_, i) => (i === 6 ? 'hit' : i === 17 || i === 18 ? 'on' : 'off'));

export function Specimen({ type, mark, width }: { type: string; mark: string; width: 'desk' | 'phone' }) {
  return (
    <div className="lab-frame" data-w={width}>
      <div className="sp">
        <header className="sp-head">
          <Dead className="sp-brand">
            <Mark type={type} mark={mark} kind="word" />
          </Dead>
          <nav className="sp-nav" aria-label="Specimen navigation">
            {NAV.map((item) => (
              <Dead key={item} current={item === 'Home'}>
                {item}
              </Dead>
            ))}
            <Dead className="sp-nav-end">Check a wallet</Dead>
          </nav>
        </header>

        <section className="sp-hero">
          <p className="sp-kicker">Stellar testnet / passkey wallet / Blend</p>
          <h1 className="sp-h1">
            <span className="sp-line">Out before</span>
            <span className="sp-line sp-ac">the borrow.</span>
          </h1>
          <p className="sp-sub">
            The window was <span className="sp-num">1 ledger</span>. The bot had your wallet out <span className="sp-num">11 ledgers</span> before it.
          </p>
          <p className="sp-actions">
            <Dead className="sp-btn">Enter the app</Dead>
            <Dead className="sp-link">Watch the recorded rescue</Dead>
          </p>
          <div className="sp-ledgers" aria-hidden="true">
            {LEDGERS.map((state, i) => (
              <i key={i} className={state} />
            ))}
          </div>
          <p className="sp-cap">One square per ledger. The accent square is the exit.</p>
        </section>

        <section className="sp-sec">
          <p className="sp-label">
            <span>How it works</span>
            <span>/ 01</span>
          </p>
          <h2 className="sp-h2">A wallet that can leave by itself.</h2>
          <p className="sp-p">
            You supply to a Blend pool from a passkey wallet and arm an exit rule. When the pool raises one of six alarms, anyone may send your exit, and it pays only you.
            There is no admin key and no upgrade.
          </p>
        </section>

        <section className="sp-sec">
          <p className="sp-label">
            <span>Live board</span>
            <span>/ 02</span>
          </p>
          <ul className="sp-board">
            <li data-state="quiet">
              <span className="sp-sq" aria-hidden="true" />
              <span className="sp-what">
                Stack 1, pool alarms
                <span className="sp-detail">Read 2 ledgers ago, no alarm is true</span>
              </span>
              <b className="sp-state">Quiet</b>
            </li>
            <li data-state="alarm">
              <span className="sp-sq" aria-hidden="true" />
              <span className="sp-what">
                Stack 2, alarm 4
                <span className="sp-detail">Price outside the band since ledger 2,118,402</span>
              </span>
              <b className="sp-state">Alarm on</b>
            </li>
            <li data-state="unread">
              <span className="sp-sq" aria-hidden="true" />
              <span className="sp-what">
                Stack 2, alarm 5
                <span className="sp-detail">No answer from the network, not judged</span>
              </span>
              <b className="sp-state">Could not be read</b>
            </li>
          </ul>

          <table className="sp-table">
            <thead>
              <tr>
                <th>Ledger</th>
                <th>Sent by</th>
                <th>Wallet</th>
                <th>Transaction</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td data-l="Ledger" className="sp-nowrap">
                  2,118,409
                </td>
                <td data-l="Sent by">Public bot</td>
                <td data-l="Wallet">Armed wallet 1</td>
                <td data-l="Transaction" className="sp-hash">
                  3f9a0c7e51b2d84a6c0e19f7b35d82a4e6c1097fb3d52a8e4c60f1b97d3a5e28
                </td>
              </tr>
            </tbody>
          </table>

          <p className="sp-back" data-state="back">
            <span className="sp-sq" aria-hidden="true" />
            <span>
              <b className="sp-state">Money back in the wallet</b>
              <span className="sp-detail">
                1,000.00 USDC returned at ledger <span className="sp-num">2,118,411</span>, sent by the public bot, paid to the owner only.
              </span>
            </span>
          </p>
        </section>

        <section className="sp-sec sp-docs">
          <p className="sp-label">
            <span>Docs</span>
            <span>/ 03</span>
          </p>
          <h3 className="sp-h3">What a stranger can do</h3>
          <p>
            When an alarm is true, anyone may send your exit, and the policy pays only the wallet owner. The alarms read the pool directly, and an alarm that cannot be read is
            shown as <em>not judged</em>, never as quiet. The full list is in <Dead>how the alarms work</Dead>.
          </p>
          <p>
            To check a wallet yourself, open its status page and look for the state <code>armed</code> and the number beside <code>alarm</code>. The page reads the chain in your
            browser and sends nothing.
          </p>
        </section>

        <section className="sp-sec sp-docs sp-long">
          <p className="sp-label">
            <span>Docs, long read</span>
            <span>/ 04</span>
          </p>
          <h3 className="sp-h3">How an exit is decided</h3>
          <p>
            The policy holds one question: is any alarm true right now? It asks the pool, not the bot, and it asks every time someone calls for an exit. If the answer is no, the
            call is refused and nothing moves. If the answer is yes, the position is withdrawn and everything that comes back goes to the wallet owner, and to no one else.
          </p>
          <p>There are six alarms, numbered 2 to 7. Alarm 0 means quiet. In plain words they are:</p>
          <ul className="sp-list">
            <li>
              <span className="sp-num">2</span> The pool's backstop is being withdrawn.
            </li>
            <li>
              <span className="sp-num">3</span> No price can be read, which is treated as an alarm and never as quiet.
            </li>
            <li>
              <span className="sp-num">4</span> The price is outside the band of the wallet's level.
            </li>
            <li>
              <span className="sp-num">5</span> The price has drifted away from an independent feed.
            </li>
            <li>
              <span className="sp-num">6</span> The pool carries bad debt.
            </li>
            <li>
              <span className="sp-num">7</span> The wallet's share of the pool has lost value.
            </li>
          </ul>
          <p>
            The bot is a convenience, not a gate. It watches, and when an alarm turns true it sends the exit within a few ledgers. If it is down, anyone can send the same call,
            including you, from the app. Whoever sends it pays the network fee and receives nothing from your money, which is why a stranger has no reason to hold it back.
          </p>
          <p>
            Two things the policy cannot do: it cannot move your money anywhere but to you, and it cannot be changed by anyone after it is deployed. What it cannot promise is that the
            alarms will be true in time. Read <Dead>what this does not cover</Dead> before you rely on it.
          </p>
        </section>

        <section className="sp-sec sp-close">
          <h3 className="sp-h3">Try it on the test network.</h3>
          <p className="sp-actions">
            <Dead className="sp-btn">Enter the app</Dead>
            <Dead className="sp-link">Check a wallet</Dead>
          </p>
        </section>

        <footer className="sp-foot">
          <span>Specimen text, not live data.</span>
          <span>Squares stand for ledgers.</span>
        </footer>
      </div>
    </div>
  );
}
