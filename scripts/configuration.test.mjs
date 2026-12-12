import { readFileSync } from 'node:fs'
import { parseEnv } from 'node:util'
import { expect, it } from 'vitest'

it.each(['mainnet', 'testnet'])('documents every production setting for %s', (network) => {
  const env = parseEnv(readFileSync(`.env.${network}.example`, 'utf8'))
  const mainnet = network === 'mainnet'
  expect(env).toMatchObject({
    VITE_DUSK_DOMAINS_CHAIN_ID: mainnet ? 'dusk:1' : 'dusk:2',
    VITE_DUSK_DOMAINS_NODE_URL: mainnet ? 'https://nodes.dusk.network' : 'https://testnet.nodes.dusk.network',
    VITE_DUSK_DOMAINS_WEB_WALLET_CONNECT_URL: mainnet ? 'https://apps.dusk.network/wallet/connect.html' : 'https://apps.testnet.dusk.network/wallet/connect.html',
    VITE_DUSK_DOMAINS_SITE_URL: mainnet ? 'https://dusk.domains' : 'https://testnet.dusk.domains',
    VITE_DUSK_DOMAINS_OTHER_NETWORK_URL: mainnet ? 'https://testnet.dusk.domains' : 'https://dusk.domains',
    VITE_DUSK_DOMAINS_NOINDEX: String(!mainnet),
    VITE_DUSK_DOMAINS_INDEXER_URL: '/api',
    VITE_DUSK_DOMAINS_ENABLE_LIVE_WRITES: 'true',
    VITE_DUSK_DOMAINS_ENABLE_REFERRAL_ATTRIBUTION: 'true',
    VITE_DUSK_DOMAINS_ENABLE_REFERRAL_CLAIMS: 'true',
    VITE_DUSK_DOMAINS_ENABLE_MARKETPLACE: 'true',
    // GitHub's form chooser, the abuse form a name page prefills, and private vulnerability reporting.
    VITE_DUSK_DOMAINS_SUPPORT_URL: 'https://github.com/HDauven/dusk-domains-frontend/issues/new/choose',
    VITE_DUSK_DOMAINS_ABUSE_URL: 'https://github.com/HDauven/dusk-domains-frontend/issues/new?template=abuse-report.yml',
    VITE_DUSK_DOMAINS_SECURITY_URL: 'https://github.com/HDauven/dusk-domains-frontend/security/advisories/new',
    VITE_DUSK_DOMAINS_STATUS_URL: '',
    VITE_DUSK_DOMAINS_EXPLORER_URL: mainnet ? 'https://explorer.dusk.network' : 'https://apps.testnet.dusk.network/explorer',
    // No wallet or explorer supports .dusk names yet; add them here when they ship.
    VITE_DUSK_DOMAINS_NAME_WALLETS: '',
    VITE_DUSK_DOMAINS_NAME_EXPLORERS: '',
    // Contracts admitted after launch, such as a replacement policy, load only from the manifest.
    VITE_DUSK_DOMAINS_MANIFEST_URL: '/manifest.json',
  })
  for (const role of ['DIRECTORY', 'POLICY', 'STORE', 'VAULT', 'RESOLVER', 'MARKETPLACE', 'LENS']) {
    expect(env[`VITE_DUSK_DOMAINS_${role}_CONTRACT_ID`]).toMatch(/^<.+>$/)
    expect(env[`VITE_DUSK_DOMAINS_${role}_DRIVER_URL`]).toBe(`/contracts/dusk-domains-${role.toLowerCase()}.<sha256>.data-driver.wasm`)
  }
  // The read lens is on; false reads every contract directly.
  expect(env.VITE_DUSK_DOMAINS_USE_LENS).toBe('true')
})

it('keeps the testnet dev shortcut on the testnet site and env mode', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'))
  expect(pkg.scripts['dev:testnet']).toBe('DUSK_DOMAINS_DEV_PROXY=https://testnet.dusk.domains vite --mode testnet')
})
