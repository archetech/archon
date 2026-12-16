// The configuration is read from the environment when the module is loaded,
// so the environment is set before it is imported.
Object.assign(process.env, {
    ARCHON_SOL_NETWORK: 'mainnet-beta',
    ARCHON_SOL_CHAIN: 'SOL:mainnet-beta',
    ARCHON_SOL_MEMO_PROGRAM_ID: 'MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr',
    ARCHON_SOL_RPC_URL: 'http://solana:8899',
    ARCHON_SOL_COMMITMENT: 'finalized',
    ARCHON_SOL_IMPORT_INTERVAL: '2',
    ARCHON_SOL_EXPORT_INTERVAL: '15',
    ARCHON_SOL_SIGNATURE_PAGE_LIMIT: '50',
    ARCHON_SOL_SIGNATURE_PAGE_MAX: '4',
    ARCHON_SOL_PENDING_TX_TIMEOUT_SLOTS: '300',
    ARCHON_SOL_START_BLOCK: '1000',
    ARCHON_SOL_MIN_BALANCE_LAMPORTS: '20000000',
    ARCHON_SOL_REIMPORT: 'false',
    ARCHON_SOL_DB: 'sqlite',
    ARCHON_SOL_DB_NAME: 'solana',
    ARCHON_SOL_METRICS_PORT: '5000',
});

const { default: config } = await import('../../services/mediators/solana/src/config.ts');

it('reads the configuration from the environment', () => {
    expect(config).toMatchObject({
        chain: 'SOL:mainnet-beta',
        network: 'mainnet-beta',
        rpcUrl: 'http://solana:8899',
        commitment: 'finalized',
        importInterval: 2,
        exportInterval: 15,
        signaturePageLimit: 50,
        signaturePageMax: 4,
        pendingTxTimeoutSlots: 300,
        startBlock: 1000,
        minSolBalanceLamports: 20_000_000n,
        reimport: false,
        db: 'sqlite',
        dbName: 'solana',
        metricsPort: 5000,
    });
});

// Every node on SOL:mainnet-beta scans this address, and every wallet signs
// its anchors with the key behind it. A different address would be a
// different registry.
it('derives the canonical registry address from the chain and the Memo program', () => {
    expect(config.registryAddress).toBe('95hRcJGhvVEKDDmbT4oizWLJkjfHdAmdFVLzWtE9wKys');
});
