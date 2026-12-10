export const say = (message: string): void => console.log(message);
export const step = (message: string): void => console.log(`\n== ${message}`);

/** A failure the person running a script can act on. The message is printed as is, without a stack. */
export class UserError extends Error {}

export function run(main: () => Promise<void>): void {
  main().catch((error: unknown) => {
    if (error instanceof UserError) console.error(`\n${error.message}`);
    else console.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
    process.exitCode = 1;
  });
}

const pause = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/** Calls `attempt` every few seconds until it returns something other than undefined, or gives up. */
export async function waitFor<T>(what: string, seconds: number, attempt: () => Promise<T | undefined>): Promise<T> {
  const deadline = Date.now() + seconds * 1000;
  for (;;) {
    const value = await attempt();
    if (value !== undefined) return value;
    if (Date.now() > deadline) throw new UserError(`Gave up waiting for ${what} after ${seconds} s.`);
    await pause(5000);
  }
}
