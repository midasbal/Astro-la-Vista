import { HealthPanel } from './HealthPanel.tsx';
import { HostPanel } from './HostPanel.tsx';
import { appConfig } from '../lib/config.ts';

export default function Home() {
  return (
    <main>
      <h1>Astro la Vista</h1>
      <p>Testnet only. This is a plain skeleton: it checks the host and the passkey path. It holds no wallet logic yet.</p>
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
