import {
    InvalidParameterError,
    KeymasterError,
} from '@didcid/common/errors';
import type {
    NoticeMessage,
    PollConfig,
    PollResults,
    Vault,
    VaultOptions,
    ViewBallotResult,
    ViewPollResult,
} from '@didcid/keymaster/types';
import type { DidCidDocument } from '@didcid/clients/gatekeeper-types';
import type Keymaster from './keymaster.js';

// The private members of the Keymaster that the poll code uses.
export interface PollInternals {
    readonly ephemeralRegistry: string;
    readonly maxAliasLength: number;
    decryptVault(vault: Vault): Promise<unknown>;
    generateSaltedId(vault: Vault, memberDID: string): string;
    decryptResolvedJSON(doc: DidCidDocument, identity?: string): Promise<unknown>;
    resolveVersions(dids: string[]): Promise<DidCidDocument[][]>;
}

// A ballot's voter is whoever created its asset: the controller of its first
// version. Its current controller is not, because an asset's owner can transfer
// it to any identity without that identity's consent. Gatekeeper accepts each
// update only when the previous version's controller signs it, so when every
// version has the creator as its controller, the creator wrote every version.
// A ballot whose controller has ever been anyone else is from no one.
function voterOf(versions: DidCidDocument[]): string | undefined {
    const creator = versions[0]?.didDocument?.controller;

    if (typeof creator !== 'string' || creator === '') {
        return undefined;
    }

    return versions.every(version => version.didDocument?.controller === creator) ? creator : undefined;
}

// What the poll stores for a recorded ballot: its DID and the version that was
// recorded, which is the version counted. A poll recorded before versions were
// stored holds the ballot's DID alone, and its current version is counted.
interface RecordedBallot {
    ballot: string;
    versionId?: string;
}

function recordedBallot(text: string): RecordedBallot {
    try {
        const parsed = JSON.parse(text);
        if (parsed && typeof parsed.ballot === 'string' && typeof parsed.versionId === 'string') {
            return { ballot: parsed.ballot, versionId: parsed.versionId };
        }
    }
    catch { }

    return { ballot: text };
}

export enum PollItems {
    POLL = 'poll',
    RESULTS = 'results',
}

export class Polls {
    constructor(private readonly keymaster: Keymaster, private readonly internals: PollInternals) { }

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

        const vaultDid = await this.keymaster.createVault(options);
        const buffer = Buffer.from(JSON.stringify(config), 'utf-8');
        await this.keymaster.addVaultItem(vaultDid, PollItems.POLL, buffer);

        return vaultDid;
    }

    async getPoll(id: string, identity?: string): Promise<PollConfig | null> {
        const isVault = await this.keymaster.testVault(id);
        if (!isVault) {
            return null;
        }

        try {
            const buffer = await this.keymaster.getVaultItem(id, PollItems.POLL, undefined, identity);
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
            const config = await this.keymaster.getPoll(id);
            return config !== null;
        }
        catch {
            return false;
        }
    }

    async listPolls(owner?: string): Promise<string[]> {
        const assets = await this.keymaster.listAssets(owner);
        const polls: string[] = [];

        for (const did of assets) {
            const isPoll = await this.keymaster.testPoll(did);

            if (isPoll) {
                polls.push(did);
            }
        }

        return polls;
    }

    async addPollVoter(pollId: string, memberId: string): Promise<boolean> {
        const config = await this.keymaster.getPoll(pollId);
        if (!config) {
            throw new InvalidParameterError('pollId');
        }

        return this.keymaster.addVaultMember(pollId, memberId);
    }

    async removePollVoter(pollId: string, memberId: string): Promise<boolean> {
        const config = await this.keymaster.getPoll(pollId);
        if (!config) {
            throw new InvalidParameterError('pollId');
        }

        // A new key keeps the removed voter from reading ballots and results
        // added later.
        if (!await this.keymaster.removeVaultMember(pollId, memberId)) {
            return false;
        }

        return this.keymaster.rotateVaultKey(pollId);
    }

    async listPollVoters(pollId: string): Promise<Record<string, any>> {
        const config = await this.keymaster.getPoll(pollId);
        if (!config) {
            throw new InvalidParameterError('pollId');
        }

        return this.keymaster.listVaultMembers(pollId);
    }

    async viewPoll(pollId: string): Promise<ViewPollResult> {
        const id = await this.keymaster.fetchIdInfo();
        const config = await this.keymaster.getPoll(pollId);

        if (!config) {
            throw new InvalidParameterError('pollId');
        }

        const doc = await this.keymaster.resolveDID(pollId);
        const isOwner = (doc.didDocument?.controller === id.did);
        const voteExpired = Date.now() > new Date(config.deadline).getTime();

        let isEligible = false;
        let hasVoted = false;
        const ballots: string[] = [];

        try {
            const vault = await this.keymaster.getVault(pollId);
            const members = await this.keymaster.listVaultMembers(pollId);
            isEligible = isOwner || !!members[id.did];

            const items = await this.keymaster.listVaultItems(pollId);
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
                const resultsBuffer = await this.keymaster.getVaultItem(pollId, PollItems.RESULTS);
                if (resultsBuffer) {
                    view.results = JSON.parse(resultsBuffer.toString('utf-8'));
                }
            }
            catch { }
        }

        return view;
    }

    private async computePollResults(pollId: string, config: PollConfig): Promise<PollResults> {
        const vault = await this.keymaster.getVault(pollId);
        const members = await this.keymaster.listVaultMembers(pollId);
        const items = await this.keymaster.listVaultItems(pollId);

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
        const id = await this.keymaster.fetchIdInfo();
        const ownerKey = this.generateBallotKey(vault, id.did);
        keyToMember[ownerKey] = id.did;

        let voted = 0;

        for (const [itemName, itemMeta] of Object.entries(items)) {
            if (itemName === PollItems.POLL || itemName === PollItems.RESULTS) {
                continue;
            }

            // Only the ballots of current voters count: a voter who was
            // removed no longer counts as eligible, so neither does their ballot.
            if (!keyToMember[itemName]) {
                continue;
            }

            const ballotBuffer = await this.keymaster.getVaultItem(pollId, itemName);
            if (!ballotBuffer) {
                continue;
            }

            const { ballot, versionId } = recordedBallot(ballotBuffer.toString('utf-8'));
            let vote: number;
            try {
                const doc = await this.keymaster.resolveDID(ballot, versionId ? { versionId } : undefined);
                const decrypted = await this.internals.decryptResolvedJSON(doc) as { vote: number };
                vote = decrypted.vote;
            }
            catch {
                // A ballot that can no longer be read is not counted.
                continue;
            }
            const voterDID = keyToMember[itemName];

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
        const id = await this.keymaster.fetchIdInfo();
        const didPoll = await this.keymaster.lookupDID(pollId);
        const doc = await this.keymaster.resolveDID(didPoll);
        const config = await this.keymaster.getPoll(pollId);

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
                const vault = await this.keymaster.getVault(didPoll);
                await this.internals.decryptVault(vault);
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
        return await this.keymaster.encryptJSON(ballot, owner, options);
    }

    async sendPoll(pollId: string): Promise<string> {
        const didPoll = await this.keymaster.lookupDID(pollId);
        const config = await this.keymaster.getPoll(didPoll);

        if (!config) {
            throw new InvalidParameterError('pollId');
        }

        const members = await this.keymaster.listVaultMembers(didPoll);
        const voters = Object.keys(members);

        if (voters.length === 0) {
            throw new KeymasterError('No poll voters found');
        }

        const registry = this.internals.ephemeralRegistry;
        const validUntil = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
        const message: NoticeMessage = {
            to: voters,
            dids: [didPoll],
        };

        return this.keymaster.createNotice(message, { registry, validUntil });
    }

    async sendBallot(ballotDid: string, pollId: string): Promise<string> {
        const didPoll = await this.keymaster.lookupDID(pollId);
        const config = await this.keymaster.getPoll(didPoll);

        if (!config) {
            throw new InvalidParameterError('pollId is not a valid poll');
        }

        const pollDoc = await this.keymaster.resolveDID(didPoll);
        const ownerDid = pollDoc.didDocument?.controller;

        if (!ownerDid) {
            throw new KeymasterError('poll owner not found');
        }

        const registry = this.internals.ephemeralRegistry;
        const validUntil = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString();
        const message: NoticeMessage = {
            to: [ownerDid],
            dids: [ballotDid],
        };

        return this.keymaster.createNotice(message, { registry, validUntil });
    }

    async viewBallot(ballotDid: string): Promise<ViewBallotResult> {
        const didBallot = await this.keymaster.lookupDID(ballotDid);
        const [versions = []] = await this.internals.resolveVersions([didBallot]);
        const voter = voterOf(versions);

        const result: ViewBallotResult = {
            poll: '',
            voter: voter || undefined,
        };

        try {
            const data = await this.keymaster.decryptJSON(ballotDid) as { poll: string; vote: number };
            result.poll = data.poll;
            result.vote = data.vote;

            const config = await this.keymaster.getPoll(data.poll);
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

    async updatePoll(ballot: string, identity?: string): Promise<boolean> {
        const id = await this.keymaster.fetchIdInfo(identity);

        const didBallot = await this.keymaster.lookupDID(ballot);
        const [versions = []] = await this.internals.resolveVersions([didBallot]);
        const didVoter = voterOf(versions);
        const docBallot = versions[versions.length - 1];
        const versionId = docBallot?.didDocumentMetadata?.versionId;

        if (!didVoter || !docBallot || docBallot.didDocumentMetadata?.deactivated || !versionId) {
            throw new InvalidParameterError('ballot');
        }

        let dataBallot: { poll: string; vote: number };

        try {
            dataBallot = await this.internals.decryptResolvedJSON(docBallot, identity) as { poll: string; vote: number };

            if (!dataBallot.poll || dataBallot.vote === undefined) {
                throw new InvalidParameterError('ballot');
            }
        }
        catch {
            throw new InvalidParameterError('ballot');
        }

        const didPoll = dataBallot.poll;
        const docPoll = await this.keymaster.resolveDID(didPoll);
        const didOwner = docPoll.didDocument!.controller!;
        const config = await this.keymaster.getPoll(didPoll, identity);

        if (!config) {
            throw new KeymasterError('Cannot find poll related to ballot');
        }

        if (id.did !== didOwner) {
            throw new InvalidParameterError('only owner can update a poll');
        }

        // Check voter is a vault member
        const vault = await this.keymaster.getVault(didPoll);
        const voterBallotKey = this.generateBallotKey(vault, didVoter);
        const members = await this.keymaster.listVaultMembers(didPoll, identity);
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

        // Stored under the voter's ballot key, with the version recorded, so
        // that a later change to the ballot does not change the count.
        const recorded: RecordedBallot = { ballot: didBallot, versionId };
        const buffer = Buffer.from(JSON.stringify(recorded), 'utf-8');
        await this.keymaster.addVaultItem(didPoll, voterBallotKey, buffer, identity);

        return true;
    }

    async publishPoll(
        pollId: string,
        options: { reveal?: boolean } = {}
    ): Promise<boolean> {
        const { reveal = false } = options;

        const id = await this.keymaster.fetchIdInfo();
        const doc = await this.keymaster.resolveDID(pollId);
        const owner = doc.didDocument?.controller;

        if (id.did !== owner) {
            throw new InvalidParameterError('only owner can publish a poll');
        }

        const config = await this.keymaster.getPoll(pollId);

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
        await this.keymaster.addVaultItem(pollId, PollItems.RESULTS, buffer);

        return true;
    }

    async unpublishPoll(pollId: string): Promise<boolean> {
        const id = await this.keymaster.fetchIdInfo();
        const doc = await this.keymaster.resolveDID(pollId);
        const owner = doc.didDocument?.controller;

        if (id.did !== owner) {
            throw new InvalidParameterError(pollId);
        }

        const config = await this.keymaster.getPoll(pollId);

        if (!config) {
            throw new InvalidParameterError(pollId);
        }

        return this.keymaster.removeVaultItem(pollId, PollItems.RESULTS);
    }

    private generateBallotKey(vault: Vault, memberDID: string): string {
        return this.internals.generateSaltedId(vault, memberDID).slice(0, this.internals.maxAliasLength);
    }

    async isBallot(ballotDid: string, identity?: string): Promise<boolean> {
        let payload: any;
        try {
            payload = await this.keymaster.decryptJSON(ballotDid, identity);
        } catch {
            return false;
        }

        return payload && typeof payload.poll === "string" && typeof payload.vote === "number";
    }
}
