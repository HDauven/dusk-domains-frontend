/** An env value as the site reads it: a string, trimmed. */
export function runtimeEnvValue(env: Record<string, unknown>, key: string): string
/** The chain the site runs on: dusk:0 to dusk:3, and testnet's dusk:2 for anything else. */
export function runtimeChainId(env: Record<string, unknown>): string
/** Mainnet (dusk:1) and testnet (dusk:2), which follow governance through a deployed manifest. */
export function isProductionChain(chainId: string): boolean
/** Whether the site reads through the release's lens: always, unless VITE_DUSK_DOMAINS_USE_LENS is false. */
export function runtimeUsesLens(env: Record<string, unknown>): boolean
/** Whether the site batches its node reads through the multicall: undefined for the SDK's default, else VITE_DUSK_DOMAINS_USE_MULTICALL's. */
export function runtimeUsesMulticall(env: Record<string, unknown>): boolean | undefined
/** Whether a wallet connect URL's host is incompatible with the configured Dusk chain. */
export function isMismatchedWebWalletHost(hostname: string, chainId: string): boolean
/** Standalone Dusk Web Wallet popup endpoint and loopback HTTP dev opt-in. */
export function runtimeWebWallet(env: Record<string, unknown>, chainId?: string): {
  connectUrl: string | null
  allowLocalHttp: boolean
}
