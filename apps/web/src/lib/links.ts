// The explorer addresses, on their own: a page that only needs a link (the landing's live strip, the notices, the gate) must not load the chain reader and the Stellar SDK that lib/client.ts brings.
export const explorerUrl = (address: string): string => `https://stellar.expert/explorer/testnet/contract/${address}`;
export const txUrl = (hash: string): string => `https://stellar.expert/explorer/testnet/tx/${hash}`;
