import {
    InvalidParameterError,
    KeymasterError,
} from '@didcid/common/errors';
import type {
    DidCidDocument,
    ResolveDIDOptions,
} from '@didcid/clients/gatekeeper-types';
import type {
    CreateAssetOptions,
    EncryptOptions,
    IDInfo,
    NoticeMessage,
    PollConfig,
    PollResults,
    Vault,
    VaultOptions,
    ViewBallotResult,
    ViewPollResult,
    WalletFile,
} from '@didcid/keymaster/types';

// What the poll code uses of the Keymaster. Its own public methods are here too,
// so that a replacement of one on the Keymaster is seen by the others.
export interface PollsHost {
    readonly ephemeralRegistry: string;
    readonly maxAliasLength: number;
    fetchIdInfo(id?: string, wallet?: WalletFile): Promise<IDInfo>;
    lookupDID(name: string): Promise<string>;
    resolveDID(did: string, options?: ResolveDIDOptions): Promise<DidCidDocument>;
    listAssets(owner?: string): Promise<string[]>;
    encryptJSON(json: unknown, did: string, options?: EncryptOptions): Promise<string>;
    decryptJSON(did: string): Promise<unknown>;
    createNotice(message: NoticeMessage, options?: CreateAssetOptions): Promise<string>;
    createVault(options?: VaultOptions): Promise<string>;
    getVault(vaultId: string, options?: ResolveDIDOptions): Promise<Vault>;
    testVault(id: string, options?: ResolveDIDOptions): Promise<boolean>;
    decryptVault(vault: Vault): Promise<unknown>;
    generateSaltedId(vault: Vault, memberDID: string): string;
    addVaultMember(vaultId: string, memberId: string): Promise<boolean>;
    removeVaultMember(vaultId: string, memberId: string): Promise<boolean>;
    listVaultMembers(vaultId: string): Promise<Record<string, any>>;
    addVaultItem(vaultId: string, name: string, buffer: Buffer): Promise<boolean>;
    removeVaultItem(vaultId: string, name: string): Promise<boolean>;
    listVaultItems(vaultId: string, options?: ResolveDIDOptions): Promise<Record<string, any>>;
    getVaultItem(vaultId: string, name: string, options?: ResolveDIDOptions): Promise<Buffer | null>;
    getPoll(id: string): Promise<PollConfig | null>;
    testPoll(id: string): Promise<boolean>;
}

export enum PollItems {
    POLL = 'poll',
    RESULTS = 'results',
}

export class Polls {
    constructor(private readonly host: PollsHost) { }

    async pollTemplate(): Promise<PollConfig> {
        const now = new Date();
        const nextWeek = new Date();
        nextWeek.setDate(now.getDate() + 7);

        return {
            version: 2,
            name: 'poll-name',
            description: 'What is this poll about?',
            options: ['yes', 'no', 'abstain'],
            deadline: nextWeek.toISOString(),
        };
    }

    async createPoll(
        config: PollConfig,
        options: VaultOptions = {}
    ): Promise<string> {
        if (config.version !== 2) {
            throw new InvalidParameterError('poll.version');
        }

        if (!config.name) {
            throw new InvalidParameterError('poll.name');
        }

        if (!config.description) {
            throw new InvalidParameterError('poll.description');
        }

        if (!config.options || !Array.isArray(config.options) || config.options.length < 2 || config.options.length > 10) {
            throw new InvalidParameterError('poll.options');
        }

        if (!config.deadline) {
            throw new InvalidParameterError('poll.deadline');
        }

        const deadline = new Date(config.deadline);

        if (isNaN(deadline.getTime())) {
            throw new InvalidParameterError('poll.deadline');
        }

        if (deadline < new Date()) {
            throw new InvalidParameterError('poll.deadline');
        }

        const vaultDid = await this.host.createVault(options);
        const buffer = Buffer.from(JSON.stringify(config), 'utf-8');
        await this.host.addVaultItem(vaultDid, PollItems.POLL, buffer);

        return vaultDid;
    }

    async getPoll(id: string): Promise<PollConfig | null> {
        const isVault = await this.host.testVault(id);
        if (!isVault) {
            return null;
        }

        try {
            const buffer = await this.host.getVaultItem(id, PollItems.POLL);
            if (!buffer) {
                return null;
            }

            const config = JSON.parse(buffer.toString('utf-8'));
            return config as PollConfig;
        }
        catch {
            return null;
        }
    }

    async testPoll(id: string): Promise<boolean> {
        try {
            const config = await this.host.getPoll(id);
            return config !== null;
        }
        catch {
            return false;
        }
    }

    async listPolls(owner?: string): Promise<string[]> {
        const assets = await this.host.listAssets(owner);
        const polls: string[] = [];

        for (const did of assets) {
            const isPoll = await this.host.testPoll(did);

            if (isPoll) {
                polls.push(did);
            }
        }

        return polls;
    }

    async addPollVoter(pollId: string, memberId: string): Promise<boolean> {
        const config = await this.host.getPoll(pollId);
        if (!config) {
            throw new InvalidParameterError('pollId');
        }

        return this.host.addVaultMember(pollId, memberId);
    }

    async removePollVoter(pollId: string, memberId: string): Promise<boolean> {
        const config = await this.host.getPoll(pollId);
        if (!config) {
            throw new InvalidParameterError('pollId');
        }

        return this.host.removeVaultMember(pollId, memberId);
    }

    async listPollVoters(pollId: string): Promise<Record<string, any>> {
        const config = await this.host.getPoll(pollId);
        if (!config) {
            throw new InvalidParameterError('pollId');
        }

        return this.host.listVaultMembers(pollId);
    }

    async viewPoll(pollId: string): Promise<ViewPollResult> {
        const id = await this.host.fetchIdInfo();
        const config = await this.host.getPoll(pollId);

        if (!config) {
            throw new InvalidParameterError('pollId');
        }

        const doc = await this.host.resolveDID(pollId);
        const isOwner = (doc.didDocument?.controller === id.did);
        const voteExpired = Date.now() > new Date(config.deadline).getTime();

        let isEligible = false;
        let hasVoted = false;
        const ballots: string[] = [];

        try {
            const vault = await this.host.getVault(pollId);
            const members = await this.host.listVaultMembers(pollId);
            isEligible = isOwner || !!members[id.did];

            const items = await this.host.listVaultItems(pollId);
            for (const itemName of Object.keys(items)) {
                if (itemName !== PollItems.POLL && itemName !== PollItems.RESULTS) {
                    ballots.push(itemName);
                }
            }

            const myBallotKey = this.generateBallotKey(vault, id.did);
            hasVoted = ballots.includes(myBallotKey);
        }
        catch {
            isEligible = false;
        }

        const view: ViewPollResult = {
            description: config.description,
            options: config.options,
            deadline: config.deadline,
            isOwner,
            isEligible,
            voteExpired,
            hasVoted,
            ballots,
        };

        if (isOwner) {
            view.results = await this.computePollResults(pollId, config);
        }
        else {
            try {
                const resultsBuffer = await this.host.getVaultItem(pollId, PollItems.RESULTS);
                if (resultsBuffer) {
                    view.results = JSON.parse(resultsBuffer.toString('utf-8'));
                }
            }
            catch { }
        }

        return view;
    }

    private async computePollResults(pollId: string, config: PollConfig): Promise<PollResults> {
        const vault = await this.host.getVault(pollId);
        const members = await this.host.listVaultMembers(pollId);
        const items = await this.host.listVaultItems(pollId);

        const results: PollResults = {
            tally: [],
            ballots: [],
        };

        results.tally.push({ vote: 0, option: 'spoil', count: 0 });
        for (let i = 0; i < config.options.length; i++) {
            results.tally.push({ vote: i + 1, option: config.options[i], count: 0 });
        }

        // Build ballotKey → memberDID mapping
        const keyToMember: Record<string, string> = {};
        for (const memberDID of Object.keys(members)) {
            const ballotKey = this.generateBallotKey(vault, memberDID);
            keyToMember[ballotKey] = memberDID;
        }

        // Include owner in mapping
        const id = await this.host.fetchIdInfo();
        const ownerKey = this.generateBallotKey(vault, id.did);
        keyToMember[ownerKey] = id.did;

        let voted = 0;

        for (const [itemName, itemMeta] of Object.entries(items)) {
            if (itemName === PollItems.POLL || itemName === PollItems.RESULTS) {
                continue;
            }

            const ballotBuffer = await this.host.getVaultItem(pollId, itemName);
            if (!ballotBuffer) {
                continue;
            }

            const ballotDid = ballotBuffer.toString('utf-8');
            const decrypted = await this.host.decryptJSON(ballotDid) as { vote: number };
            const vote = decrypted.vote;
            const voterDID = keyToMember[itemName] || itemName;

            if (results.ballots) {
                results.ballots.push({
                    voter: voterDID,
                    vote,
                    option: vote === 0 ? 'spoil' : config.options[vote - 1],
                    received: (itemMeta as any).added || '',
                });
            }

            voted += 1;
            if (vote >= 0 && vote < results.tally.length) {
                results.tally[vote].count += 1;
            }
        }

        const total = Object.keys(members).length + 1; // +1 for owner
        const voteExpired = Date.now() > new Date(config.deadline).getTime();

        results.votes = {
            eligible: total,
            received: voted,
            pending: total - voted,
        };
        results.final = voteExpired || (voted === total);

        return results;
    }

    async votePoll(
        pollId: string,
        vote: number,
        options: { registry?: string; validUntil?: string } = {}
    ): Promise<string> {
        const id = await this.host.fetchIdInfo();
        const didPoll = await this.host.lookupDID(pollId);
        const doc = await this.host.resolveDID(didPoll);
        const config = await this.host.getPoll(pollId);

        if (!config) {
            throw new InvalidParameterError('pollId');
        }

        const owner = doc.didDocument?.controller;

        if (!owner) {
            throw new KeymasterError('owner missing from poll');
        }

        // Check vault membership
        let isEligible = false;
        if (id.did === owner) {
            isEligible = true;
        }
        else {
            try {
                const vault = await this.host.getVault(didPoll);
                await this.host.decryptVault(vault);
                isEligible = true;
            }
            catch {
                isEligible = false;
            }
        }

        if (!isEligible) {
            throw new InvalidParameterError('voter is not a poll member');
        }

        const expired = Date.now() > new Date(config.deadline).getTime();

        if (expired) {
            throw new InvalidParameterError('poll has expired');
        }

        const max = config.options.length;

        if (!Number.isInteger(vote) || vote < 0 || vote > max) {
            throw new InvalidParameterError('vote');
        }

        const ballot = {
            poll: didPoll,
            vote: vote,
        };

        // Encrypt for owner and sender (voter can view their own ballot)
        return await this.host.encryptJSON(ballot, owner, options);
    }

    async sendPoll(pollId: string): Promise<string> {
        const didPoll = await this.host.lookupDID(pollId);
        const config = await this.host.getPoll(didPoll);

        if (!config) {
            throw new InvalidParameterError('pollId');
        }

        const members = await this.host.listVaultMembers(didPoll);
        const voters = Object.keys(members);

        if (voters.length === 0) {
            throw new KeymasterError('No poll voters found');
        }

        const registry = this.host.ephemeralRegistry;
        const validUntil = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
        const message: NoticeMessage = {
            to: voters,
            dids: [didPoll],
        };

        return this.host.createNotice(message, { registry, validUntil });
    }

    async sendBallot(ballotDid: string, pollId: string): Promise<string> {
        const didPoll = await this.host.lookupDID(pollId);
        const config = await this.host.getPoll(didPoll);

        if (!config) {
            throw new InvalidParameterError('pollId is not a valid poll');
        }

        const pollDoc = await this.host.resolveDID(didPoll);
        const ownerDid = pollDoc.didDocument?.controller;

        if (!ownerDid) {
            throw new KeymasterError('poll owner not found');
        }

        const registry = this.host.ephemeralRegistry;
        const validUntil = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
        const message: NoticeMessage = {
            to: [ownerDid],
            dids: [ballotDid],
        };

        return this.host.createNotice(message, { registry, validUntil });
    }

    async viewBallot(ballotDid: string): Promise<ViewBallotResult> {
        const docBallot = await this.host.resolveDID(ballotDid);
        const voter = docBallot.didDocument?.controller;

        const result: ViewBallotResult = {
            poll: '',
            voter: voter || undefined,
        };

        try {
            const data = await this.host.decryptJSON(ballotDid) as { poll: string; vote: number };
            result.poll = data.poll;
            result.vote = data.vote;

            const config = await this.host.getPoll(data.poll);
            if (config && data.vote > 0 && data.vote <= config.options.length) {
                result.option = config.options[data.vote - 1];
            }
            else if (data.vote === 0) {
                result.option = 'spoil';
            }
        }
        catch {
            // Caller cannot decrypt (not the owner) — return limited info
        }

        return result;
    }

    async updatePoll(ballot: string): Promise<boolean> {
        const id = await this.host.fetchIdInfo();

        const didBallot = await this.host.lookupDID(ballot);
        const docBallot = await this.host.resolveDID(ballot);
        const didVoter = docBallot.didDocument!.controller!;
        let dataBallot: { poll: string; vote: number };

        try {
            dataBallot = await this.host.decryptJSON(didBallot) as { poll: string; vote: number };

            if (!dataBallot.poll || dataBallot.vote === undefined) {
                throw new InvalidParameterError('ballot');
            }
        }
        catch {
            throw new InvalidParameterError('ballot');
        }

        const didPoll = dataBallot.poll;
        const docPoll = await this.host.resolveDID(didPoll);
        const didOwner = docPoll.didDocument!.controller!;
        const config = await this.host.getPoll(didPoll);

        if (!config) {
            throw new KeymasterError('Cannot find poll related to ballot');
        }

        if (id.did !== didOwner) {
            throw new InvalidParameterError('only owner can update a poll');
        }

        // Check voter is a vault member
        const vault = await this.host.getVault(didPoll);
        const voterBallotKey = this.generateBallotKey(vault, didVoter);
        const members = await this.host.listVaultMembers(didPoll);
        const isMember = !!members[didVoter] || didVoter === id.did;

        if (!isMember) {
            throw new InvalidParameterError('voter is not a poll member');
        }

        const expired = Date.now() > new Date(config.deadline).getTime();

        if (expired) {
            throw new InvalidParameterError('poll has expired');
        }

        const max = config.options.length;
        const vote = dataBallot.vote;

        if (vote < 0 || vote > max) {
            throw new InvalidParameterError('ballot.vote');
        }

        // Store ballot DID as vault item keyed by voter's ballot key
        const buffer = Buffer.from(didBallot, 'utf-8');
        await this.host.addVaultItem(didPoll, voterBallotKey, buffer);

        return true;
    }

    async publishPoll(
        pollId: string,
        options: { reveal?: boolean } = {}
    ): Promise<boolean> {
        const { reveal = false } = options;

        const id = await this.host.fetchIdInfo();
        const doc = await this.host.resolveDID(pollId);
        const owner = doc.didDocument?.controller;

        if (id.did !== owner) {
            throw new InvalidParameterError('only owner can publish a poll');
        }

        const config = await this.host.getPoll(pollId);

        if (!config) {
            throw new InvalidParameterError(pollId);
        }

        const results = await this.computePollResults(pollId, config);

        if (!results.final) {
            throw new InvalidParameterError('poll not final');
        }

        if (!reveal) {
            delete results.ballots;
        }

        const buffer = Buffer.from(JSON.stringify(results), 'utf-8');
        await this.host.addVaultItem(pollId, PollItems.RESULTS, buffer);

        return true;
    }

    async unpublishPoll(pollId: string): Promise<boolean> {
        const id = await this.host.fetchIdInfo();
        const doc = await this.host.resolveDID(pollId);
        const owner = doc.didDocument?.controller;

        if (id.did !== owner) {
            throw new InvalidParameterError(pollId);
        }

        const config = await this.host.getPoll(pollId);

        if (!config) {
            throw new InvalidParameterError(pollId);
        }

        return this.host.removeVaultItem(pollId, PollItems.RESULTS);
    }

    private generateBallotKey(vault: Vault, memberDID: string): string {
        return this.host.generateSaltedId(vault, memberDID).slice(0, this.host.maxAliasLength);
    }

    async isBallot(ballotDid: string): Promise<boolean> {
        let payload: any;
        try {
            payload = await this.host.decryptJSON(ballotDid);
        } catch {
            return false;
        }

        return payload && typeof payload.poll === "string" && typeof payload.vote === "number";
    }
}
