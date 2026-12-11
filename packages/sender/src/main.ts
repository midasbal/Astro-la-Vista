// Runs the bot in the foreground from the environment (see config.ts). Not a service definition: how it is started and kept running is the
// host's business. Ctrl-C or SIGTERM stops it cleanly.
import { loadConfig } from './config.ts';
import { startService } from './service.ts';

const controller = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, () => controller.abort());
const service = await startService(loadConfig());
await service.run(controller.signal);
