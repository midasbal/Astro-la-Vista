// The words of the /live page, written once: the page file lays them out and scripts/check-site.ts reads them back from the served page. The panels' own words stay in
// their components (BoardPanel, HealthPanel, HostPanel) and in landing/live.ts, unchanged by the move from the home page.
export const LIVE_PAGE = {
  label: 'Live',
  heading: 'The live board.',
  intro: 'What the chain says about each pool right now, and how our services look from it, read from the test network while you are here.',
  note: 'A mark here is a recorded look at the pool, written by the bot, the keeper or a visitor. It shows that someone looked, not proof that the bot is running.',
  blocks: ['Pools and exits', 'Our services', 'This host', 'This build'],
} as const;
