import { jest } from '@jest/globals';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { rescanStart } from '../../services/mediators/ethereum/src/rewind.ts';

// The Ethereum mediator's scan, run against a stand-in chain whose head is
// CONFIRMATIONS above the ceiling the scan may reach.
const CONFIRMATIONS = 12;

function harness(initial: Record<string, any> = {}) {
    let head: number | null = 100 + CONFIRMATIONS;
    let state: any = {
        height: 90, hash: 'block90', time: '',
        discovered: [], blocksScanned: 1, txnsScanned: 0, blockCount: 90, blocksPending: 0,
        ...initial,
    };
    const provider = {
        getBlockNumber: jest.fn(async (): Promise<any> => {
            if (head === null) throw new Error('RPC offline');
            return head;
        }),
        getBlock: jest.fn(async (height: number): Promise<any> =>
            ({ number: height, hash: `block${height}`, parentHash: `block${height - 1}`, timestamp: 1700000000 })),
        getLogs: jest.fn(async (): Promise<any[]> => []),
    };
    const gatekeeper = {
        getBlock: jest.fn(async (_registry: string, height?: number): Promise<any> =>
            ({ height: height ?? 90, hash: `block${height ?? 90}`, time: 1700000000 })),
        rewindRegistry: jest.fn(async () => true),
        addBlock: jest.fn(async () => true),
        getGenesis: jest.fn(async () => ({ didDocumentData: {} })),
    };
    const logger = { log: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const schedule = jest.fn();
    const reorgs = { inc: jest.fn() };
    const updateDb = jest.fn(async (mutate: (db: any) => void) => { mutate(state); });
    const source = ts.createSourceFile('ethereum.ts',
        readFileSync('services/mediators/ethereum/src/ethereum-mediator.ts', 'utf8'), ts.ScriptTarget.Latest, true);
    const names = ['importLoop', 'getImportCeiling', 'resolveScanStart', 'scanBlocks', 'syncBlocks', 'importBatch',
        'importBatches', 'retryFailedImports', 'isFullyProcessed', 'sameItem', 'updateDiscoveredItems',
        'shouldRecordBlockCheckpoint', 'addBlock', 'formatSyncProgress', 'parseArchonLog', 'discoveredKey'];
    const functions = source.statements.filter(ts.isFunctionDeclaration).filter(fn => names.includes(fn.name?.text ?? ''));
    expect(functions).toHaveLength(names.length);
    const api = runInNewContext(ts.transpileModule(
        functions.map(fn => fn.getText(source)).join('\n') +
        '\n({importLoop, getImportCeiling, resolveScanStart, scanBlocks, syncBlocks, importBatch, importBatches, retryFailedImports})',
        { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } },
    ).outputText, {
        provider, gatekeeper, rescanStart, Number, Math, REGISTRY: 'ETH:mainnet', CHECKPOINT_BLOCK_INTERVAL: 10,
        importRunning: false, setTimeout: schedule,
        config: { importInterval: 1, startBlock: 90, logChunkSize: 20, contractAddress: 'registry', confirmations: CONFIRMATIONS },
        loadDb: async () => structuredClone(state),
        jsonPersister: { updateDb },
        registryInterface: { getEvent: () => ({ topicHash: 'topic' }), parseLog: (log: any) => log.parsed },
        isValidDID: () => true,
        console: logger, formatError: String,
        ethereumImportErrors: { inc() {} }, ethereumReorgs: reorgs,
    });
    return { api, provider, gatekeeper, logger, schedule, reorgs, updateDb, state: () => structuredClone(state),
        // The ceiling the scan may reach, or null for an RPC that cannot say.
        setCeiling: (height: number | null) => { head = height === null ? null : height + CONFIRMATIONS; },
        restart: () => { state = JSON.parse(JSON.stringify(state)); } };
}

const batchLog = (height: number, blockHash = `block${height}`) => ({
    blockNumber: height, blockHash, index: 2, transactionHash: 'tx',
    parsed: { name: 'ArchonBatch', args: { batchDid: 'did:cid:test', batchHash: 'hash', sender: 'sender', opCount: 1 } },
});

it('scans logs and checkpoints up to the head less the confirmation depth, then follows the head', async () => {
    const h = harness();
    h.provider.getLogs.mockResolvedValueOnce([batchLog(95)]);
    await h.api.scanBlocks();
    expect(h.provider.getLogs).toHaveBeenCalledWith(expect.objectContaining({ fromBlock: 91, toBlock: 100 }));
    expect(h.gatekeeper.addBlock.mock.calls.map(call => (call as any)[1].height)).toEqual([95, 100]);
    expect(h.state()).toMatchObject({ height: 100, blockCount: 100, blocksPending: 0 });
    expect(h.state().discovered[0]).toMatchObject({ height: 95, index: 2, txid: 'tx', blockHash: 'block95' });
    h.setCeiling(110);
    await h.api.scanBlocks();
    expect(h.provider.getLogs).toHaveBeenLastCalledWith(expect.objectContaining({ fromBlock: 101, toBlock: 110 }));
});

it('does not wait for the block to be finalized', async () => {
    const h = harness();
    await h.api.scanBlocks();
    expect(h.provider.getBlock.mock.calls.map(call => (call as any)[0])).not.toContain('finalized');
    expect(h.state().height).toBe(100);
});

it('does not advance or import when the head cannot be read', async () => {
    const h = harness();
    const before = h.state();
    h.setCeiling(null);
    await expect(h.api.scanBlocks()).rejects.toThrow('RPC offline');
    await expect(h.api.importBatch({ height: 99 })).rejects.toThrow('RPC offline');
    await h.api.syncBlocks();
    expect(h.state()).toEqual(before);
    expect(h.gatekeeper.rewindRegistry).not.toHaveBeenCalled();
    expect(h.gatekeeper.addBlock).not.toHaveBeenCalled();
    expect(h.gatekeeper.getGenesis).not.toHaveBeenCalled();
});

it('bounds startup checkpoint sync by the ceiling', async () => {
    const h = harness();
    await h.api.syncBlocks();
    expect(h.gatekeeper.addBlock.mock.calls.map(call => (call as any)[1].height)).toEqual([100]);
});

it('defers persisted discoveries and failed retries above the ceiling across restart', async () => {
    const h = harness({ discovered: [{ did: 'did:cid:new', height: 110 }, { did: 'did:cid:retry', height: 111, error: 'unavailable' }] });
    h.restart();
    await h.api.importBatches();
    await h.api.retryFailedImports();
    expect(h.gatekeeper.getGenesis).not.toHaveBeenCalled();
    h.setCeiling(111);
    await h.api.importBatches();
    await h.api.retryFailedImports();
    expect(h.gatekeeper.getGenesis.mock.calls.map(call => (call as any)[0])).toEqual(['did:cid:new', 'did:cid:retry']);
});

it('goes on from the cursor that finalized imports left, with no rewind', async () => {
    const h = harness({ finalizedImports: true, discovered: [{ height: 85, imported: { queued: 1 } }] });
    await h.api.scanBlocks();
    expect(h.gatekeeper.rewindRegistry).not.toHaveBeenCalled();
    expect(h.reorgs.inc).not.toHaveBeenCalled();
    expect(h.provider.getLogs).toHaveBeenCalledWith(expect.objectContaining({ fromBlock: 91, toBlock: 100 }));
    expect(h.state()).toMatchObject({ height: 100, discovered: [{ height: 85, imported: { queued: 1 } }] });
});

it.each([undefined, true])('rewinds an orphaned suffix to a surviving checkpoint (finalized-imports marker %s)', async marker => {
    const h = harness({ finalizedImports: marker, height: 95, hash: 'orphan', discovered: [{ height: 95 }] });
    h.gatekeeper.getBlock.mockImplementation(async (_registry: string, height?: number) =>
        height === 90 ? { height, hash: 'block90', time: 1700000000 } : { height, hash: 'orphan', time: 1700000000 });
    h.gatekeeper.rewindRegistry.mockRejectedValueOnce(new Error('offline'));
    const before = h.state();
    await expect(h.api.scanBlocks()).rejects.toThrow('offline');
    expect(h.state()).toEqual(before);
    await h.api.scanBlocks();
    expect(h.gatekeeper.rewindRegistry).toHaveBeenCalledWith('ETH:mainnet', 91);
    expect(h.reorgs.inc).toHaveBeenCalled();
    expect(h.state().discovered).toEqual([]);
    expect(h.state().height).toBe(100);
});

it('leaves a cursor above the ceiling where it is, without a rewind', async () => {
    const h = harness({ height: 110, hash: 'block110', discovered: [{ height: 105 }] });
    await h.api.scanBlocks();
    expect(h.gatekeeper.rewindRegistry).not.toHaveBeenCalled();
    expect(h.provider.getLogs).not.toHaveBeenCalled();
    expect(h.state()).toMatchObject({ height: 110, hash: 'block110', discovered: [{ height: 105 }] });
});

it('records the backlog before a failed log fetch, and does not write it again while it is unchanged', async () => {
    const h = harness();
    h.provider.getLogs.mockRejectedValue(new Error('offline'));
    await expect(h.api.scanBlocks()).rejects.toThrow('offline');
    expect(h.state()).toMatchObject({ height: 90, blockCount: 100, blocksPending: 10 });
    const writes = h.updateDb.mock.calls.length;
    await expect(h.api.scanBlocks()).rejects.toThrow('offline');
    expect(h.updateDb).toHaveBeenCalledTimes(writes);
});

it('reports the ceiling when the configured start is above it, without scanning', async () => {
    const h = harness({ height: 0, hash: '' });
    h.setCeiling(80);
    await h.api.scanBlocks();
    expect(h.state()).toMatchObject({ height: 0, blockCount: 80, blocksPending: 0 });
    expect(h.provider.getLogs).not.toHaveBeenCalled();
    expect(h.gatekeeper.addBlock).not.toHaveBeenCalled();
});

it('does not commit a scanned range when one of its blocks is unavailable', async () => {
    const h = harness();
    const getBlock = h.provider.getBlock.getMockImplementation()!;
    h.provider.getBlock.mockImplementation(async height => height === 100 ? null : getBlock(height));
    await expect(h.api.scanBlocks()).rejects.toThrow('Block unavailable: 100');
    expect(h.state().height).toBe(90);
});

it('does not skip an unavailable checkpoint at startup', async () => {
    const h = harness({ height: 110, hash: 'block110' });
    h.setCeiling(120);
    h.gatekeeper.getBlock.mockImplementation(async (_registry: string, height?: number) =>
        height === undefined ? { height: 90, hash: 'block90', time: 1700000000 } : { height, hash: `block${height}`, time: 1700000000 });
    const getBlock = h.provider.getBlock.getMockImplementation()!;
    h.provider.getBlock.mockImplementation(async height => height === 100 ? null : getBlock(height));
    await h.api.syncBlocks();
    expect(h.gatekeeper.addBlock.mock.calls.map(call => (call as any)[1].height)).not.toContain(110);
    expect(h.logger.error).toHaveBeenCalled();
});

it('does not commit a range whose logs are of another fork than its blocks', async () => {
    const h = harness();
    h.provider.getLogs.mockResolvedValueOnce([batchLog(95, 'other-fork')]);
    await expect(h.api.scanBlocks()).rejects.toThrow('Block 95 changed while it was scanned');
    expect(h.state()).toMatchObject({ height: 90, discovered: [] });
    expect(h.gatekeeper.addBlock).not.toHaveBeenCalled();
});

it('saves nothing of a range in which a later log is of another fork', async () => {
    const h = harness();
    h.provider.getLogs.mockResolvedValueOnce([batchLog(93), batchLog(95, 'other-fork')]);
    await expect(h.api.scanBlocks()).rejects.toThrow('Block 95 changed while it was scanned');
    expect(h.state()).toMatchObject({ height: 90, discovered: [] });
    expect(h.gatekeeper.addBlock).not.toHaveBeenCalled();

    // Read again, the range is of the canonical chain, which has no anchor in it.
    await h.api.scanBlocks();
    expect(h.state()).toMatchObject({ height: 100, discovered: [] });
});

it.each(['with no log in it', 'after its logs were read and matched'])('does not commit a range whose last block changes %s', async when => {
    const h = harness();
    const getBlock = h.provider.getBlock.getMockImplementation()!;
    let reads = 0;
    // The last block of the range is another once it has been read the first time.
    h.provider.getBlock.mockImplementation(async height =>
        height === 100 && ++reads > 1 ? { number: 100, hash: 'replaced100', timestamp: 1700000000 } : getBlock(height));
    if (when !== 'with no log in it') h.provider.getLogs.mockResolvedValueOnce([batchLog(95)]);
    await expect(h.api.scanBlocks()).rejects.toThrow('Block 100 changed while its range was scanned');
    expect(h.state()).toMatchObject({ height: 90, hash: 'block90', discovered: [] });
    expect(h.gatekeeper.addBlock).not.toHaveBeenCalled();
});

it('leaves a range that does not follow the block the scan stopped at, for the next cycle to recover', async () => {
    const h = harness();
    const getBlock = h.provider.getBlock.getMockImplementation()!;
    // Block 90 is replaced once the cursor has been checked against it.
    let replaced = false;
    h.provider.getBlock.mockImplementation(async height => {
        const block = await getBlock(height);
        if (height === 90 && replaced) return { ...block, hash: 'replaced90' };
        if (height === 90) replaced = true;
        return height === 91 ? { ...block, parentHash: 'replaced90' } : block;
    });
    const before = h.state();
    await expect(h.api.scanBlocks()).rejects.toThrow('Block 90 changed after it was scanned');
    expect(h.state()).toMatchObject({ height: before.height, hash: before.hash, discovered: [] });
    expect(h.gatekeeper.addBlock).not.toHaveBeenCalled();

    // The next cycle finds the cursor changed and rewinds to a checkpoint that is still on the chain.
    h.gatekeeper.getBlock.mockImplementation(async (_registry: string, height?: number) =>
        ({ height: height ?? 90, hash: height === 90 ? 'block90' : `block${height}`, time: 1700000000 }));
    await h.api.scanBlocks();
    expect(h.reorgs.inc).toHaveBeenCalled();
    expect(h.gatekeeper.rewindRegistry).toHaveBeenCalled();
    expect(h.state()).toMatchObject({ height: 100, hash: 'block100' });
});

it('withdraws a stored checkpoint that is no longer on the chain before the startup sync goes on from it', async () => {
    const h = harness({ height: 0, hash: '' });
    h.setCeiling(120);
    h.gatekeeper.getBlock.mockImplementation(async (_registry: string, height?: number): Promise<any> => {
        if (h.gatekeeper.rewindRegistry.mock.calls.length > 0) {
            return height === undefined || height === 100 ? { height: 100, hash: 'block100', time: 1700000000 } : height === 90 ? { height, hash: 'block90', time: 1700000000 } : null;
        }
        // Checkpoints are held for every tenth block, the last of them from a fork since replaced.
        if (height === undefined || height === 110) return { height: 110, hash: 'orphan110', time: 1700000000 };
        return height % 10 === 0 ? { height, hash: `block${height}`, time: 1700000000 } : null;
    });
    await h.api.syncBlocks();
    expect(h.logger.error).not.toHaveBeenCalled();
    expect(h.reorgs.inc).toHaveBeenCalled();
    expect(h.gatekeeper.rewindRegistry).toHaveBeenCalledWith('ETH:mainnet', 101);
    expect(h.gatekeeper.addBlock.mock.calls.map(call => (call as any)[1].height)).toEqual([110, 120]);
});

describe('ARCHON_ETH_CONFIRMATIONS', () => {
    const source = ts.createSourceFile('config.ts',
        readFileSync('services/mediators/ethereum/src/config.ts', 'utf8'), ts.ScriptTarget.Latest, true);
    const declared = source.statements.filter(ts.isFunctionDeclaration).find(fn => fn.name?.text === 'toConfirmations')!;
    const toConfirmations: (value?: string) => number = runInNewContext(ts.transpileModule(
        `${declared.getText(source)}\n(toConfirmations)`,
        { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } },
    ).outputText, { Number, Error });

    it.each([[undefined, 12], ['', 12], ['12', 12], ['0', 0], ['64', 64]])('reads %j as %d blocks', (value, depth) => {
        expect(toConfirmations(value)).toBe(depth);
    });

    it.each(['twelve', '-1', '1.5', '12abc', 'NaN', 'Infinity'])('refuses %j', value => {
        expect(() => toConfirmations(value)).toThrow('ARCHON_ETH_CONFIRMATIONS must be a whole number of blocks');
    });
});

it('keeps RPC failures at error level in the sync and import loops', async () => {
    const h = harness();
    h.setCeiling(null);
    await h.api.syncBlocks();
    await h.api.importLoop();
    expect(h.logger.error).toHaveBeenCalledTimes(2);
    expect(h.logger.error).toHaveBeenLastCalledWith('Error in importLoop during scanBlocks: Error: RPC offline');
    expect(h.gatekeeper.getGenesis).not.toHaveBeenCalled();
    expect(h.schedule).toHaveBeenCalledWith(expect.any(Function), 60000);
});
