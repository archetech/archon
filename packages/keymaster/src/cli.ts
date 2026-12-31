#!/usr/bin/env node
import { program } from 'commander';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

import Keymaster from './keymaster.js';
import DrawbridgeClient from '@didcid/clients/drawbridge';
import CipherNode from '@didcid/cipher/node';
import type { DidCommEnc } from '@didcid/cipher/didcomm';
import { openWalletStore } from './db/open.js';
import os from 'os';
import { createInterface } from 'readline';
import { WalletNotFoundError } from '@didcid/common/errors';
import { ARCHON_HOME_DIRECTORY, directoryWallets, homeWalletPath, resolveWalletPath, walletBackend, walletNotFoundMessage, type WalletBackend } from './wallet-location.js';
import { missingPassphraseMessage, resolvePassphrase, type ResolvedPassphrase } from './passphrase.js';

dotenv.config();

let keymaster: Keymaster;

const UPDATE_OK = "OK";
const UPDATE_FAILED = "Update failed";
const LIGHTNING_ZAP_STATUS_CHECKS = 3;
const LIGHTNING_ZAP_STATUS_DELAY_MS = 1000;
const CASHU_CLAIM_ATTEMPTS = 5;
const CASHU_CLAIM_DELAY_MS = 1000;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'package.json'), 'utf-8'));

// Where a prompted passphrase is offered a home, and read back from.
const SAVED_PASSPHRASE_FILE = path.join(os.homedir(), ARCHON_HOME_DIRECTORY, 'passphrase');

function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

// Progress for a person, on stderr so stdout stays parseable. Not a failure: those go
// through fail(), which also sets the exit status.
function note(text: string): void {
    console.error(text);
}

// Strict because this is money: parseInt would read '10abc' as 10 and '1.5' as 1.
function parseSats(value: string): number {
    const amount = Number(value);
    if (!/^[1-9][0-9]*$/.test(value) || !Number.isSafeInteger(amount)) {
        throw new Error(`amount must be a positive whole number of sats, not '${value}'`);
    }
    return amount;
}

// Seconds, or a count of minutes, hours or days.
function parseDuration(value: string): number {
    const match = /^([1-9][0-9]*)([mhd]?)$/.exec(value);
    if (!match) {
        throw new Error(`locktime must be seconds, or like 30m, 12h or 7d, not '${value}'`);
    }
    const unit = ({ '': 1, m: 60, h: 3600, d: 86400 } as Record<string, number>)[match[2]];
    return Number(match[1]) * unit;
}

// By the time a balance is read the operation has happened, so failing to read it
// must not report the operation as failed.
async function readCashuBalance(mint?: string, id?: string) {
    try {
        return await keymaster.getCashuBalance(mint, id);
    }
    catch {
        return undefined;
    }
}

async function printCashuResult(result: object, mint?: string, id?: string): Promise<void> {
    const balance = await readCashuBalance(mint, id);
    console.log(JSON.stringify(balance ? { ...result, balance } : result, null, 4));
}

// The DID of an identity, so a multi-step operation stays on it if the current
// identity changes along the way.
async function pinnedIdentity(id?: string): Promise<string> {
    const name = id ?? await keymaster.getCurrentId();
    if (!name) {
        throw new Error('No current ID');
    }
    const doc = await keymaster.resolveDID(name);
    return doc.didDocument!.id!;
}

// A Lightning payment can settle a moment before the mint sees it.
async function claimPaidCashuQuote(quote: string, mint?: string, id?: string) {
    for (let attempt = 1; ; attempt++) {
        try {
            return await keymaster.claimCashuMintQuote(quote, mint, id);
        }
        catch (error: any) {
            const unpaid = String(error.error || error.message || error).includes('Cashu quote not paid');
            if (!unpaid || attempt >= CASHU_CLAIM_ATTEMPTS) {
                throw error;
            }
            await sleep(CASHU_CLAIM_DELAY_MS);
        }
    }
}

// readline redraws the whole line on every keystroke, so the query is written
// once by hand and every later redraw is swallowed -- otherwise the secret is
// echoed back character by character.
function askHidden(query: string): Promise<string> {
    return new Promise((resolve) => {
        const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });
        let asked = false;

        (rl as unknown as { _writeToOutput: (chunk: string) => void })._writeToOutput = () => {
            if (!asked) {
                process.stderr.write(query);
                asked = true;
            }
        };

        rl.question(query, (answer) => {
            process.stderr.write('\n');
            rl.close();
            resolve(answer);
        });
    });
}

function ask(query: string): Promise<string> {
    return new Promise((resolve) => {
        const rl = createInterface({ input: process.stdin, output: process.stderr, terminal: true });

        rl.question(query, (answer) => {
            rl.close();
            resolve(answer);
        });
    });
}

// Created owner-only in one exclusive step and renamed into place, because a
// secret written at the umask default is world-readable until a chmod lands,
// stays that way if the chmod fails, and follows a symlink planted at the
// path.
function writeSecret(file: string, passphrase: string): void {
    const directory = path.dirname(file);
    const temporary = path.join(directory, `.passphrase.${process.pid}`);

    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });

    try {
        fs.writeFileSync(temporary, `${passphrase}\n`, { mode: 0o600, flag: 'wx' });
        fs.renameSync(temporary, file);
    }
    catch (error) {
        fs.rmSync(temporary, { force: true });
        throw error;
    }
}

// Creates a wallet when the store holds none. Unlike loadOrCreateWallet it
// hands nothing back, so it does not read the owned assets.
async function provisionWallet(): Promise<void> {
    try {
        await keymaster.listIds();
    }
    catch (error) {
        if (!(error instanceof WalletNotFoundError)) {
            throw error;
        }
        await keymaster.newWallet();
    }
}

// An empty store proves nothing either way, and is the first-run case: the
// passphrase is about to become the wallet's.
async function passphraseOpensWallet(): Promise<boolean> {
    try {
        // Opens the wallet without reading its owned assets.
        await keymaster.listIds();
        return true;
    }
    catch (error) {
        return error instanceof WalletNotFoundError;
    }
}

// Typing a passphrase for every command is the price of not exporting it, so
// a prompted one is offered a home the CLI reads back (#977).
// Owner-only, and on stderr so nothing here reaches a piped stdout.
async function offerToSave(file: string, passphrase: string): Promise<void> {
    const answer = await ask(`Save it to ${file} so you are not asked again? [y/N] `);

    if (!/^y(es)?$/i.test(answer.trim())) {
        return;
    }

    try {
        writeSecret(file, passphrase);
        console.error(`Saved to ${file}, readable only by you.`);
    }
    catch (error: any) {
        // Not fatal: the command can still run on what was typed.
        console.error(`Could not save to ${file}: ${error.message || error}`);
    }
}

// A handler that reports a failure has to fail the process too: without this
// `keymaster create-id alice && next` runs `next` after alice failed, and no
// script or CI step can tell. exitCode rather than exit(1), so stdout a
// partially-completed command already wrote still flushes.
// The outcome of a write the node was asked for. One it refused is a failure
// like any other: `keymaster revoke-did <id> && next` must not run `next`
// after a revocation that did not happen.
function reportWrite(ok: boolean, done: string = UPDATE_OK, refused: string = UPDATE_FAILED): void {
    if (ok) {
        console.log(done);
    }
    else {
        fail(refused);
    }
}

// The registry a grant was created on, for a command that did not have to name
// one. The grant exists whether or not the node can be asked.
async function grantRegistry(did: string): Promise<string> {
    try {
        const doc = await keymaster.resolveDID(did);
        return doc.didDocumentRegistration?.registry ?? 'an unknown registry';
    }
    catch {
        return 'an unknown registry';
    }
}

// The actions a comma-separated option names.
function splitActions(actions: string): string[] {
    return actions.split(',').map(action => action.trim()).filter(Boolean);
}

function fail(detail: unknown): void {
    console.error(detail);
    process.exitCode = 1;
}

// Advice on a command that worked. Stderr keeps it out of piped stdout, but
// failures are written there too, so which of the two a message is has to be
// said rather than inferred.
function notice(message: string): void {
    console.error(message);
}

// The names of the identities whose owned assets may be incomplete, or their
// DIDs where the wallet has no identity with that DID.
function incompleteNames(wallet: { ids?: Record<string, { did: string }> }, dids: string[]): string[] {
    const ids = Object.entries(wallet.ids ?? {});
    return dids.map(did => ids.find(([, id]) => id.did === did)?.[0] ?? did);
}

function warnIncomplete(wallet: { ids?: Record<string, { did: string }> }, dids: string[] | undefined): void {
    if (dids && dids.length > 0) {
        notice(`Warning: the owned assets of ${incompleteNames(wallet, dids).join(', ')} may be incomplete, because the controller index could not be read. Run fix-wallet to finish rebuilding them.`);
    }
}


program
    .version(pkg.version)
    .description('Keymaster CLI - Archon wallet management tool')
    .configureHelp({ sortSubcommands: true });

// Wallet commands
program
    .command('create-wallet')
    .description('Create a new wallet (or show existing wallet)')
    .action(async () => {
        try {
            const wallet = await keymaster.loadOrCreateWallet();
            console.log(JSON.stringify(wallet, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('new-wallet')
    .description('Create a new wallet')
    .action(async () => {
        try {
            await keymaster.newWallet("", true);
            const wallet = await keymaster.loadWallet();
            console.log(JSON.stringify(wallet, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('change-passphrase <new-passphrase>')
    .description('Re-encrypt wallet with a new passphrase')
    .action(async (newPassphrase) => {
        try {
            const ok = await keymaster.changePassphrase(newPassphrase);
            reportWrite(ok, UPDATE_OK, 'Failed');

            // The saved file holds what this command just replaced, and is
            // read before any prompt -- left alone it locks the wallet out.
            if (ok && fs.existsSync(SAVED_PASSPHRASE_FILE)) {
                writeSecret(SAVED_PASSPHRASE_FILE, newPassphrase);
                notice(`Updated ${SAVED_PASSPHRASE_FILE}.`);
            }
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('check-wallet')
    .description('Validate DIDs in wallet')
    .action(async () => {
        try {
            const check = await keymaster.checkWallet();
            const { checked, unresolved, deleted } = check;
            const elsewhere = check.ownedElsewhere ?? 0;
            const missing = check.ownedMissing ?? 0;

            if (unresolved === 0 && deleted === 0 && elsewhere === 0 && missing === 0 && !check.ownedUnchecked?.length) {
                console.log(`${checked} DIDs checked, no problems found`);
            }
            else {
                console.log(`${checked} DIDs checked, ${deleted} deactivated DIDs found, ${elsewhere} owned DIDs controlled by another DID, ${missing} owned DIDs missing from the wallet, ${unresolved} DIDs did not resolve`);
            }

            if (check.backupSize !== undefined) {
                console.log(`A wallet backup would be ${check.backupSize} of at most ${check.backupLimit} bytes`);
            }

            if (check.ownedUnchecked && check.ownedUnchecked.length > 0) {
                const wallet = await keymaster.loadWallet();
                notice(`Warning: owned DIDs missing from the wallet were not counted for ${incompleteNames(wallet, check.ownedUnchecked).join(', ')}, because the controller index could not be read`);
            }

            if (check.ownedIncomplete && check.ownedIncomplete.length > 0) {
                const wallet = await keymaster.loadWallet();
                warnIncomplete(wallet, check.ownedIncomplete);
            }
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('fix-wallet')
    .description('Remove deactivated DIDs from the wallet, and add owned assets from the controller index')
    .action(async () => {
        try {
            const fix = await keymaster.fixWallet();
            const { idsRemoved, ownedRemoved, heldRemoved, aliasesRemoved } = fix;
            const unresolved = fix.idsUnresolved + fix.ownedUnresolved + fix.heldUnresolved + fix.aliasesUnresolved;

            console.log(`${idsRemoved} IDs and ${ownedRemoved} owned DIDs and ${heldRemoved} held DIDs and ${aliasesRemoved} aliases were removed`);

            if (unresolved > 0) {
                console.log(`${fix.idsUnresolved} IDs and ${fix.ownedUnresolved} owned DIDs and ${fix.heldUnresolved} held DIDs and ${fix.aliasesUnresolved} aliases did not resolve and were kept`);
            }

            if (fix.idsKept && fix.idsKept.length > 0) {
                console.log(`Deactivated IDs kept because they hold Cashu or Lightning state: ${fix.idsKept.join(', ')}`);
            }

            if (fix.ownedAdded) {
                console.log(`${fix.ownedAdded} owned DIDs were added from the controller index`);
            }

            if (fix.ownedIncomplete && fix.ownedIncomplete.length > 0) {
                const wallet = await keymaster.loadWallet();
                warnIncomplete(wallet, fix.ownedIncomplete);
            }
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('import-wallet <recovery-phrase>')
    .description('Create new wallet from a recovery phrase')
    .action(async (recoveryPhrase) => {
        try {
            const wallet = await keymaster.newWallet(recoveryPhrase);
            console.log(JSON.stringify(wallet, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('show-wallet')
    .description('Show wallet')
    .action(async () => {
        try {
            const wallet = await keymaster.loadWallet();
            console.log(JSON.stringify(wallet, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('backup-wallet-file <file>')
    .description('Backup wallet to file')
    .action(async (file) => {
        try {
            const wallet = await keymaster.exportEncryptedWallet();
            fs.writeFileSync(file, JSON.stringify(wallet, null, 4));
            console.log(UPDATE_OK);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('restore-wallet-file <file>')
    .description('Restore wallet from backup file')
    .action(async (file) => {
        try {
            const contents = fs.readFileSync(file).toString();
            const wallet = JSON.parse(contents);
            const ok = await keymaster.saveWallet(wallet, true);
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('show-mnemonic')
    .description('Show recovery phrase for wallet')
    .action(async () => {
        try {
            const mnemonic = await keymaster.decryptMnemonic();
            console.log(mnemonic);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('backup-wallet-did')
    .description('Backup wallet to encrypted DID and seed bank')
    .action(async () => {
        try {
            const did = await keymaster.backupWallet();
            console.log(did);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('recover-wallet-did [did]')
    .description('Recover wallet from seed bank or encrypted DID')
    .action(async (did) => {
        try {
            const wallet = await keymaster.recoverWallet(did);
            console.log(JSON.stringify(wallet, null, 4));
            warnIncomplete(wallet, wallet.ownedIncomplete);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

// Identity commands
program
    .command('create-id <name>')
    .description('Create a new decentralized ID')
    .option('-r, --registry <registry>', 'registry to use')
    .action(async (name, options) => {
        try {
            const { registry } = options;
            // create-id is allowed to run before a wallet exists, so it is one
            // of the two commands that provision.
            await provisionWallet();
            const did = await keymaster.createId(name, { registry });
            console.log(did);
            // A wallet is created on demand, so any create-id may be the run
            // that made one.
            notice('Back up your wallet: keymaster show-mnemonic');
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('resolve-id')
    .description('Resolves the current ID')
    .action(async () => {
        try {
            const current = await keymaster.getCurrentId();
            if (!current) {
                fail('No current ID set');
                return;
            }
            const doc = await keymaster.resolveDID(current);
            console.log(JSON.stringify(doc, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('backup-id')
    .description('Backup the current ID to its registry')
    .action(async () => {
        try {
            const ok = await keymaster.backupId();
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('recover-id <did>')
    .description('Recovers the ID from the DID')
    .action(async (did) => {
        try {
            const response = await keymaster.recoverId(did);
            console.log(response);
            const wallet = await keymaster.loadWallet();
            warnIncomplete(wallet, wallet.ownedIncomplete);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('remove-id <name>')
    .description('Deletes named ID')
    .action(async (name) => {
        try {
            await keymaster.removeId(name);
            console.log(`ID ${name} removed`);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('rename-id <oldName> <newName>')
    .description('Renames the ID')
    .action(async (oldName, newName) => {
        try {
            const ok = await keymaster.renameId(oldName, newName);
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('list-ids')
    .description('List IDs and show current ID')
    .action(async () => {
        try {
            const current = await keymaster.getCurrentId();
            const ids = await keymaster.listIds();

            for (const id of ids) {
                if (id === current) {
                    console.log(id, ' <<< current');
                }
                else {
                    console.log(id);
                }
            }
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('list-registries')
    .description('List supported registries')
    .action(async () => {
        try {
            const registries = await keymaster.listRegistries();

            for (const registry of registries) {
                console.log(registry);
            }
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('use-id <name>')
    .description('Set the current ID')
    .action(async (name) => {
        try {
            await keymaster.setCurrentId(name);
            console.log(UPDATE_OK);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('rotate-keys')
    .description('Generates new set of keys for current ID')
    .action(async () => {
        try {
            const ok = await keymaster.rotateKeys();
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('publish-assertion-key')
    .description('Publish an Ed25519 assertion key (Multikey) so credentials this identity issues carry a proof other DID methods can verify')
    .option('-n, --name <name>', 'identity name (defaults to current)')
    .action(async (options) => {
        try {
            const ok = await keymaster.publishAssertionKey(options.name);
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('unpublish-assertion-key')
    .description('Remove the Ed25519 assertion key from the current identity')
    .option('-n, --name <name>', 'identity name (defaults to current)')
    .action(async (options) => {
        try {
            const ok = await keymaster.unpublishAssertionKey(options.name);
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

// DID commands
program
    .command('check-did <did>')
    .description('Inspect known DID document problems without changing it')
    .action(async (did) => {
        try {
            console.log(JSON.stringify(await keymaster.checkDID(did), null, 4));
        } catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('repair-did <did>')
    .description('Apply supported repairs to a DID document')
    .action(async (did) => {
        try {
            console.log(JSON.stringify(await keymaster.repairDID(did), null, 4));
        } catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('resolve-did <did> [confirm]')
    .description('Return document associated with DID')
    .action(async (did, confirm) => {
        try {
            const doc = await keymaster.resolveDID(did, { confirm: !!confirm });
            console.log(JSON.stringify(doc, null, 4));
        }
        catch (error: any) {
            fail(`cannot resolve ${did}`);
        }
    });

program
    .command('resolve-did-version <did> <version>')
    .description('Return specified version of document associated with DID')
    .action(async (did, version) => {
        try {
            const doc = await keymaster.resolveDID(did, { versionSequence: parseInt(version, 10) });
            console.log(JSON.stringify(doc, null, 4));
        }
        catch (error: any) {
            fail(`cannot resolve ${did}`);
        }
    });

program
    .command('revoke-did <did>')
    .description('Permanently revoke a DID')
    .action(async (did) => {
        try {
            const ok = await keymaster.revokeDID(did);
            reportWrite(ok);
        }
        catch (error: any) {
            fail(`cannot revoke ${did}`);
        }
    });

program
    .command('change-registry <id> <registry>')
    .description('Changes the registry for an existing DID')
    .action(async (id, registry) => {
        try {
            const ok = await keymaster.changeRegistry(id, registry);
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

// Encryption commands
program
    .command('encrypt-message <message> <did>')
    .description('Encrypt a message for a DID')
    .action(async (msg, did) => {
        try {
            const cipherDid = await keymaster.encryptMessage(msg, did);
            console.log(cipherDid);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('encrypt-file <file> <did>')
    .description('Encrypt a file for a DID')
    .action(async (file, did) => {
        try {
            const contents = fs.readFileSync(file).toString();
            const cipherDid = await keymaster.encryptMessage(contents, did);
            console.log(cipherDid);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('decrypt-did <did>')
    .description('Decrypt an encrypted message DID')
    .action(async (did) => {
        try {
            const plaintext = await keymaster.decryptMessage(did);
            console.log(plaintext);
        }
        catch (error: any) {
            fail(`cannot decrypt ${did}`);
        }
    });

program
    .command('decrypt-json <did>')
    .description('Decrypt an encrypted JSON DID')
    .action(async (did) => {
        try {
            const json = await keymaster.decryptJSON(did);
            console.log(JSON.stringify(json, null, 4));
        }
        catch (error: any) {
            fail(`cannot decrypt ${did}`);
        }
    });

// Signing commands
program
    .command('sign-file <file>')
    .description('Sign a JSON file')
    .action(async (file) => {
        try {
            const contents = fs.readFileSync(file).toString();
            const json = await keymaster.addProof(JSON.parse(contents));
            console.log(JSON.stringify(json, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('verify-file <file>')
    .description('Verify the proof in a JSON file')
    .action(async (file) => {
        try {
            const json = JSON.parse(fs.readFileSync(file).toString());
            const isValid = await keymaster.verifyProof(json);
            console.log(`proof in ${file}`, isValid ? 'is valid' : 'is NOT valid');
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

// Challenge commands
program
    .command('create-challenge [file]')
    .description('Create a challenge (optionally from a file)')
    .option('-a, --alias <alias>', 'DID alias')
    .action(async (file, options) => {
        try {
            const { alias } = options;
            const challenge = file ? JSON.parse(fs.readFileSync(file).toString()) : undefined;
            const did = await keymaster.createChallenge(challenge, { alias });
            console.log(did);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('create-challenge-cc <did>')
    .description('Create a challenge from a credential DID')
    .option('-a, --alias <alias>', 'DID alias')
    .action(async (credentialDID, options) => {
        try {
            const { alias } = options;
            const challenge = { credentials: [{ schema: credentialDID }] };
            const did = await keymaster.createChallenge(challenge, { alias });
            console.log(did);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('create-response <challenge>')
    .description('Create a response to a challenge')
    .action(async (challenge) => {
        try {
            const did = await keymaster.createResponse(challenge);
            console.log(did);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('verify-response <response>')
    .description('Decrypt and validate a response to a challenge')
    .option('-t, --version-time <time>', 'verify as of this RFC 3339 time, with offset')
    .option('-s, --version-sequence <version>', 'verify this response version (requires --version-time)')
    .action(async (response, options) => {
        try {
            const { versionTime, versionSequence } = options;
            const vp = await keymaster.verifyResponse(response, {
                versionTime,
                versionSequence: versionSequence === undefined ? undefined : Number(versionSequence),
            });
            console.log(JSON.stringify(vp, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

// Credential commands
program
    .command('bind-credential <schema> <subject>')
    .description('Create bound credential for a user')
    .action(async (schema, subject) => {
        try {
            const vc = await keymaster.bindCredential(subject, { schema });
            console.log(JSON.stringify(vc, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('issue-credential <file>')
    .description('Sign and encrypt a bound credential file')
    .option('-a, --alias <alias>', 'DID alias')
    .option('-r, --registry <registry>', 'registry to use')
    .action(async (file, options) => {
        try {
            const { alias, registry } = options;
            const vc = JSON.parse(fs.readFileSync(file).toString());
            const did = await keymaster.issueCredential(vc, { registry, alias });
            console.log(did);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('list-issued')
    .description('List issued credentials')
    .action(async () => {
        try {
            const response = await keymaster.listIssued();
            console.log(JSON.stringify(response, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('update-credential <did> <file>')
    .description('Update an issued credential')
    .action(async (did, file) => {
        try {
            const vc = JSON.parse(fs.readFileSync(file).toString());
            const ok = await keymaster.updateCredential(did, vc);
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('revoke-credential <did>')
    .description('Revokes a verifiable credential')
    .action(async (did) => {
        try {
            const ok = await keymaster.revokeCredential(did);
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('accept-credential <did>')
    .description('Save verifiable credential for current ID')
    .option('-a, --alias <alias>', 'DID alias')
    .action(async (did, options) => {
        const { alias } = options;
        try {
            const ok = await keymaster.acceptCredential(did);

            if (ok) {
                console.log(UPDATE_OK);

                // An alias that is given is added, an empty one too, so that
                // Keymaster refuses it and it is not passed over in silence.
                if (alias !== undefined) {
                    await keymaster.addAlias(alias, did);
                }
            }
            else {
                fail(UPDATE_FAILED);
            }
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('list-credentials')
    .description('List credentials by current ID')
    .action(async () => {
        try {
            const held = await keymaster.listCredentials();
            console.log(JSON.stringify(held, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('get-credential <did>')
    .description('Get credential by DID')
    .action(async (did) => {
        try {
            const credential = await keymaster.getCredential(did);
            console.log(JSON.stringify(credential, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('view-credential <did>')
    .description('Decrypt and display a credential in human-readable format')
    .action(async (did) => {
        try {
            const credential = await keymaster.getCredential(did);

            if (!credential) {
                fail('Credential not found');
                return;
            }

            console.log(`Credential: ${did}`);
            console.log(`Type:       ${credential.type.join(', ')}`);
            console.log(`Issuer:     ${credential.issuer}`);
            console.log(`Subject:    ${credential.credentialSubject?.id}`);
            console.log(`Valid from: ${credential.validFrom}`);

            if (credential.validUntil) {
                console.log(`Valid until: ${credential.validUntil}`);
            }

            if (credential.credentialSchema) {
                console.log(`Schema:     ${credential.credentialSchema.id}`);
            }

            const { id, ...claims } = credential.credentialSubject || {};
            if (Object.keys(claims).length) {
                console.log(`Claims:     ${JSON.stringify(claims, null, 4)}`);
            }

            const isValid = await keymaster.verifyProof(credential);
            console.log(`Proof:      ${isValid ? 'valid' : 'INVALID'}`);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('publish-credential <did>')
    .description('Publish the existence of a credential to the current user manifest')
    .action(async (did) => {
        try {
            const response = await keymaster.publishCredential(did, { reveal: false });
            console.log(JSON.stringify(response, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('reveal-credential <did>')
    .description('Reveal a credential to the current user manifest')
    .action(async (did) => {
        try {
            const response = await keymaster.publishCredential(did, { reveal: true });
            console.log(JSON.stringify(response, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('unpublish-credential <did>')
    .description('Remove a credential from the current user manifest')
    .action(async (did) => {
        try {
            const response = await keymaster.unpublishCredential(did);
            console.log(response);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

// Alias commands
program
    .command('add-alias <alias> <did>')
    .description('Add an alias for a DID')
    .action(async (alias, did) => {
        try {
            await keymaster.addAlias(alias, did);
            console.log(UPDATE_OK);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('get-alias <alias>')
    .description('Get DID assigned to alias')
    .action(async (alias) => {
        try {
            const did = await keymaster.getAlias(alias);
            console.log(did || `${alias} not found`);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('remove-alias <alias>')
    .description('Removes an alias for a DID')
    .action(async (alias) => {
        try {
            await keymaster.removeAlias(alias);
            console.log(UPDATE_OK);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('list-aliases')
    .description('List DID aliases')
    .action(async () => {
        try {
            const aliases = await keymaster.listAliases();

            if (aliases) {
                console.log(JSON.stringify(aliases, null, 4));
            }
            else {
                console.log("No aliases defined");
            }
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

// Address commands
program
    .command('list-addresses')
    .description('List wallet addresses')
    .action(async () => {
        try {
            const addresses = await keymaster.listAddresses();

            if (Object.keys(addresses).length) {
                console.log(JSON.stringify(addresses, null, 4));
            }
            else {
                console.log('No addresses defined');
            }
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('get-address <domain>')
    .description('Get the current address for a domain')
    .action(async (domain) => {
        try {
            const address = await keymaster.getAddress(domain);

            if (address) {
                console.log(JSON.stringify(address, null, 4));
            }
            else {
                console.log(`${domain} not found`);
            }
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('import-address <domain>')
    .description('Import any existing address for the current ID from a domain')
    .action(async (domain) => {
        try {
            const addresses = await keymaster.importAddress(domain);

            if (Object.keys(addresses).length) {
                console.log(JSON.stringify(addresses, null, 4));
            }
            else {
                console.log('No addresses imported');
            }
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('check-address <address>')
    .description('Check whether an address is available')
    .action(async (address) => {
        try {
            const result = await keymaster.checkAddress(address);

            if (result.status === 'available') {
                console.log(`${result.address} is available`);
            }
            else if (result.status === 'claimed') {
                console.log(`${result.address} is claimed by ${result.did}`);
            }
            else if (result.status === 'unsupported') {
                console.log(`${result.address} domain does not appear to support names`);
            }
            else {
                console.log(`${result.address} domain is unreachable`);
            }
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('add-address <address>')
    .description('Claim an address for the current ID')
    .action(async (address) => {
        try {
            await keymaster.addAddress(address);
            console.log(UPDATE_OK);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('remove-address <address>')
    .description('Remove an address for the current ID')
    .action(async (address) => {
        try {
            await keymaster.removeAddress(address);
            console.log(UPDATE_OK);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('publish-address [address] [id]')
    .description('Publish a stored address for a DID')
    .action(async (address, id) => {
        try {
            await keymaster.publishAddress(address, id);
            console.log(UPDATE_OK);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('unpublish-address [id]')
    .description('Remove the published address from a DID')
    .action(async (id) => {
        try {
            await keymaster.unpublishAddress(id);
            console.log(UPDATE_OK);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

// Nostr commands
program
    .command('add-nostr [id]')
    .description('Derive and add nostr keys to an agent DID')
    .action(async (id) => {
        try {
            const nostr = await keymaster.addNostr(id);
            console.log(JSON.stringify(nostr, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('import-nostr <nsec> [id]')
    .description('Import nostr keys for an agent DID from an nsec private key')
    .action(async (nsec, id) => {
        try {
            const nostr = await keymaster.importNostr(nsec, id);
            console.log(JSON.stringify(nostr, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('remove-nostr [id]')
    .description('Remove nostr keys from an agent DID')
    .action(async (id) => {
        try {
            await keymaster.removeNostr(id);
            console.log(UPDATE_OK);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

// Lightning commands
program
    .command('add-lightning [id]')
    .description('Create a Lightning wallet for a DID')
    .action(async (id) => {
        try {
            const config = await keymaster.addLightning(id);
            // adminKey spends: lightning-pay, lightning-zap and
            // lightning-payments pass it. invoiceKey cannot -- it creates
            // invoices and reads balance and payment status. addLightning has
            // already persisted both to the wallet, so the summary reports the
            // wallet id and leaves the credentials out of stdout.
            console.log(`Lightning wallet created (id ${config.walletId}).`);
            console.log('Keys are stored in your wallet. The admin key can spend from it.');
            console.log('Show them with: show-wallet');
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('remove-lightning [id]')
    .description('Remove Lightning wallet from a DID')
    .option('--force', 'discard every wallet the DID holds, even if funds would be lost or the node cannot be reached')
    .action(async (id, options) => {
        try {
            await keymaster.removeLightning(id, options.force);
            console.log(UPDATE_OK);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('lightning-balance [id]')
    .description('Check Lightning wallet balance')
    .action(async (id) => {
        try {
            const balance = await keymaster.getLightningBalance(id);
            console.log(`${balance.balance} sats`);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('lightning-decode <bolt11>')
    .description('Decode a Lightning BOLT11 invoice')
    .action(async (bolt11) => {
        try {
            const info = await keymaster.decodeLightningInvoice(bolt11);
            console.log(JSON.stringify(info, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('lightning-invoice <amount> <memo> [id]')
    .description('Create a Lightning invoice to receive sats')
    .action(async (amount, memo, id) => {
        try {
            const invoice = await keymaster.createLightningInvoice(parseInt(amount), memo, id);
            console.log(JSON.stringify(invoice, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('lightning-pay <bolt11> [id]')
    .description('Pay a Lightning invoice')
    .action(async (bolt11, id) => {
        try {
            const payment = await keymaster.payLightningInvoice(bolt11, id);
            console.log(JSON.stringify(payment, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('lightning-check <paymentHash> [id]')
    .description('Check status of a Lightning payment')
    .action(async (paymentHash, id) => {
        try {
            const status = await keymaster.checkLightningPayment(paymentHash, id);
            console.log(JSON.stringify(status, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('publish-lightning [id]')
    .description('Publish Lightning service endpoint for a DID')
    .action(async (id) => {
        try {
            await keymaster.publishLightning(id);
            console.log(UPDATE_OK);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('unpublish-lightning [id]')
    .description('Remove Lightning service endpoint from a DID')
    .action(async (id) => {
        try {
            await keymaster.unpublishLightning(id);
            console.log(UPDATE_OK);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('lightning-zap <recipient> <amount> [memo]')
    .description('Send sats via Lightning (DID, alias, or Lightning Address)')
    .action(async (recipient, amount, memo) => {
        try {
            const result = await keymaster.zapLightning(recipient, parseInt(amount), memo);
            let status = await keymaster.checkLightningPayment(result.paymentHash);

            for (let attempt = 1; attempt < LIGHTNING_ZAP_STATUS_CHECKS && !status.paid; attempt++) {
                await sleep(LIGHTNING_ZAP_STATUS_DELAY_MS);
                status = await keymaster.checkLightningPayment(result.paymentHash);
            }

            console.log(JSON.stringify({
                ...result,
                paid: status.paid,
                status: status.status,
                preimage: status.preimage,
            }, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('lightning-payments [id]')
    .description('Show Lightning payment history')
    .action(async (id) => {
        try {
            const payments = await keymaster.getLightningPayments(id);
            if (payments.length === 0) {
                console.log('No payments found.');
                return;
            }
            for (const p of payments) {
                const d = p.time ? new Date(p.time) : null;
                const date = d ? `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}` : '—';
                const fee = p.fee > 0 ? ` (fee: ${p.fee})` : '';
                const memo = p.memo ? ` "${p.memo}"` : '';
                const status = p.pending ? ' [pending]' : '';
                console.log(`${date}  ${p.amount} sats${fee}${memo}${status}`);
            }
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

// Cashu commands
program
    .command('add-cashu [id]')
    .description("Enable Cashu on the node's mint")
    .action(async (id) => {
        try {
            const info = await keymaster.addCashu(id);
            console.log(`Cashu mint: ${info.url}`);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('remove-cashu [id]')
    .description('Remove every Cashu mint from a DID')
    .option('--force', 'remove even if ecash or open operations would be lost')
    .action(async (id, options) => {
        try {
            await keymaster.removeCashu(options.force, id);
            console.log(UPDATE_OK);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('add-cashu-mint <url> [id]')
    .description('Add an outside Cashu mint to a DID')
    .action(async (url, id) => {
        try {
            const info = await keymaster.addCashuMint(url, id);
            console.log(`Cashu mint: ${info.url}`);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('remove-cashu-mint <url> [id]')
    .description('Remove one Cashu mint from a DID')
    .option('--force', 'remove even if ecash or open operations would be lost')
    .action(async (url, id, options) => {
        try {
            await keymaster.removeCashuMint(url, options.force, id);
            console.log(UPDATE_OK);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('list-cashu-mints [id]')
    .description("List a DID's Cashu mints")
    .action(async (id) => {
        try {
            console.log(JSON.stringify(await keymaster.listCashuMints(id), null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('cashu-balance [id]')
    .description('Show spendable, in-flight and outstanding ecash')
    .option('-m, --mint <url>', 'mint to use')
    .action(async (id, options) => {
        try {
            console.log(JSON.stringify(await keymaster.getCashuBalance(options.mint, id), null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('cashu-mint <amount> [id]')
    .description('Get a mint quote for ecash, or with --pay also pay and claim it')
    .option('--pay', "pay the quote from the DID's Lightning wallet and claim the ecash")
    .option('-m, --mint <url>', 'mint to use')
    .action(async (amount, id, options) => {
        try {
            const sats = parseSats(amount);
            if (!options.pay) {
                console.log(JSON.stringify(await keymaster.createCashuMintQuote(sats, options.mint, id), null, 4));
                return;
            }

            const owner = await pinnedIdentity(id);
            const quote = await keymaster.createCashuMintQuote(sats, options.mint, owner);
            // Named before paying, so cashu-claim can finish whatever fails below.
            note(`Paying Cashu quote ${quote.quote}`);
            await keymaster.payLightningInvoice(quote.request, owner);
            const result = await claimPaidCashuQuote(quote.quote, options.mint, owner);
            await printCashuResult(result, result.mint, owner);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('cashu-claim <quoteId> [id]')
    .description('Mint the ecash of a paid quote')
    .option('-m, --mint <url>', 'mint to use')
    .action(async (quoteId, id, options) => {
        try {
            const result = await keymaster.claimCashuMintQuote(quoteId, options.mint, id);
            await printCashuResult(result, result.mint, id);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('cashu-quotes [id]')
    .description('List open Cashu mint and melt quotes')
    .option('-m, --mint <url>', 'mint to use')
    .action(async (id, options) => {
        try {
            console.log(JSON.stringify(await keymaster.listCashuQuotes(options.mint, id), null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('cashu-melt <bolt11> [id]')
    .description('Pay a Lightning invoice from ecash')
    .option('-m, --mint <url>', 'mint to use')
    .action(async (bolt11, id, options) => {
        try {
            const result = await keymaster.meltCashu(bolt11, options.mint, id);
            await printCashuResult(result, options.mint, id);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('cashu-send <amount> [id]')
    .description('Create a Cashu token and print it')
    .option('-m, --mint <url>', 'mint to use')
    .action(async (amount, id, options) => {
        try {
            const result = await keymaster.sendCashu(parseSats(amount), options.mint, id);
            // The token alone on stdout, so it can be piped.
            console.log(result.token);
            note(`Sent ${result.amount} sats, fee ${result.fee}, operation ${result.operationId}`);
            const balance = await readCashuBalance(options.mint, id);
            if (balance) {
                note(`Balance: ${balance.spendable} sats spendable`);
            }
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('cashu-receive <token> [id]')
    .description('Redeem a Cashu token at its mint')
    .action(async (token, id) => {
        try {
            const result = await keymaster.receiveCashu(token, id);
            await printCashuResult(result, result.mint, id);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('cashu-check [id]')
    .description('Settle open Cashu operations and drop spent proofs')
    .option('-m, --mint <url>', 'mint to use')
    .action(async (id, options) => {
        try {
            const result = await keymaster.checkCashu(options.mint, id);
            await printCashuResult(result, options.mint, id);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('cashu-restore [id]')
    .description('Recover ecash from the wallet seed')
    .option('-m, --mint <url>', 'mint to use')
    .action(async (id, options) => {
        try {
            const result = await keymaster.restoreCashu(options.mint, id);
            await printCashuResult(result, options.mint, id);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('cashu-sends [id]')
    .description('List sent Cashu tokens not yet settled')
    .option('-m, --mint <url>', 'mint to use')
    .action(async (id, options) => {
        try {
            console.log(JSON.stringify(await keymaster.listCashuSends(options.mint, id), null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('cashu-reclaim <operationId> [id]')
    .description('Take back a sent Cashu token not yet redeemed')
    .action(async (operationId, id) => {
        try {
            const result = await keymaster.reclaimCashu(operationId, id);
            await printCashuResult(result, result.mint, id);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('cashu-decode-request <request> [id]')
    .description('Show what a Cashu payment request asks for')
    .action(async (request, id) => {
        try {
            console.log(JSON.stringify(await keymaster.decodeCashuRequest(request, id), null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('cashu-pay-request <request> [id]')
    .description('Pay a Cashu payment request and print the token')
    .option('--max <sats>', 'refuse a request asking for more than this')
    .action(async (request, id, options) => {
        try {
            const result = await keymaster.payCashuRequest(request, {
                max: options.max === undefined ? undefined : parseSats(options.max),
                name: id,
            });
            // The token alone on stdout, so it can be piped.
            console.log(result.token);
            note(`Paid ${result.amount} sats from ${result.mint}, fee ${result.fee}, operation ${result.operationId}`);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('cashu-send-to <recipient> <amount> [memo] [id]')
    .description('Send ecash locked to a DID, over DIDComm')
    .option('--locktime <duration>', 'when the sender can reclaim it: seconds, or 30m, 12h, 7d (default 3d)')
    .option('-m, --mint <url>', 'mint to use')
    .action(async (recipient, amount, memo, id, options) => {
        try {
            const result = await keymaster.sendCashuTo(recipient, parseSats(amount), {
                memo,
                locktime: options.locktime === undefined ? undefined : parseDuration(options.locktime),
                mint: options.mint,
                name: id,
            });
            if (!result.delivered) {
                note(`Not delivered yet (${result.error}); cashu-check sends it again`);
            }
            await printCashuResult(result, result.mint, id);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('cashu-messages [id]')
    .description('List token messages waiting in the DIDComm inbox')
    .action(async (id) => {
        try {
            console.log(JSON.stringify(await keymaster.listCashuMessages(id), null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('cashu-accept [id]')
    .description('Redeem the token messages in the DIDComm inbox')
    .action(async (id) => {
        try {
            const result = await keymaster.receiveCashuMessages(id);
            await printCashuResult(result, undefined, id);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

// Group commands
program
    .command('create-group <groupName>')
    .description('Create a new group')
    .option('-a, --alias <alias>', 'DID alias')
    .option('-r, --registry <registry>', 'registry to use')
    .action(async (groupName, options) => {
        try {
            const { alias, registry } = options;
            const did = await keymaster.createGroup(groupName, { alias, registry });
            console.log(did);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('list-groups')
    .description('List groups owned by current ID')
    .action(async () => {
        try {
            const groups = await keymaster.listGroups();
            console.log(JSON.stringify(groups, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('get-group <did>')
    .description('Get group by DID')
    .action(async (did) => {
        try {
            const group = await keymaster.getGroup(did);
            console.log(JSON.stringify(group, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('add-group-member <group> <member>')
    .description('Add a member to a group')
    .action(async (group, member) => {
        try {
            const response = await keymaster.addGroupMember(group, member);
            console.log(response);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('remove-group-member <group> <member>')
    .description('Remove a member from a group')
    .action(async (group, member) => {
        try {
            const response = await keymaster.removeGroupMember(group, member);
            console.log(response);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('test-group <group> [member]')
    .description('Determine if a member is in a group')
    .action(async (group, member) => {
        try {
            const response = await keymaster.testGroup(group, member);
            console.log(response);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

// Schema commands
program
    .command('create-schema <file>')
    .description('Create a schema from a file')
    .option('-a, --alias <alias>', 'DID alias')
    .option('-r, --registry <registry>', 'registry to use')
    .action(async (file, options) => {
        try {
            const { alias, registry } = options;
            const schema = JSON.parse(fs.readFileSync(file).toString());
            const did = await keymaster.createSchema(schema, { alias, registry });
            console.log(did);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('list-schemas')
    .description('List schemas owned by current ID')
    .action(async () => {
        try {
            const schemas = await keymaster.listSchemas();
            console.log(JSON.stringify(schemas, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('get-schema <did>')
    .description('Get schema by DID')
    .action(async (did) => {
        try {
            const schema = await keymaster.getSchema(did);
            console.log(JSON.stringify(schema, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('create-schema-template <schema>')
    .description('Create a template from a schema')
    .action(async (schema) => {
        try {
            const template = await keymaster.createTemplate(schema);
            console.log(JSON.stringify(template, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

// Asset commands
program
    .command('create-asset')
    .description('Create an empty asset')
    .option('-a, --alias <alias>', 'DID alias')
    .option('-r, --registry <registry>', 'registry to use')
    .action(async (options) => {
        try {
            const { alias, registry } = options;
            const did = await keymaster.createAsset({}, { alias, registry });
            console.log(did);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('create-asset-json <file>')
    .description('Create an asset from a JSON file')
    .option('-a, --alias <alias>', 'DID alias')
    .option('-r, --registry <registry>', 'registry to use')
    .action(async (file, options) => {
        try {
            const { alias, registry } = options;
            const data = JSON.parse(fs.readFileSync(file).toString());
            const did = await keymaster.createAsset(data, { alias, registry });
            console.log(did);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('create-asset-image <file>')
    .description('Create an asset from an image file')
    .option('-a, --alias <alias>', 'DID alias')
    .option('-r, --registry <registry>', 'registry to use')
    .action(async (file, options) => {
        try {
            const { alias, registry } = options;
            const data = fs.readFileSync(file);
            const filename = path.basename(file);
            const did = await keymaster.createImage(data, { filename, alias, registry });
            console.log(did);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('create-asset-file <file>')
    .description('Create an asset from a file')
    .option('-a, --alias <alias>', 'DID alias')
    .option('-r, --registry <registry>', 'registry to use')
    .action(async (file, options) => {
        try {
            const { alias, registry } = options;
            const filename = path.basename(file);
            const bytes = fs.statSync(file).size;
            const stream = fs.createReadStream(file);
            const did = await keymaster.createFileStream(stream, { filename, alias, registry, bytes });
            console.log(did);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('get-asset <id>')
    .description('Get asset by name or DID')
    .action(async (id) => {
        try {
            const asset = await keymaster.resolveAsset(id);
            console.log(JSON.stringify(asset, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('get-asset-json <id> <file>')
    .description('Save a JSON asset to a file')
    .action(async (id, file) => {
        try {
            const asset = await keymaster.resolveAsset(id);
            fs.writeFileSync(file, JSON.stringify(asset, null, 4));
            console.log(`Data written to ${file}`);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('get-asset-image <id> [file]')
    .description('Save an image asset to a file')
    .action(async (id, file) => {
        try {
            const imageAsset = await keymaster.getImage(id);
            if (!imageAsset || !imageAsset.file.data) {
                fail('Image not found');
                return;
            }
            const outputFile = file || imageAsset.file.filename;
            fs.writeFileSync(outputFile, imageAsset.file.data);
            console.log(`Data written to ${outputFile}`);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('get-asset-file <id> [file]')
    .description('Save a file asset to a file')
    .action(async (id, file) => {
        try {
            const fileAsset = await keymaster.getFile(id);
            if (!fileAsset || !fileAsset.data) {
                fail('File not found');
                return;
            }
            const outputFile = file || fileAsset.filename;
            fs.writeFileSync(outputFile, fileAsset.data);
            console.log(`Data written to ${outputFile}`);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('update-asset-json <id> <file>')
    .description('Update an asset from a JSON file')
    .action(async (id, file) => {
        try {
            const data = JSON.parse(fs.readFileSync(file).toString());
            const ok = await keymaster.mergeData(id, data);
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('update-asset-image <id> <file>')
    .description('Update an asset from an image file')
    .action(async (id, file) => {
        try {
            const data = fs.readFileSync(file);
            const filename = path.basename(file);
            const ok = await keymaster.updateImage(id, data, { filename });
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('update-asset-file <id> <file>')
    .description('Update an asset from a file')
    .action(async (id, file) => {
        try {
            const filename = path.basename(file);
            const bytes = fs.statSync(file).size;
            const stream = fs.createReadStream(file);
            const ok = await keymaster.updateFileStream(id, stream, { filename, bytes });
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('transfer-asset <id> <controller>')
    .description('Transfer asset to a new controller')
    .action(async (id, controller) => {
        try {
            const ok = await keymaster.transferAsset(id, controller);
            reportWrite(ok);
        } catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('clone-asset <id>')
    .description('Clone an asset')
    .option('-a, --alias <alias>', 'DID alias')
    .option('-r, --registry <registry>', 'registry to use')
    .action(async (id, options) => {
        try {
            const { alias, registry } = options;
            const did = await keymaster.cloneAsset(id, { alias, registry });
            console.log(did);
        } catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('get-property <id> <key>')
    .description('Get a property value from a DID')
    .action(async (id, key) => {
        try {
            const doc = await keymaster.resolveDID(id);
            const data = doc.didDocumentData as Record<string, unknown> || {};
            const value = data[key];

            if (value !== undefined) {
                console.log(JSON.stringify(value, null, 4));
            }
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('set-property <id> <key> [value]')
    .description('Assign a key-value pair to a DID')
    .action(async (id, key, value) => {
        try {
            let parsed: unknown = null;

            if (value) {
                try {
                    parsed = JSON.parse(value);
                }
                catch {
                    parsed = value;
                }
            }

            const ok = await keymaster.mergeData(id, { [key]: parsed });
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('list-assets')
    .description('List assets owned by current ID')
    .action(async () => {
        try {
            const assets = await keymaster.listAssets();
            console.log(JSON.stringify(assets, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('create-grant <request>')
    .description('Create the grant a client app asks for with a grant request')
    .option('-a, --alias <alias>', 'DID alias')
    .option('-r, --registry <registry>', 'registry to use, one the request lists (default: the first it lists that the node supports)')
    .option('--actions <actions>', 'comma-separated actions, from those the request lists (default: all of them)')
    .option('--expires <instant>', 'when the grant expires, such as 2027-01-31T00:00:00Z (default: what the request asks for)')
    .option('--no-expiry', 'make a grant with no expiry')
    .action(async (request, options) => {
        try {
            const { alias, registry, actions, expires, expiry } = options;

            if (expires !== undefined && !expiry) {
                fail('--expires and --no-expiry cannot be used together');
                return;
            }

            const did = await keymaster.createGrant(request, {
                alias,
                registry,
                actions: actions === undefined ? undefined : splitActions(actions),
                expiresAt: expiry ? expires : null,
            });
            console.log(did);
            note(`Created on ${await grantRegistry(did)}`);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('list-grants')
    .description('List grants made by current ID')
    .action(async () => {
        try {
            const grants = await keymaster.listGrants();
            console.log(JSON.stringify(grants, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('update-grant <id>')
    .description('Change the actions or expiry of a grant')
    .option('--actions <actions>', 'comma-separated actions the grant permits')
    .option('--all-actions', 'remove the list of actions')
    .option('--expires <instant>', 'when the grant expires, such as 2027-01-31T00:00:00Z')
    .option('--no-expiry', 'remove the expiry')
    .action(async (id, options) => {
        try {
            const { actions, allActions, expires, expiry } = options;

            if (actions !== undefined && allActions) {
                fail('--actions and --all-actions cannot be used together');
                return;
            }
            if (expires !== undefined && !expiry) {
                fail('--expires and --no-expiry cannot be used together');
                return;
            }

            const changes = {
                ...(allActions ? { actions: null } : actions === undefined ? {} : { actions: splitActions(actions) }),
                ...(!expiry ? { expiresAt: null } : expires === undefined ? {} : { expiresAt: expires }),
            };
            const ok = await keymaster.updateGrant(id, changes);
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('revoke-grant <id>')
    .description('Revoke a grant')
    .action(async (id) => {
        try {
            const ok = await keymaster.revokeGrant(id);
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('publish-site <url>')
    .description("State the current ID's site, the https address where it can be found, on its DID document")
    .action(async (url) => {
        try {
            const ok = await keymaster.publishSite(url);
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('unpublish-site')
    .description("Remove the current ID's site from its DID document")
    .action(async () => {
        try {
            const ok = await keymaster.unpublishSite();
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

// Memeplex commands
program
    .command('memeplex-request-grant <name>')
    .description('Ask a user for a Memeplex grant to the current ID, with a link a wallet opens')
    .option('--registries <registries>', 'comma-separated registries the client can publish on (default: the permitted registries the node supports)')
    .option('--actions <actions>', 'comma-separated actions to ask for, such as memeplex:post (default: every core kind)')
    .option('--identity <identity>', 'act as this identity of the wallet, by name or DID (default: the current ID)')
    .action(async (name, options) => {
        try {
            const { registries, actions, identity } = options;
            const made = await keymaster.memeplexRequestGrant(name, {
                identity,
                registries: registries === undefined ? undefined : splitActions(registries),
                actions: actions === undefined ? undefined : splitActions(actions),
            });
            console.log(JSON.stringify(made, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('memeplex-publish <file>')
    .description('Publish a Memeplex object from a JSON file of its fields')
    .option('--grant <grant>', 'publish under this grant to the current ID, for the grant\'s user')
    .option('-r, --registry <registry>', 'publish under the current ID\'s own key on this registry, such as BTC:mainnet')
    .option('--body <file>', 'a Markdown file for a post or paper, or the JSON document of a feed or collection, to store on the node as its body')
    .option('--pdf <file>', 'a paper\'s PDF, to store on the node as its pdf')
    .option('--source <file>', 'a paper\'s source, LaTeX or a gzip archive, to store on the node as its source')
    .option('--identity <identity>', 'act as this identity of the wallet, by name or DID (default: the current ID)')
    .action(async (file, options) => {
        try {
            const { grant, registry, body, pdf, source, identity } = options;
            const object = JSON.parse(fs.readFileSync(file).toString());
            const did = await keymaster.memeplexPublish(object, {
                identity,
                grant,
                registry,
                body: body === undefined ? undefined : fs.readFileSync(body).toString(),
                pdf: pdf === undefined ? undefined : fs.readFileSync(pdf).toString('base64'),
                source: source === undefined ? undefined : fs.readFileSync(source).toString('base64'),
            });
            console.log(did);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('memeplex-edit <id> <file>')
    .description('Replace a Memeplex object the current ID holds with the fields in a JSON file')
    .option('--body <file>', 'a Markdown file for a post or paper, or the JSON document of a feed or collection, to store on the node as its body')
    .option('--pdf <file>', 'a paper\'s PDF, to store on the node as its pdf')
    .option('--source <file>', 'a paper\'s source, LaTeX or a gzip archive, to store on the node as its source')
    .option('--identity <identity>', 'act as this identity of the wallet, by name or DID (default: the current ID)')
    .action(async (id, file, options) => {
        try {
            const { body, pdf, source, identity } = options;
            const object = JSON.parse(fs.readFileSync(file).toString());
            const ok = await keymaster.memeplexEdit(id, object, {
                identity,
                body: body === undefined ? undefined : fs.readFileSync(body).toString(),
                pdf: pdf === undefined ? undefined : fs.readFileSync(pdf).toString('base64'),
                source: source === undefined ? undefined : fs.readFileSync(source).toString('base64'),
            });
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('memeplex-withdraw <id>')
    .description('Withdraw a Memeplex object the current ID holds')
    .option('--identity <identity>', 'act as this identity of the wallet, by name or DID (default: the current ID)')
    .action(async (id, options) => {
        try {
            const ok = await keymaster.memeplexWithdraw(id, { identity: options.identity });
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('memeplex-hand-over <id> [grant]')
    .description('Hand a Memeplex object the current ID holds to its author, or to the client of a grant from its author')
    .option('--identity <identity>', 'act as this identity of the wallet, by name or DID (default: the current ID)')
    .action(async (id, grant, options) => {
        try {
            const ok = await keymaster.memeplexHandOver(id, grant, { identity: options.identity });
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('memeplex-continue <id> [file]')
    .description('Continue a Memeplex publication the current ID does not hold, with a new object; continue its head, which memeplex-status reports')
    .option('--grant <grant>', 'publish the continuation under this grant to the current ID from the author (default: the current ID\'s own key, as the author)')
    .option('--version-id <versionId>', 'the version to continue (default: the latest that is not a deletion)')
    .option('--body <file>', 'a Markdown file for a post or paper, or the JSON document of a feed or collection, to store on the node as its body')
    .option('--pdf <file>', 'a paper\'s PDF, to store on the node as its pdf')
    .option('--source <file>', 'a paper\'s source, LaTeX or a gzip archive, to store on the node as its source')
    .option('--identity <identity>', 'act as this identity of the wallet, by name or DID (default: the current ID)')
    .action(async (id, file, options) => {
        try {
            const { grant, versionId, body, pdf, source, identity } = options;
            const did = await keymaster.memeplexContinue(id, {
                identity,
                grant,
                versionId,
                changes: file === undefined ? undefined : JSON.parse(fs.readFileSync(file).toString()),
                body: body === undefined ? undefined : fs.readFileSync(body).toString(),
                pdf: pdf === undefined ? undefined : fs.readFileSync(pdf).toString('base64'),
                source: source === undefined ? undefined : fs.readFileSync(source).toString('base64'),
            });
            console.log(did);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('memeplex-status <id>')
    .description('Show what the node\'s Memeplex indexer reports for an object')
    .action(async (id) => {
        try {
            const publication = await keymaster.memeplexStatus(id);
            console.log(JSON.stringify(publication, null, 4));
            if (!publication) {
                note(`The node's Memeplex indexer has no attributed publication of ${id}`);
            }
            else if (publication.continuation) {
                note(`${id} continues another object and is not part of its publication: ${publication.continuation}`);
            }
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

// Poll commands
program
    .command('create-poll-template')
    .description('Create a poll template')
    .action(async () => {
        try {
            const template = await keymaster.pollTemplate();
            console.log(JSON.stringify(template, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('create-poll <file>')
    .description('Create a poll')
    .option('-a, --alias <alias>', 'DID alias')
    .option('-r, --registry <registry>', 'registry to use')
    .action(async (file, options) => {
        try {
            const { alias, registry } = options;
            const config = JSON.parse(fs.readFileSync(file).toString());
            const did = await keymaster.createPoll(config, { alias, registry });
            console.log(did);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('add-poll-voter <poll> <member>')
    .description('Add a voter to the poll')
    .action(async (poll, member) => {
        try {
            const ok = await keymaster.addPollVoter(poll, member);
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('remove-poll-voter <poll> <member>')
    .description('Remove a voter from the poll')
    .action(async (poll, member) => {
        try {
            const ok = await keymaster.removePollVoter(poll, member);
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('list-poll-voters <poll>')
    .description('List eligible voters in the poll')
    .action(async (poll) => {
        try {
            const members = await keymaster.listPollVoters(poll);
            console.log(JSON.stringify(members, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('view-poll <poll>')
    .description('View poll details')
    .action(async (poll) => {
        try {
            const response = await keymaster.viewPoll(poll);
            console.log(JSON.stringify(response, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('vote-poll <poll> <vote>')
    .description('Vote in a poll (0 to spoil)')
    .action(async (poll, vote) => {
        try {
            const did = await keymaster.votePoll(poll, parseInt(vote));
            console.log(did);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('send-poll <poll>')
    .description('Send a poll notice to all voters')
    .action(async (poll) => {
        try {
            const did = await keymaster.sendPoll(poll);
            console.log(did);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('send-ballot <ballot> <poll>')
    .description('Send a ballot to the poll owner')
    .action(async (ballot, poll) => {
        try {
            const did = await keymaster.sendBallot(ballot, poll);
            console.log(did);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('view-ballot <ballot>')
    .description('View ballot details')
    .action(async (ballot) => {
        try {
            const result = await keymaster.viewBallot(ballot);
            console.log(JSON.stringify(result, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('update-poll <ballot>')
    .description('Add a ballot to the poll')
    .action(async (ballot) => {
        try {
            const ok = await keymaster.updatePoll(ballot);
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('publish-poll <poll>')
    .description('Publish results to poll, hiding ballots')
    .action(async (poll) => {
        try {
            const ok = await keymaster.publishPoll(poll);
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('reveal-poll <poll>')
    .description('Publish results to poll, revealing ballots')
    .action(async (poll) => {
        try {
            const ok = await keymaster.publishPoll(poll, { reveal: true });
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('unpublish-poll <poll>')
    .description('Remove results from poll')
    .action(async (poll) => {
        try {
            const ok = await keymaster.unpublishPoll(poll);
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

// Vault commands
program
    .command('create-vault')
    .description('Create a vault')
    .option('-a, --alias <alias>', 'DID alias')
    .option('-r, --registry <registry>', 'registry to use')
    .option('-s, --secretMembers', 'keep member list secret from each other')
    .action(async (options) => {
        try {
            const did = await keymaster.createVault(options);
            console.log(did);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('list-vault-items <id>')
    .description('List items in the vault')
    .action(async (id) => {
        try {
            const items = await keymaster.listVaultItems(id);
            console.log(JSON.stringify(items, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('add-vault-member <id> <member>')
    .description('Add a member to a vault')
    .action(async (id, member) => {
        try {
            const ok = await keymaster.addVaultMember(id, member);
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('remove-vault-member <id> <member>')
    .description('Remove a member from a vault; they can still read items added later until rotate-vault-key')
    .action(async (id, member) => {
        try {
            const ok = await keymaster.removeVaultMember(id, member);
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('rotate-vault-key <id>')
    .description('Give a vault a new key that removed members do not have')
    .action(async (id) => {
        try {
            const ok = await keymaster.rotateVaultKey(id);
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('list-vault-members <id>')
    .description('List members of a vault')
    .action(async (id) => {
        try {
            const members = await keymaster.listVaultMembers(id);
            console.log(JSON.stringify(members, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('add-vault-item <id> <file>')
    .description('Add an item (file) to a vault')
    .action(async (id, file) => {
        try {
            const data = fs.readFileSync(file);
            const name = path.basename(file);
            const ok = await keymaster.addVaultItem(id, name, data);
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('remove-vault-item <id> <item>')
    .description('Remove an item from a vault')
    .action(async (id, item) => {
        try {
            const ok = await keymaster.removeVaultItem(id, item);
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('get-vault-item <id> <item> <file>')
    .description('Save an item from a vault to a file')
    .action(async (id, item, file) => {
        try {
            const data = await keymaster.getVaultItem(id, item);
            if (data) {
                fs.writeFileSync(file, data);
                console.log(`Data written to ${file}`);
            } else {
                fail(`Item ${item} not found in vault`);
            }
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

// Dmail commands
program
    .command('create-dmail <file>')
    .description('Create a new dmail from a JSON file')
    .option('-a, --alias <alias>', 'DID alias')
    .option('-r, --registry <registry>', 'registry to use')
    .action(async (file, options) => {
        try {
            const { alias, registry } = options;
            const message = JSON.parse(fs.readFileSync(file).toString());
            const did = await keymaster.createDmail(message, { alias, registry });
            console.log(did);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('update-dmail <did> <file>')
    .description('Update an existing dmail from a JSON file')
    .action(async (did, file) => {
        try {
            const message = JSON.parse(fs.readFileSync(file).toString());
            const ok = await keymaster.updateDmail(did, message);
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('send-dmail <did>')
    .description('Send a dmail and return the notice DID')
    .action(async (did) => {
        try {
            const notice = await keymaster.sendDmail(did);
            if (notice) {
                console.log(notice);
            } else {
                fail('Send failed');
            }
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('get-dmail <did>')
    .description('Get a dmail message by DID')
    .action(async (did) => {
        try {
            const message = await keymaster.getDmailMessage(did);
            if (message) {
                console.log(JSON.stringify(message, null, 4));
            } else {
                fail('Dmail not found');
            }
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('list-dmail')
    .description('List dmails for current ID')
    .action(async () => {
        try {
            const dmails = await keymaster.listDmail();
            console.log(JSON.stringify(dmails, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('file-dmail <did> <tags>')
    .description('Assign tags to a dmail (comma-separated, e.g. inbox,unread)')
    .action(async (did, tags) => {
        try {
            const tagList = tags.split(',').map((t: string) => t.trim());
            const ok = await keymaster.fileDmail(did, tagList);
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('refresh-dmail')
    .description('Check for new dmails and clean up expired notices')
    .action(async () => {
        try {
            const ok = await keymaster.refreshNotices();
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('import-dmail <did>')
    .description('Import a dmail into inbox with unread tag')
    .action(async (did) => {
        try {
            const ok = await keymaster.importDmail(did);
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('remove-dmail <did>')
    .description('Delete a dmail')
    .action(async (did) => {
        try {
            const ok = await keymaster.removeDmail(did);
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('add-dmail-attachment <did> <file>')
    .description('Add a file attachment to a dmail')
    .action(async (did, file) => {
        try {
            const data = fs.readFileSync(file);
            const name = path.basename(file);
            const ok = await keymaster.addDmailAttachment(did, name, data);
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('remove-dmail-attachment <did> <name>')
    .description('Remove an attachment from a dmail')
    .action(async (did, name) => {
        try {
            const ok = await keymaster.removeDmailAttachment(did, name);
            reportWrite(ok);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('get-dmail-attachment <did> <name> <file>')
    .description('Save a dmail attachment to a file')
    .action(async (did, name, file) => {
        try {
            const data = await keymaster.getDmailAttachment(did, name);
            if (data) {
                fs.writeFileSync(file, data);
                console.log(`Data written to ${file}`);
            } else {
                fail(`Attachment ${name} not found`);
            }
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('list-dmail-attachments <did>')
    .description('List attachments of a dmail')
    .action(async (did) => {
        try {
            const attachments = await keymaster.listDmailAttachments(did);
            console.log(JSON.stringify(attachments, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

// DIDComm v2 commands
program
    .command('publish-didcomm [endpoint]')
    .description('Publish an X25519 key-agreement key (+ DIDCommMessaging service; endpoint auto-discovered from the gateway when omitted) to the current identity')
    .option('-n, --name <name>', 'identity name (defaults to current)')
    .option('--routing-keys <keys>', 'comma-separated mediator routing keys/DIDs')
    .action(async (endpoint, options) => {
        try {
            const routingKeys = options.routingKeys
                ? options.routingKeys.split(',').map((s: string) => s.trim())
                : undefined;
            const ok = await keymaster.publishDidComm(endpoint, options.name, routingKeys);
            reportWrite(ok, 'published', 'failed');
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('unpublish-didcomm')
    .description('Remove the DIDComm key-agreement key and service from the current identity')
    .option('-n, --name <name>', 'identity name (defaults to current)')
    .action(async (options) => {
        try {
            const ok = await keymaster.unpublishDidComm(options.name);
            reportWrite(ok, 'unpublished', 'failed');
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('pack-didcomm <file> <to>')
    .description('Pack a DIDComm v2 message (JSON file) for one or more recipients (comma-separated DIDs)')
    .option('--sign', 'add an ES256K signature (non-repudiation)')
    .option('--anoncrypt', 'anonymous sender (anoncrypt instead of authcrypt)')
    .option('-e, --encryption <alg>', 'content encryption: A256CBC-HS512 | XC20P | A256GCM')
    .option('-n, --name <name>', 'sender identity name (defaults to current)')
    .action(async (file, to, options) => {
        try {
            const message = JSON.parse(fs.readFileSync(file).toString());
            const recipients = to.includes(',') ? to.split(',').map((s: string) => s.trim()) : to;
            const packed = await keymaster.packDidComm(message, recipients, {
                sign: options.sign,
                anoncrypt: options.anoncrypt,
                encryption: options.encryption as DidCommEnc | undefined,
                name: options.name,
            });
            console.log(packed);
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('unpack-didcomm <file>')
    .description('Unpack (decrypt and verify) a DIDComm v2 message read from a file')
    .option('-n, --name <name>', 'recipient identity name (defaults to current)')
    .action(async (file, options) => {
        try {
            const packed = fs.readFileSync(file).toString();
            const result = await keymaster.unpackDidComm(packed, { name: options.name });
            console.log(JSON.stringify(result, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('send-didcomm <file> <to>')
    .description('Pack a DIDComm message (JSON file) and deliver it to each recipient mailbox (comma-separated DIDs)')
    .option('--sign', 'add an ES256K signature (non-repudiation)')
    .option('--anoncrypt', 'anonymous sender (anoncrypt instead of authcrypt)')
    .option('-e, --encryption <alg>', 'content encryption: A256CBC-HS512 | XC20P | A256GCM')
    .option('-n, --name <name>', 'sender identity name (defaults to current)')
    .action(async (file, to, options) => {
        try {
            const message = JSON.parse(fs.readFileSync(file).toString());
            const recipients = to.includes(',') ? to.split(',').map((s: string) => s.trim()) : to;
            const ids = await keymaster.sendDidComm(message, recipients, {
                sign: options.sign,
                anoncrypt: options.anoncrypt,
                encryption: options.encryption as DidCommEnc | undefined,
                name: options.name,
            });
            console.log(JSON.stringify(ids, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('send-credential-didcomm <did> <to>')
    .description('Deliver an issued credential over DIDComm (reaches subjects whose DID is not did:cid)')
    .option('--anoncrypt', 'anonymous sender (anoncrypt instead of authcrypt)')
    .option('-c, --comment <text>', 'comment to include with the credential')
    .option('-n, --name <name>', 'sender identity name (defaults to current)')
    .action(async (did, to, options) => {
        try {
            const recipients = to.includes(',') ? to.split(',').map((s: string) => s.trim()) : to;
            const ids = await keymaster.sendCredentialDidComm(did, recipients, {
                anoncrypt: options.anoncrypt,
                comment: options.comment,
                name: options.name,
            });
            console.log(JSON.stringify(ids, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('accept-credential-didcomm <file>')
    .description('Accept a credential received over DIDComm (JSON file containing the unpacked message)')
    .action(async (file) => {
        try {
            const message = JSON.parse(fs.readFileSync(file).toString());
            const ok = await keymaster.acceptCredentialDidComm(message);
            console.log(JSON.stringify({ ok }, null, 4));

            // The answer is printed either way, for a caller that reads it.
            if (!ok) {
                fail('Credential not accepted');
            }
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('receive-didcomm')
    .description('Fetch and unpack queued DIDComm messages from the current identity mailbox')
    .option('-n, --name <name>', 'identity name (defaults to current)')
    .option('--endpoint <url>', 'override the mailbox endpoint')
    .option('--no-ack', 'leave messages in the mailbox (acknowledge later with ack-didcomm)')
    .action(async (options) => {
        try {
            const results = await keymaster.receiveDidComm({ name: options.name, endpoint: options.endpoint, ack: options.ack });
            console.log(JSON.stringify(results, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('ack-didcomm <ids...>')
    .description('Acknowledge (remove) DIDComm messages from the current identity mailbox by id')
    .option('-n, --name <name>', 'identity name (defaults to current)')
    .option('--endpoint <url>', 'override the mailbox endpoint')
    .action(async (ids, options) => {
        try {
            const acknowledged = await keymaster.ackDidComm(ids, { name: options.name, endpoint: options.endpoint });
            console.log(JSON.stringify({ acknowledged }, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

program
    .command('mediate-didcomm')
    .description('Relay queued Forward envelopes from this identity mailbox to their recipients (mediator role)')
    .option('-n, --name <name>', 'mediator identity name (defaults to current)')
    .option('--endpoint <url>', 'override the mailbox endpoint')
    .action(async (options) => {
        try {
            const result = await keymaster.mediateDidComm({ name: options.name, endpoint: options.endpoint });
            console.log(JSON.stringify(result, null, 4));
        }
        catch (error: any) {
            fail(error.error || error.message || error);
        }
    });

// Initialize and run
async function run() {
    // Handle --help and --version without full initialization
    if (process.argv.includes('--help') || process.argv.includes('-h') ||
        process.argv.includes('--version') || process.argv.includes('-V') ||
        process.argv.length <= 2) {
        program.parse(process.argv);
        return;
    }

    const gatekeeperURL =
        process.env.ARCHON_NODE_URL ||
        process.env.ARCHON_GATEKEEPER_URL ||
        'http://localhost:4224';
    let walletType: WalletBackend;

    try {
        walletType = walletBackend(process.env.ARCHON_WALLET_TYPE);
    }
    catch (error: any) {
        console.error(`Error: ${error.message || error}`);
        process.exit(1);
    }

    const homeWallet = homeWalletPath(os.homedir(), walletType);
    const walletPath = resolveWalletPath({
        env: process.env,
        directoryWallets: directoryWallets(walletType),
        homeWallet,
        exists: (candidate) => fs.existsSync(candidate),
    });
    const defaultRegistry = process.env.ARCHON_DEFAULT_REGISTRY;
    // stdin decides whether there is anyone to answer. stdout may be a pipe
    // -- prompts go to stderr, so `keymaster list-ids | jq` still works.
    const interactive = process.stdin.isTTY === true;
    let resolved: ResolvedPassphrase | undefined;

    try {
        resolved = await resolvePassphrase({
            env: process.env,
            readFile: (file) => fs.readFileSync(file, 'utf-8'),
            fileExists: (file) => fs.existsSync(file),
            savedFile: SAVED_PASSPHRASE_FILE,
            interactive,
            prompt: askHidden,
        });
    }
    catch (error: any) {
        console.error(`Error: ${error.message || error}`);
        process.exit(1);
    }

    if (!resolved) {
        for (const line of missingPassphraseMessage(interactive)) {
            console.error(line);
        }

        process.exit(1);
    }

    const passphrase = resolved.passphrase;

    try {
        // Initialize gatekeeper client
        const gatekeeper = new DrawbridgeClient();
        await gatekeeper.connect({
            url: gatekeeperURL,
            waitUntilReady: true,
            intervalSeconds: 3,
            chatty: false,
            becomeChattyAfter: 2
        });

        // Initialize wallet
        const wallet = await openWalletStore(walletType, walletPath);

        // Initialize cipher
        const cipher = new CipherNode();

        // Commands in this allowlist can run before a local wallet exists.
        const walletOptionalCommands = ['create-wallet', 'new-wallet', 'create-id', 'import-wallet', 'restore-wallet-file', 'list-registries', 'check-did', 'memeplex-status'];
        const commandName = process.argv[2];
        const walletOptional = !commandName || walletOptionalCommands.includes(commandName);

        // Only read the store when its absence would be fatal. Reading parses
        // it, so a corrupt wallet would otherwise block the very commands that
        // exist to replace one.
        if (!walletOptional && !await wallet.loadWallet()) {
            for (const line of walletNotFoundMessage(walletPath, homeWallet)) {
                console.error(line);
            }
            process.exit(1);
        }

        // Initialize keymaster
        // No provisioning here: of the allowlisted commands, most create or
        // replace a wallet themselves and one needs none at all. The two whose
        // handlers assume a wallet exists provision in the handler.
        keymaster = new Keymaster({ gatekeeper, wallet, cipher, defaultRegistry, passphrase });

        // Only once it is known to open this wallet. Saving a mistyped one
        // would suppress every future prompt and leave no way back in but
        // deleting a file nobody was told about.
        if (resolved.from === 'prompt' && await passphraseOpensWallet()) {
            await offerToSave(SAVED_PASSPHRASE_FILE, passphrase);
        }

        program.parse(process.argv);
    }
    catch (error: any) {
        console.error('Failed to initialize:', error.message || error);
        process.exit(1);
    }
}

run();
