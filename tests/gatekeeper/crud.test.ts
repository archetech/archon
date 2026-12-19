import CipherNode from '@didcid/cipher/node';
import Gatekeeper from '@didcid/gatekeeper';
import DbJsonMemory from '@didcid/gatekeeper/db/json-memory.ts';
import { ExpectedExceptionError } from '@didcid/common/errors';
import MemoryClient from '@didcid/ipfs/memory';
import TestHelper, { anchorEvent } from './helper.ts';
import type { Operation } from '@didcid/gatekeeper/types';

const mockConsole = {
    log: (): void => { },
    error: (): void => { },
    time: (): void => { },
    timeEnd: (): void => { },
} as unknown as typeof console;

const cipher = new CipherNode();
const db = new DbJsonMemory('test');
const ipfs = new MemoryClient();
const gatekeeper = new Gatekeeper({ db, ipfs, console: mockConsole, registries: ['local', 'hyperswarm', 'BTC:signet'] });
const helper = new TestHelper(gatekeeper, cipher);

beforeAll(async () => {
    await ipfs.start();
});

afterAll(async () => {
    await ipfs.stop();
});

beforeEach(async () => {
    await gatekeeper.resetDb();  // Reset database for each test to ensure isolation
});

describe('createDID', () => {
    it('should create DID from agent operation', async () => {
        const keypair = cipher.generateRandomJwk();
        const agentOp = await helper.createAgentOp(keypair);

        const did = await gatekeeper.createDID(agentOp);

        expect(did.startsWith('did:cid:')).toBe(true);
    });

    it('should create DID for local registry', async () => {
        const keypair = cipher.generateRandomJwk();
        const agentOp = await helper.createAgentOp(keypair, { version: 1, registry: 'local' });

        const did = await gatekeeper.createDID(agentOp);

        expect(did.startsWith('did:cid:')).toBe(true);
    });

    it('should throw exception on invalid version', async () => {
        const keypair = cipher.generateRandomJwk();
        const agentOp = await helper.createAgentOp(keypair, { version: 2 });

        try {
            await gatekeeper.createDID(agentOp);
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe('Invalid operation: registration.version=2');
        }
    });

    // eslint-disable-next-line
    it('should throw exception on invalid registry', async () => {
        const keypair = cipher.generateRandomJwk();
        const agentOp = await helper.createAgentOp(keypair, { version: 1, registry: 'mock registry' });

        try {
            await gatekeeper.createDID(agentOp);
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe('Invalid operation: registration.registry=mock registry');
        }
    });

    it('should throw exception on unsupported registry', async () => {
        const keypair = cipher.generateRandomJwk();
        const agentOp = await helper.createAgentOp(keypair, { version: 1, registry: 'BTC:signet' });

        const gatekeeper = new Gatekeeper({ db, ipfs, console: mockConsole, registries: ['hyperswarm'] });

        try {
            await gatekeeper.createDID(agentOp);
            throw new ExpectedExceptionError();
        } catch (error: any) {
            // eslint-disable-next-line
            expect(error.message).toBe('Invalid operation: registry BTC:signet not supported');
        }
    });

    it('should throw exception on invalid type', async () => {
        const keypair = cipher.generateRandomJwk();
        const agentOp = await helper.createAgentOp(keypair, { version: 1, registry: 'mock registry' });
        // @ts-expect-error Testing invalid usage
        agentOp.registration!.type = 'mock';

        try {
            await gatekeeper.createDID(agentOp);
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe('Invalid operation: registration.type=mock');
        }
    });

    it('should throw exception on invalid create agent operation', async () => {
        try {
            // @ts-expect-error Testing invalid usage
            await gatekeeper.createDID();
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe('Invalid operation: missing');
        }

        const keypair = cipher.generateRandomJwk();

        try {
            const agentOp = await helper.createAgentOp(keypair);
            // @ts-expect-error Testing invalid usage
            agentOp.type = 'mock';
            await gatekeeper.createDID(agentOp);
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe('Invalid operation: type=mock');
        }

        try {
            const agentOp = await helper.createAgentOp(keypair);
            agentOp.created = 'mock';
            await gatekeeper.createDID(agentOp);
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe('Invalid operation: created=mock');
        }

        try {
            const agentOp = await helper.createAgentOp(keypair);
            agentOp.registration = undefined;
            await gatekeeper.createDID(agentOp);
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe('Invalid operation: registration');
        }

        try {
            const agentOp = await helper.createAgentOp(keypair);
            agentOp.created = undefined;
            await gatekeeper.createDID(agentOp);
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe('Invalid operation: created=undefined');
        }

        try {
            const agentOp = await helper.createAgentOp(keypair);
            agentOp.proof = undefined;
            await gatekeeper.createDID(agentOp);
            throw new ExpectedExceptionError();
        } catch (error: any) {
            // eslint-disable-next-line
            expect(error.message).toBe('Invalid operation: proof');
        }

        try {
            const agentOp = await helper.createAgentOp(keypair);
            agentOp.publicJwk = undefined;
            await gatekeeper.createDID(agentOp);
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe('Invalid operation: publicJwk');
        }
    });

    it('should throw exception on create op size exceeding limit', async () => {
        const gk = new Gatekeeper({ db, ipfs, console: mockConsole, maxOpBytes: 100 });
        const keypair = cipher.generateRandomJwk();
        const agentOp = await helper.createAgentOp(keypair);

        try {
            await gk.createDID(agentOp);
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe('Invalid operation: size');
        }
    });

    it('should create DID from asset operation', async () => {
        const keypair = cipher.generateRandomJwk();
        const agentOp = await helper.createAgentOp(keypair);
        const agent = await gatekeeper.createDID(agentOp);
        const assetOp = await helper.createAssetOp(agent, keypair);

        const did = await gatekeeper.createDID(assetOp);

        expect(did.startsWith('did:cid:')).toBe(true);
    });

    it('should throw exception on invalid create asset operation', async () => {
        const keypair = cipher.generateRandomJwk();
        const agentOp = await helper.createAgentOp(keypair);
        const agent = await gatekeeper.createDID(agentOp);

        try {
            // inconsistent registry
            const assetOp = await helper.createAssetOp(agent, keypair, { registry: 'hyperswarm' });
            await gatekeeper.createDID(assetOp);
            throw new ExpectedExceptionError();
        } catch (error: any) {
            // Can't let local IDs create assets on other registries
            expect(error.message).toBe('Invalid operation: non-local registry=hyperswarm');
        }

        try {
            // invalid controller
            const assetOp = await helper.createAssetOp(agent, keypair, { registry: 'hyperswarm' });
            assetOp.controller = 'mock';
            await gatekeeper.createDID(assetOp);
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe('Invalid operation: signer is not controller');
        }

        try {
            // invalid proof
            const assetOp = await helper.createAssetOp(agent, keypair, { registry: 'hyperswarm' });
            assetOp.proof = undefined;
            await gatekeeper.createDID(assetOp);
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe('Invalid operation: proof');
        }

        try {
            // invalid validUntil date
            const assetOp = await helper.createAssetOp(agent, keypair, { registry: 'hyperswarm', validUntil: 'mock' });
            await gatekeeper.createDID(assetOp);
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe('Invalid operation: registration.validUntil=mock');
        }
    });

    it('should throw exception when registry queue exceeds limit', async () => {
        const gk = new Gatekeeper({ db, ipfs, console: mockConsole, maxQueueSize: 5, registries: ['hyperswarm', 'BTC:signet'] });

        try {
            for (let i = 0; i < 10; i++) {
                const keypair = cipher.generateRandomJwk();
                const agentOp = await helper.createAgentOp(keypair, { registry: 'BTC:signet' });
                await gk.createDID(agentOp);
            }
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe('Queue full: registry BTC:signet has 5 operations waiting to be anchored; retry once they are');
        }
        expect(await gk.listRegistries()).toContain('BTC:signet');

        // A reset empties the queue, so the registry takes operations again.
        await gk.resetDb();
        const did = await gk.createDID(await helper.createAgentOp(cipher.generateRandomJwk(), { registry: 'BTC:signet' }));
        expect(did).toBeDefined();
    });

    it('does not mark a queue full from a size read before a clear drained it', async () => {
        const store = new DbJsonMemory('race');
        const gk = new Gatekeeper({ db: store, ipfs, console: mockConsole, maxQueueSize: 1, registries: ['hyperswarm', 'BTC:signet'] });
        await gk.resetDb();
        const gkHelper = new TestHelper(gk, cipher);

        // The mediator clears the queue after the append has read its size,
        // before that size is acted on.
        const append = store.queueOperation.bind(store);
        store.queueOperation = async (registry, op) => {
            const size = await append(registry, op);
            if (registry === 'BTC:signet') {
                await gk.clearQueue(registry, await gk.getQueue(registry));
            }
            return size;
        };

        await gk.createDID(await gkHelper.createAgentOp(cipher.generateRandomJwk(), { registry: 'BTC:signet' }));
        expect(await gk.getQueue('BTC:signet')).toStrictEqual([]);

        store.queueOperation = append;
        await gk.createDID(await gkHelper.createAgentOp(cipher.generateRandomJwk(), { registry: 'BTC:signet' }));
        expect(await gk.getQueue('BTC:signet')).toHaveLength(1);
    });
});

describe('resolveDID', () => {
    it('should resolve a valid agent DID', async () => {
        const keypair = cipher.generateRandomJwk();
        const agentOp = await helper.createAgentOp(keypair);
        const opid = await gatekeeper.generateCID(agentOp);
        const did = await gatekeeper.createDID(agentOp);
        const doc = await gatekeeper.resolveDID(did);
        const expected = {
            didDocument: {
                "@context": [
                    // eslint-disable-next-line
                    "https://www.w3.org/ns/did/v1",
                ],
                authentication: [
                    "#key-1",
                ],
                assertionMethod: [
                    "#key-1",
                ],
                capabilityInvocation: [
                    "#key-1",
                ],
                id: did,
                verificationMethod: [
                    {
                        controller: did,
                        id: "#key-1",
                        publicKeyJwk: agentOp.publicJwk,
                        type: "EcdsaSecp256k1VerificationKey2019",
                    },
                ],
            },
            didDocumentData: {},
            didDocumentMetadata: {
                created: expect.any(String),
                versionSequence: "1",
                confirmed: true,
                versionId: opid
            },
            didResolutionMetadata: {
                retrieved: expect.any(String),
            },
            didDocumentRegistration: agentOp.registration
        };

        expect(doc).toStrictEqual(expected);
    });

    it('should resolve a valid agent DID after an update', async () => {

        const keypair = cipher.generateRandomJwk();
        const agentOp = await helper.createAgentOp(keypair);
        const did = await gatekeeper.createDID(agentOp);
        const doc = await gatekeeper.resolveDID(did);
        doc.didDocumentData = { mock: 1 };
        const updateOp = await helper.createUpdateOp(keypair, did, doc);
        const opid = await gatekeeper.generateCID(updateOp);
        const ok = await gatekeeper.updateDID(updateOp);
        const updatedDoc = await gatekeeper.resolveDID(did);
        const expected = {
            didDocument: {
                "@context": [
                    "https://www.w3.org/ns/did/v1",
                ],
                authentication: [
                    "#key-1",
                ],
                assertionMethod: [
                    "#key-1",
                ],
                capabilityInvocation: [
                    "#key-1",
                ],
                id: did,
                verificationMethod: [
                    {
                        controller: did,
                        id: "#key-1",
                        publicKeyJwk: agentOp.publicJwk,
                        type: "EcdsaSecp256k1VerificationKey2019",
                    },
                ],
            },
            didDocumentData: doc.didDocumentData,
            didDocumentMetadata: {
                created: expect.any(String),
                updated: expect.any(String),
                versionSequence: "2",
                confirmed: true,
                versionId: opid
            },
            didResolutionMetadata: {
                retrieved: expect.any(String),
            },
            didDocumentRegistration: agentOp.registration
        };

        expect(ok).toBe(true);
        expect(updatedDoc).toStrictEqual(expected);
    });

    it('should resolve confirmed version when specified', async () => {

        const keypair = cipher.generateRandomJwk();
        const agentOp = await helper.createAgentOp(keypair, { version: 1, registry: 'hyperswarm' }); // Specify hyperswarm registry for this agent
        const did = await gatekeeper.createDID(agentOp);
        const expected = await gatekeeper.resolveDID(did);
        const update = await gatekeeper.resolveDID(did);
        update.didDocumentData = { mock: 1 };
        const updateOp = await helper.createUpdateOp(keypair, did, update);
        const ok = await gatekeeper.updateDID(updateOp);
        const confirmedDoc = await gatekeeper.resolveDID(did, { confirm: true });

        // Update expected to match the new retrieved timestamp
        expected!.didResolutionMetadata!.retrieved = expect.any(String);

        expect(ok).toBe(true);
        expect(confirmedDoc).toStrictEqual(expected);
    });

    it('should resolve verified version after an update', async () => {

        const keypair = cipher.generateRandomJwk();
        const agentOp = await helper.createAgentOp(keypair);
        const did = await gatekeeper.createDID(agentOp);
        await gatekeeper.resolveDID(did, { confirm: true });
        const update = await gatekeeper.resolveDID(did);
        update.didDocumentData = { mock: 1 };
        const updateOp = await helper.createUpdateOp(keypair, did, update);
        const opid = await gatekeeper.generateCID(updateOp);
        const ok = await gatekeeper.updateDID(updateOp);
        const verifiedDoc = await gatekeeper.resolveDID(did, { verify: true });

        const expected = {
            didDocument: {
                "@context": [
                    "https://www.w3.org/ns/did/v1",
                ],
                authentication: [
                    "#key-1",
                ],
                assertionMethod: [
                    "#key-1",
                ],
                capabilityInvocation: [
                    "#key-1",
                ],
                id: did,
                verificationMethod: [
                    {
                        controller: did,
                        id: "#key-1",
                        publicKeyJwk: agentOp.publicJwk,
                        type: "EcdsaSecp256k1VerificationKey2019",
                    },
                ],
            },
            didDocumentData: update.didDocumentData,
            didDocumentMetadata: {
                created: expect.any(String),
                updated: expect.any(String),
                versionSequence: "2",
                confirmed: true,
                versionId: opid
            },
            didResolutionMetadata: {
                retrieved: expect.any(String),
            },
            didDocumentRegistration: agentOp.registration
        };

        expect(ok).toBe(true);
        expect(verifiedDoc).toStrictEqual(expected);
    });

    it('should resolve unconfirmed version when specified', async () => {

        const keypair = cipher.generateRandomJwk();
        const agentOp = await helper.createAgentOp(keypair, { version: 1, registry: 'hyperswarm' }); // Specify hyperswarm registry for this agent
        const did = await gatekeeper.createDID(agentOp);
        const update = await gatekeeper.resolveDID(did);
        update.didDocumentData = { mock: 1 };
        const updateOp = await helper.createUpdateOp(keypair, did, update);
        const opid = await gatekeeper.generateCID(updateOp);
        const ok = await gatekeeper.updateDID(updateOp);
        const updatedDoc = await gatekeeper.resolveDID(did, { confirm: false });
        const expected = {
            didDocument: {
                "@context": [
                    "https://www.w3.org/ns/did/v1",
                ],
                authentication: [
                    "#key-1",
                ],
                assertionMethod: [
                    "#key-1",
                ],
                capabilityInvocation: [
                    "#key-1",
                ],
                id: did,
                verificationMethod: [
                    {
                        controller: did,
                        id: "#key-1",
                        publicKeyJwk: agentOp.publicJwk,
                        type: "EcdsaSecp256k1VerificationKey2019",
                    },
                ],
            },
            didDocumentData: update.didDocumentData,
            didDocumentMetadata: {
                created: expect.any(String),
                updated: expect.any(String),
                versionSequence: "2",
                confirmed: false,
                versionId: opid
            },
            didResolutionMetadata: {
                retrieved: expect.any(String),
            },
            didDocumentRegistration: agentOp.registration
        };

        expect(ok).toBe(true);
        expect(updatedDoc).toStrictEqual(expected);
    });

    it('should resolve version at specified time', async () => {
        const keypair = cipher.generateRandomJwk();
        const agentOp = await helper.createAgentOp(keypair, { version: 1, registry: 'BTC:signet' });
        const did = await gatekeeper.createDID(agentOp);

        // Add 10 versions
        for (let i = 0; i < 10; i++) {
            const update = await gatekeeper.resolveDID(did);
            update.didDocumentData = { mock: i + 1 };
            const updateOp = await helper.createUpdateOp(keypair, did, update);
            await gatekeeper.updateDID(updateOp);
        }

        const ops = await gatekeeper.exportDID(did);
        let timestamp = Date.now();

        for (const op of ops) {
            anchorEvent(op, 'BTC:signet', timestamp);
            timestamp += 3600000; // add 1 hour to timestamp for each op
            op.time = new Date(timestamp).toISOString();
        }

        await gatekeeper.importBatch(ops);
        await gatekeeper.processEvents();

        // Pick a time out of the middle of the updates
        const doc = await gatekeeper.resolveDID(did, { versionTime: ops[5].time });

        expect(doc.didDocumentMetadata!.versionSequence).toBe("6");
        expect(doc.didDocumentMetadata!.confirmed).toBe(true);
        expect(doc.didDocumentData).toStrictEqual({ mock: 5 });
    });


    it('should resolve specified version', async () => {

        const keypair = cipher.generateRandomJwk();
        const agentOp = await helper.createAgentOp(keypair);
        const did = await gatekeeper.createDID(agentOp);

        let expected;

        // Add 10 versions, save one from the middle
        for (let i = 0; i < 10; i++) {
            const update = await gatekeeper.resolveDID(did);

            if (i === 5) {
                expected = update;
            }

            update.didDocumentData = { mock: 1 };
            const updateOp = await helper.createUpdateOp(keypair, did, update);
            await gatekeeper.updateDID(updateOp);
        }

        const versionSequence = parseInt(expected!.didDocumentMetadata!.versionSequence!, 10);
        const doc = await gatekeeper.resolveDID(did, { versionSequence });

        // Update expected to match the new retrieved timestamp
        expected!.didResolutionMetadata!.retrieved = expect.any(String);

        expect(doc).toStrictEqual(expected);
    });

    it('should resolve all specified versions', async () => {

        const keypair = cipher.generateRandomJwk();
        const agentOp = await helper.createAgentOp(keypair);
        const did = await gatekeeper.createDID(agentOp);

        // Add 10 versions
        for (let i = 0; i < 10; i++) {
            const update = await gatekeeper.resolveDID(did);
            update.didDocumentData = { mock: 1 };
            const updateOp = await helper.createUpdateOp(keypair, did, update);
            await gatekeeper.updateDID(updateOp);
        }

        for (let i = 0; i < 10; i++) {
            const doc = await gatekeeper.resolveDID(did, { versionSequence: i + 1 });
            const version = (i + 1).toString();
            expect(doc.didDocumentMetadata!.versionSequence).toBe(version);
        }
    });

    it('should resolve a valid asset DID', async () => {
        const keypair = cipher.generateRandomJwk();
        const agentOp = await helper.createAgentOp(keypair);
        const agent = await gatekeeper.createDID(agentOp);
        const assetOp = await helper.createAssetOp(agent, keypair);
        delete assetOp.registration!.validUntil;
        const opid = await gatekeeper.generateCID(assetOp);
        const did = await gatekeeper.createDID(assetOp);
        const doc = await gatekeeper.resolveDID(did);
        const expected = {
            didDocument: {
                "@context": [
                    "https://www.w3.org/ns/did/v1",
                ],
                id: did,
                controller: assetOp.controller,
            },
            didDocumentData: assetOp.data,
            didDocumentMetadata: {
                created: expect.any(String),
                versionSequence: "1",
                confirmed: true,
                versionId: opid
            },
            didResolutionMetadata: {
                retrieved: expect.any(String),
            },
            didDocumentRegistration: assetOp.registration
        };

        expect(doc).toStrictEqual(expected);
    });

    async function createAsset(data?: unknown): Promise<string> {
        const keypair = cipher.generateRandomJwk();
        const agent = await gatekeeper.createDID(await helper.createAgentOp(keypair));
        const assetOp: Operation = {
            type: 'create',
            created: new Date().toISOString(),
            registration: { version: 1, type: 'asset', registry: 'local' },
            controller: agent,
            ...(data === undefined ? {} : { data }),
        };
        assetOp.proof = {
            type: 'EcdsaSecp256k1Signature2019',
            created: new Date().toISOString(),
            verificationMethod: `${agent}#key-1`,
            proofPurpose: 'authentication',
            proofValue: Buffer.from(cipher.signHash(cipher.hashJSON(assetOp), keypair.privateJwk), 'hex').toString('base64url'),
        };
        return gatekeeper.createDID(assetOp);
    }

    // The Rust Gatekeeper and the convergence model resolve these the same way.
    it('should resolve an asset created without data with empty data', async () => {
        const did = await createAsset();
        const doc = await gatekeeper.resolveDID(did, { verify: true });

        expect(doc.didDocumentData).toStrictEqual({});
        expect((await gatekeeper.getGenesis(did)).didDocumentData).toBeUndefined();
    });

    it('should resolve an asset created with null data with null data', async () => {
        const did = await createAsset(null);
        const doc = await gatekeeper.resolveDID(did, { verify: true });

        expect(doc.didDocumentData).toBeNull();
    });

    it('should return requested DID in docs', async () => {
        const keypair = cipher.generateRandomJwk();
        const agentOp = await helper.createAgentOp(keypair);
        const did = await gatekeeper.createDID(agentOp);
        const suffix = did.split(':').pop();
        const altDID = `did:alt:prefix:${suffix}`;
        const doc = await gatekeeper.resolveDID(altDID);

        expect(doc!.didDocument!.id).toStrictEqual(altDID);
    });

    it('should return invalidDid error for invalid DIDs', async () => {
        async function checkForInvalidDidError(did?: any) {
            const { didResolutionMetadata } = await gatekeeper.resolveDID(did);
            expect(didResolutionMetadata).toBeDefined();
            expect(didResolutionMetadata!.error).toBe('invalidDid');
        }

        await checkForInvalidDidError();
        await checkForInvalidDidError('');
        await checkForInvalidDidError('mock');
        await checkForInvalidDidError([]);
        await checkForInvalidDidError([1, 2, 3]);
        await checkForInvalidDidError({});
        await checkForInvalidDidError({ mock: 1 });
        await checkForInvalidDidError('did:cid:xxx');
    });

    it('should return notFound error for missing DID', async () => {
        const { didResolutionMetadata } = await gatekeeper.resolveDID('did:cid:z3v8Auah2NPDigFc3qKx183QKL6vY8fJYQk6NeLz7KF2RFtC9c8');
        expect(didResolutionMetadata).toBeDefined();
        expect(didResolutionMetadata!.error).toBe('notFound');
    });

    it('should throw an exception on invalid proof in create op', async () => {
        const keypair = cipher.generateRandomJwk();
        const agentOp = await helper.createAgentOp(keypair);
        const did = await gatekeeper.createDID(agentOp);

        const events = await db.getEvents(did);
        // changing anything in the op will invalidate the proof
        events[0].operation.did = 'mock';
        await db.setEvents(did, events);

        try {
            await gatekeeper.resolveDID(did, { verify: true });
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe('Invalid operation: proof');
        }
    });

    it('should throw an exception on invalid proof in update op', async () => {
        const keypair = cipher.generateRandomJwk();
        const agentOp = await helper.createAgentOp(keypair);
        const did = await gatekeeper.createDID(agentOp);
        const doc = await gatekeeper.resolveDID(did);
        doc.didDocumentData = { mock: 1 };
        const updateOp = await helper.createUpdateOp(keypair, did, doc);
        await gatekeeper.updateDID(updateOp);

        const events = await db.getEvents(did);
        // changing anything in the op will invalidate the proof
        events[1].operation.did = 'mock';
        await db.setEvents(did, events);

        try {
            await gatekeeper.resolveDID(did, { verify: true });
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe('Invalid operation: proof');
        }
    });

    it('should throw an exception on invalid operation previd in update op', async () => {
        const keypair = cipher.generateRandomJwk();
        const agentOp = await helper.createAgentOp(keypair);
        const did = await gatekeeper.createDID(agentOp);
        const doc1 = await gatekeeper.resolveDID(did);
        doc1.didDocumentData = { mock: 1 };
        const updateOp1 = await helper.createUpdateOp(keypair, did, doc1);
        await gatekeeper.updateDID(updateOp1);
        const doc2 = await gatekeeper.resolveDID(did);
        doc2.didDocumentData = { mock: 2 };
        const updateOp2 = await helper.createUpdateOp(keypair, did, doc2);
        await gatekeeper.updateDID(updateOp2);

        const events = await db.getEvents(did);
        // if we swap update events the sigs will be valid but the previd will be invalid
        [events[1], events[2]] = [events[2], events[1]];
        await db.setEvents(did, events);

        try {
            await gatekeeper.resolveDID(did, { verify: true });
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe('Invalid operation: previd');
        }
    });
});

describe('updateDID', () => {
    it('should update a valid DID', async () => {
        const keypair = cipher.generateRandomJwk();
        const agentOp = await helper.createAgentOp(keypair);
        const did = await gatekeeper.createDID(agentOp);
        const doc = await gatekeeper.resolveDID(did);
        doc.didDocumentData = { mock: 1 };
        const updateOp = await helper.createUpdateOp(keypair, did, doc);
        const opid = await gatekeeper.generateCID(updateOp);
        const ok = await gatekeeper.updateDID(updateOp);
        const updatedDoc = await gatekeeper.resolveDID(did);

        // Update doc to match expected
        doc.didDocumentMetadata!.updated = expect.any(String);
        doc.didDocumentMetadata!.versionSequence = "2";
        doc.didDocumentMetadata!.versionId = opid;
        doc.didResolutionMetadata!.retrieved = expect.any(String);

        expect(ok).toBe(true);
        expect(updatedDoc).toStrictEqual(doc);
    });

    it('should increment version with each update', async () => {
        const keypair = cipher.generateRandomJwk();
        const agentOp = await helper.createAgentOp(keypair);
        const did = await gatekeeper.createDID(agentOp);
        const doc = await gatekeeper.resolveDID(did);

        for (let i = 0; i < 10; i++) {
            doc.didDocumentData = { mock: i };
            const updateOp = await helper.createUpdateOp(keypair, did, doc);
            const ok = await gatekeeper.updateDID(updateOp);
            const updatedDoc = await gatekeeper.resolveDID(did);

            expect(ok).toBe(true);
            const version = (i + 2).toString();
            expect(updatedDoc.didDocumentMetadata!.versionSequence).toBe(version);
        }
    });

    it('should return false if update operation is invalid', async () => {
        const keypair = cipher.generateRandomJwk();
        const agentOp = await helper.createAgentOp(keypair);
        const did = await gatekeeper.createDID(agentOp);
        const doc = await gatekeeper.resolveDID(did);
        const updateOp = await helper.createUpdateOp(keypair, did, doc);
        updateOp.doc!.didDocumentData = 'mock';
        const ok = await gatekeeper.updateDID(updateOp);

        expect(ok).toBe(false);
    });

    it('should throw exception on invalid update operation', async () => {
        const keypair = cipher.generateRandomJwk();
        const agentOp = await helper.createAgentOp(keypair);
        const did = await gatekeeper.createDID(agentOp);
        const doc = await gatekeeper.resolveDID(did);

        try {
            const updateOp = await helper.createUpdateOp(keypair, did, doc);
            delete updateOp.proof;
            await gatekeeper.updateDID(updateOp);
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe('Invalid operation: proof');
        }

        try {
            const updateOp = await helper.createUpdateOp(keypair, did, doc);
            delete updateOp.did;
            await gatekeeper.updateDID(updateOp);
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe('Invalid operation: missing operation.did');
        }
    });

    it('should throw exception on update op size exceeding limit', async () => {
        const keypair = cipher.generateRandomJwk();
        const agentOp = await helper.createAgentOp(keypair);
        const did = await gatekeeper.createDID(agentOp);
        const doc = await gatekeeper.resolveDID(did);

        try {
            const gk = new Gatekeeper({ db, ipfs, console: mockConsole, maxOpBytes: 100 });
            const updateOp = await helper.createUpdateOp(keypair, did, doc);
            await gk.updateDID(updateOp);
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe('Invalid operation: size');
        }
    });

    it('should verify DID that has been updated multiple times', async () => {
        const keypair = cipher.generateRandomJwk();
        const agentOp = await helper.createAgentOp(keypair);
        const did = await gatekeeper.createDID(agentOp);
        const doc = await gatekeeper.resolveDID(did);

        for (let i = 0; i < 10; i++) {
            doc.didDocumentData = { mock: i };
            const updateOp = await helper.createUpdateOp(keypair, did, doc);
            await gatekeeper.updateDID(updateOp);
        }

        const doc2 = await gatekeeper.resolveDID(did, { verify: true });
        expect(doc2.didDocumentMetadata!.versionSequence).toBe("11");
    });

    it('should throw exception when registry queue exceeds limit', async () => {
        const gk = new Gatekeeper({ db, ipfs, console: mockConsole, maxQueueSize: 5, registries: ['hyperswarm', 'BTC:signet'] });

        const keypair = cipher.generateRandomJwk();
        const agentOp = await helper.createAgentOp(keypair, { registry: 'BTC:signet' });

        const did = await gk.createDID(agentOp);
        const doc = await gk.resolveDID(did);

        try {
            for (let i = 0; i < 10; i++) {
                doc.didDocumentData = { mock: i };
                const updateOp = await helper.createUpdateOp(keypair, did, doc);
                await gk.updateDID(updateOp);
            }
            throw new ExpectedExceptionError();
        } catch (error: any) {
            expect(error.message).toBe('Queue full: registry BTC:signet has 5 operations waiting to be anchored; retry once they are');
        }
        expect(await gk.listRegistries()).toContain('BTC:signet');
    });
});

describe('deleteDID', () => {
    it('should delete a valid DID', async () => {
        const keypair = cipher.generateRandomJwk();
        const agentOp = await helper.createAgentOp(keypair);
        const did = await gatekeeper.createDID(agentOp);
        const deleteOp = await helper.createDeleteOp(keypair, did);
        const ok = await gatekeeper.deleteDID(deleteOp);
        const doc = await gatekeeper.resolveDID(did);

        expect(ok).toBe(true);
        expect(doc).toBeDefined();
        expect(doc.didDocument).toStrictEqual({ id: did });
        expect(doc.didDocumentMetadata!.deactivated).toBe(true);
        expect(doc.didDocumentMetadata!.versionSequence).toBe("2");
    });
});
