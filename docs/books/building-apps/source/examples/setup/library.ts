import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Keymaster from '@didcid/keymaster';
import WalletJson from '@didcid/keymaster/wallet/json';
import CipherNode from '@didcid/cipher/node';
import type { Book } from '../../../../lib/book.js';

// A Keymaster library in the app's own process, with its wallet in a JSON file.
export default async function library({ gatekeeper, log }: Book) {
    // The passphrase encrypts the wallet. The app reads it from its
    // configuration and never writes it into its code.
    const passphrase = process.env.ARCHON_PASSPHRASE;
    if (!passphrase) {
        throw new Error('ARCHON_PASSPHRASE is not set');
    }

    const folder = mkdtempSync(path.join(tmpdir(), 'app-'));
    try {
        const open = () => new Keymaster({
            gatekeeper,
            wallet: new WalletJson('wallet.json', folder),
            cipher: new CipherNode(),
            passphrase,
        });
        const keymaster = open();

        // The first start creates a wallet with a new recovery phrase; every
        // start after it loads the one in the file.
        await keymaster.loadOrCreateWallet();
        const did = await keymaster.createId('Example app');
        log('Created', did);
        log('Identities:', await keymaster.listIds());
        log('Current identity:', await keymaster.getCurrentId());

        // The phrase is the key to every identity in the wallet. Show it to
        // whoever owns the wallet, once; never log it.
        const phrase = await keymaster.decryptMnemonic();
        log('The recovery phrase has', phrase.split(' ').length, 'words');

        // The file holds the wallet encrypted with the passphrase.
        const file = readFileSync(path.join(folder, 'wallet.json'), 'utf-8');
        log('The file holds the phrase in clear:', file.includes(phrase));

        // The app restarts: a new Keymaster opens the same file.
        const restarted = open();
        await restarted.loadOrCreateWallet();
        log('After a restart:', await restarted.listIds());
    }
    finally {
        rmSync(folder, { recursive: true, force: true });
    }
}
