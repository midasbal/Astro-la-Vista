// Runs the batch helper's two flows once on testnet with a software passkey wallet: supply and arm, then re-arm.
// Each is one transaction with one passkey signature. The wallet is kept in the secrets directory under its name, so a
// second run finds it armed and only re-arms.
// Usage: node scripts/helper-flow.ts [wallet name]   (default: helper-flow)
import { REQUEST, positions, request, submitArgs } from './lib/blend.ts';
import { Chain, addr, u32 } from './lib/chain.ts';
import { loadNetwork } from './lib/config.ts';
import { UserError, run, say, step } from './lib/log.ts';
import { loadPractice, namedWallet, topUp } from './lib/practice.ts';
import type { Practice } from './lib/practice.ts';
import type { WalletTx } from './lib/wallet.ts';

const UNIT = 10_000_000n;

export interface FlowResult {
  wallet: string;
  /** How many reserves the policy watches the share rate of for this wallet (up to 4), and how many prices it reads. */
  guarded: number;
  priced: number;
  supplyAndArm: WalletTx | undefined;
  rearm: WalletTx;
  firstRule: number;
  secondRule: number;
}

/** The practice reserves a wallet can be given a plain supply of (the operator issues them, so they can be minted). */
const MINTED = ['PRAC', 'TBTC', 'TETH', 'TSOL', 'TADA', 'TLNK', 'TUSD'];

export async function helperFlow(chain: Chain, practice: Practice, name: string, extra: string[] = []): Promise<FlowResult> {
  const { feePayer } = practice.accounts;
  const xlm = practice.assets['XLM'] as string;
  const { wallet } = await namedWallet(chain, practice, name);
  const counts = async (rule: number): Promise<{ guarded: number; priced: number }> => {
    const armed = await chain.view<{ guarded: unknown[]; watch: unknown[] }>(practice.viewer, practice.policy, 'armed', [addr(wallet.address), u32(rule)]);
    return { guarded: armed.guarded.length, priced: armed.watch.length };
  };
  let rule = await wallet.findExitRule(practice.viewer, practice.pool, practice.policy);
  let supplyAndArm: WalletTx | undefined;
  if (rule === undefined) {
    for (const symbol of extra) if (!MINTED.includes(symbol)) throw new UserError(`${symbol} cannot be minted for a wallet.`);
    if (extra.length > 0) {
      const requests = [];
      for (const symbol of extra) {
        await topUp(chain, practice, symbol, wallet.address, 100n * UNIT);
        const asset = practice.assets[symbol] as string;
        if (((await positions(chain, practice.viewer, practice.pool, wallet.address)).supply.get(practice.index.get(asset) as number) ?? 0n) === 0n) requests.push(request(REQUEST.supply, asset, 50n * UNIT));
      }
      if (requests.length > 0) await wallet.call(feePayer, practice.pool, 'submit', submitArgs(wallet.address, requests), 0, true, { label: `supply ${extra.join(', ')} (type 0)` });
    }
    supplyAndArm = await wallet.supplyAndArm(feePayer, { helper: practice.helper, pool: practice.pool, asset: xlm, amount: 100n * UNIT, policy: practice.policy, level: 0 });
    rule = await wallet.findExitRule(practice.viewer, practice.pool, practice.policy);
  }
  if (rule === undefined) throw new UserError('The wallet has no exit rule after supply and arm.');
  const firstRule = rule;
  const alarmBefore = await chain.view<number>(practice.viewer, practice.policy, 'alarm', [addr(wallet.address), u32(firstRule)]);
  const { guarded, priced } = await counts(firstRule);
  const rearm = await wallet.rearm(feePayer, { helper: practice.helper, oldRule: firstRule, pool: practice.pool, asset: xlm, policy: practice.policy, level: 0 });
  const secondRule = await wallet.findExitRule(practice.viewer, practice.pool, practice.policy);
  if (secondRule === undefined) throw new UserError('Re-arming left the wallet with no exit rule.');
  const oldGone = await chain.view(practice.viewer, wallet.address, 'get_context_rule', [u32(firstRule)]).then(() => false, () => true);
  if (!oldGone || secondRule === firstRule) throw new UserError(`Re-arming left rule ${firstRule} in place or made no new rule.`);
  say(`  alarm before re-arm ${alarmBefore}; share rate guarded in ${guarded} reserves, prices read for ${priced}; rule ${firstRule} -> ${secondRule}, old rule gone`);
  return { wallet: wallet.address, guarded, priced, supplyAndArm, rearm, firstRule, secondRule };
}

export const describe = (label: string, tx: WalletTx): string =>
  `${label}: tx ${tx.hash}, ${tx.passkeySignatures} passkey signature, ${tx.resources.instructions} instructions, ${tx.resources.readEntries} entries read, ${tx.resources.writeEntries} written, ${tx.resources.writeBytes} bytes written, resource fee ${tx.resourceFee}, fee charged ${tx.feeCharged}`;

async function main(): Promise<void> {
  const chain = new Chain(loadNetwork());
  const practice = await loadPractice(chain);
  const name = process.argv[2] ?? 'helper-flow';
  step(`The helper's flows with the software passkey wallet "${name}"`);
  const result = await helperFlow(chain, practice, name);
  if (result.supplyAndArm) say(`  ${describe('supply and arm', result.supplyAndArm)}`);
  else say('  (the wallet was already armed: only the re-arm runs)');
  say(`  ${describe('re-arm', result.rearm)}`);
  say(`  wallet ${result.wallet}`);
  if (result.supplyAndArm && result.supplyAndArm.passkeySignatures !== 1) throw new UserError('Supply and arm needed more than one passkey signature.');
  if (result.rearm.passkeySignatures !== 1) throw new UserError('Re-arm needed more than one passkey signature.');
}

if (import.meta.main) run(main);
