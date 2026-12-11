import { HealthPanel } from './HealthPanel.tsx';
import { HostPanel } from './HostPanel.tsx';
import { appConfig } from '../lib/config.ts';

export default function Home() {
  return (
    <main>
      <h1>Astro la Vista</h1>
      <p>Testnet only, no real money: Astro la Vista is a passkey wallet on Stellar that supplies to a Blend lending pool and carries an exit rule, so that anyone, a public bot included, can pull your supplied money back into your wallet when the pool's alarm says it is in danger.</p>
      <HostPanel />
      <HealthPanel />
      <h2>Build</h2>
      <ul>
        <li>Commit: {appConfig.build.commit}</li>
        <li>Built at: {appConfig.build.builtAt}</li>
        <li>Network: {appConfig.network.name}</li>
      </ul>
    </main>
  );
}
