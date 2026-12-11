/** What the chain code needs to know about the network. The scripts' own network record has more (secrets directory, mainnet RPC) and satisfies this. */
export interface ChainNetwork {
  name: string;
  passphrase: string;
  /** The primary endpoint. */
  rpcUrl: string;
  /** Every endpoint, primary first; when absent, `rpcUrl` alone. A read that fails in transit goes to the next. */
  rpcUrls?: readonly string[];
  friendbotUrl: string;
}

export const TESTNET_PASSPHRASE = 'Test SDF Network ; September 2015';

export const testnetNetwork = (rpcUrl: string | readonly string[] = 'https://soroban-testnet.stellar.org', friendbotUrl = 'https://friendbot.stellar.org'): ChainNetwork => {
  const urls = typeof rpcUrl === 'string' ? [rpcUrl] : [...rpcUrl];
  return { name: 'testnet', passphrase: TESTNET_PASSPHRASE, rpcUrl: urls[0] as string, ...(urls.length > 1 ? { rpcUrls: urls } : {}), friendbotUrl };
};

/** Contracts that belong to others, as published by their owners. Recorded values live in the manifest. */
export const KNOWN = {
  /** Blend v2.1 on testnet, from Blend's own network configuration. */
  blendFactory: 'CBZXXYZKUENGUY3BZMA57Z4IZSV2DFT32NDXIHCGCG76677HPWSJ73PS',
  blendBackstop: 'CBGSFY6NR5TSCQJH5EGVMCFTHLZBCAO7YPIW426WSD46V3TESPA3U6DI',
  /** The price adapter of the live mainnet pool, whose bytecode is installed for the practice pool (read only). */
  mainnetAdapter: 'CCVTVW2CVA7JLH4ROQGP3CU4T3EXVCK66AZGSM4MUQPXAI4QHCZPOATS',
  /** Reflector's testnet exchange feed. */
  reflectorFeed: 'CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63',
  /** Reflector's testnet feed of Stellar DEX prices, by contract address. It lists the testnet XLM contract. Read only. */
  reflectorDexFeed: 'CA2NWEPNC6BD5KELGJDVWWTXUE7ASDKTNQNL6DN3TGBVWFEWSVVGMUAF',
  /** The OpenZeppelin smart account wasm and the passkey verifier it is deployed with. */
  accountWasmHash: 'c514d35ea67eaea9bfc1fb3327854c0c06111bc1ddebd4fe217c504c1004b9e1',
  passkeyVerifier: 'CC7EKIHQP3TN4CARQDND6CEOY2UXLWWC2X5GHTD5NLAT7BG5GPZIOM3F',
} as const;
