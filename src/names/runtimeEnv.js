// How the site reads its VITE_ env. Deploy validation (scripts/validate-deploy.mjs) imports this file
// too, so it judges an env file exactly as the built site will read it. Plain JavaScript without
// imports, so Node loads it directly wherever a deploy builds. Types: runtimeEnv.d.ts.

/** An env value as the site reads it: a string, trimmed. */
export function runtimeEnvValue(env, key) {
  return String(env[`VITE_DUSK_DOMAINS_${key}`] ?? '').trim()
}

/** The chain the site runs on: dusk:0 to dusk:3, and testnet's dusk:2 for anything else. */
export function runtimeChainId(env) {
  const chainId = runtimeEnvValue(env, 'CHAIN_ID')
  return /^dusk:[0-3]$/.test(chainId) ? chainId : 'dusk:2'
}

/** Mainnet (dusk:1) and testnet (dusk:2), which follow governance through a deployed manifest. */
export function isProductionChain(chainId) {
  return chainId === 'dusk:1' || chainId === 'dusk:2'
}

/** Whether the site reads through the release's lens: always, unless VITE_DUSK_DOMAINS_USE_LENS is false. */
export function runtimeUsesLens(env) {
  return !/^(false|0|no|off)$/i.test(runtimeEnvValue(env, 'USE_LENS'))
}

/**
 * Whether the site batches its node reads through the multicall: unset, the SDK decides (on for mainnet and
 * testnet); VITE_DUSK_DOMAINS_USE_MULTICALL=true forces it on, as for a local stack with the multicall
 * deployed, and false off.
 */
export function runtimeUsesMulticall(env) {
  const value = runtimeEnvValue(env, 'USE_MULTICALL')
  return /^(true|1|yes|on)$/i.test(value) ? true : /^(false|0|no|off)$/i.test(value) ? false : undefined
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])
const MAINNET_ONLY_WALLET_HOSTS = new Set(['apps.dusk.network', 'wallet.dusk.network'])

/**
 * Whether a wallet connect URL's host is incompatible with the configured Dusk chain.
 * Mainnet refuses testnet/devnet/sepolia hosts; testnet/devnet refuse mainnet-only hosts.
 */
export function isMismatchedWebWalletHost(hostname, chainId) {
  const host = String(hostname ?? '').trim().toLowerCase()
  if (chainId === 'dusk:1') return /testnet|devnet|sepolia/iu.test(host)
  if (chainId === 'dusk:2' || chainId === 'dusk:3') return MAINNET_ONLY_WALLET_HOSTS.has(host)
  return false
}

/**
 * Standalone Dusk Web Wallet popup endpoint for browsers without an extension.
 * Opt-in via VITE_DUSK_DOMAINS_WEB_WALLET_CONNECT_URL so deploys never point at an unshipped
 * wallet endpoint by default. Validates the same URL invariants as @dusk/connect's popup transport:
 * HTTPS (or loopback HTTP off production chains when VITE_DUSK_DOMAINS_WEB_WALLET_ALLOW_LOCAL_HTTP=true),
 * non-root document path, no credentials/query/fragment, and distinct origin from SITE_URL.
 */
export function runtimeWebWallet(env, chainId = runtimeChainId(env)) {
  const raw = runtimeEnvValue(env, 'WEB_WALLET_CONNECT_URL')
  const allowLocalHttp = /^(true|1|yes|on)$/i.test(runtimeEnvValue(env, 'WEB_WALLET_ALLOW_LOCAL_HTTP')) && !isProductionChain(chainId)
  if (!raw || /^(false|0|no|off|none)$/i.test(raw)) return { connectUrl: null, allowLocalHttp: false }
  try {
    const parsed = new URL(raw)
    if (parsed.username || parsed.password) return { connectUrl: null, allowLocalHttp }
    if (parsed.search || parsed.hash) return { connectUrl: null, allowLocalHttp }
    if (!parsed.pathname || parsed.pathname === '/') return { connectUrl: null, allowLocalHttp }
    const isHttps = parsed.protocol === 'https:'
    const isLoopbackHttp = parsed.protocol === 'http:' && allowLocalHttp && LOOPBACK_HOSTS.has(parsed.hostname)
    if (!isHttps && !isLoopbackHttp) return { connectUrl: null, allowLocalHttp }
    if (isMismatchedWebWalletHost(parsed.hostname, chainId)) {
      return { connectUrl: null, allowLocalHttp: false }
    }
    const siteUrl = runtimeEnvValue(env, 'SITE_URL')
    if (siteUrl) {
      try {
        if (new URL(siteUrl).origin === parsed.origin) return { connectUrl: null, allowLocalHttp }
      } catch {
        // Ignore malformed SITE_URL here; runtime also checks window.location.origin.
      }
    }
    return { connectUrl: parsed.href, allowLocalHttp }
  } catch {
    return { connectUrl: null, allowLocalHttp }
  }
}
