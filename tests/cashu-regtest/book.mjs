// Runs the book's Lightning examples
// (docs/books/building-apps/source/examples/payments) against this stack. The book's own test stack cannot run them: it has no Lightning node, and its
// Drawbridge does not charge for its API. Runs inside the cli container; see
// scenarios.py.
//
//   node book.mjs lightning
//   node book.mjs l402 <paywalled Drawbridge URL> lightning|cashu
//
// ARCHON_KEYMASTER_URL and ARCHON_ADMIN_API_KEY name the Keymaster service, and
// BOOK_BANK an identity there with a funded Lightning wallet, which pays the examples'
// wallets what they start with. What the example logs is printed as the book prints
// it, and scenarios.py checks it.

import Keymaster from '@didcid/keymaster';
import CipherNode from '@didcid/cipher/node';
import DrawbridgeClient from '@didcid/clients/drawbridge';
import KeymasterClient from '@didcid/clients/keymaster';
import WalletJsonMemory from '@didcid/keymaster/wallet/json-memory';

const [example, paywall, method] = process.argv.slice(2);
if (example !== 'lightning' && !(example === 'l402' && paywall && ['lightning', 'cashu'].includes(method))) {
    console.error('usage: node book.mjs lightning | node book.mjs l402 <paywalled Drawbridge URL> lightning|cashu');
    process.exit(2);
}

// The examples' wallets reach the node through its open Drawbridge, as in the book's
// test stack.
const node = await DrawbridgeClient.create({ url: 'http://drawbridge:4222', waitUntilReady: true, intervalSeconds: 1, maxRetries: 30 });

const bank = new KeymasterClient();
await bank.connect({ url: process.env.ARCHON_KEYMASTER_URL, apiKey: process.env.ARCHON_ADMIN_API_KEY });
const bankName = process.env.BOOK_BANK;

async function until(attempt, seconds) {
    for (let second = 0; second < seconds; second++) {
        const value = await attempt().catch(() => undefined);
        if (value) {
            return value;
        }
        await new Promise(resolve => setTimeout(resolve, 1000));
    }
    throw new Error(`gave up after ${seconds} seconds`);
}

// Pays a wallet's Lightning wallet from the bank's.
async function fund(wallet, sats) {
    const before = (await wallet.getLightningBalance()).balance;
    const { paymentRequest } = await wallet.createLightningInvoice(sats, 'funding');
    await bank.payLightningInvoice(paymentRequest, bankName);
    await until(async () => (await wallet.getLightningBalance()).balance >= before + sats, 30);
}

// LNbits creates every invoice with one CLN rune limited to 120 uses a minute, which
// CLN enforces as half a second between uses: an invoice created sooner after the
// last is refused with "Not permitted: too soon". The examples create invoices one
// after another, so each call that creates one waits a second after the last. The
// harness creates an invoice just before it starts this script, so the first call
// waits a second from the start too.
let lastInvoice = Date.now();

async function spaced(create) {
    const wait = lastInvoice + 1000 - Date.now();
    if (wait > 0) {
        await new Promise(resolve => setTimeout(resolve, wait));
    }
    try {
        return await create();
    }
    finally {
        lastInvoice = Date.now();
    }
}

// Each Lightning and Cashu call an example's wallet makes is written to stderr, so
// that a failure names the step, and the scenario can tell how l402.ts paid.
const TRACED = ['addLightning', 'createLightningInvoice', 'payLightningInvoice', 'checkLightningPayment',
    'publishLightning', 'zapLightning', 'getLightningBalance', 'decodeCashuRequest', 'payCashuRequest'];
let wallets = 0;

function traced(keymaster) {
    const label = `wallet ${++wallets}`;
    for (const method of TRACED) {
        const call = keymaster[method].bind(keymaster);
        const invoices = method === 'createLightningInvoice' || method === 'zapLightning';
        keymaster[method] = async (...args) => {
            console.error(`${label}: ${method}`);
            try {
                return await (invoices ? spaced(() => call(...args)) : call(...args));
            }
            catch (error) {
                console.error(`${label}: ${method} failed:`, error);
                throw error;
            }
        };
    }
    return keymaster;
}

async function newKeymaster() {
    const keymaster = new Keymaster({
        gatekeeper: node,
        wallet: new WalletJsonMemory(),
        cipher: new CipherNode(),
        passphrase: 'passphrase',
        defaultRegistry: 'local',
    });
    await keymaster.loadOrCreateWallet();

    // The examples refuse any invoice that is not for mainnet (`bc`), and every
    // invoice here is for regtest (`bcrt`). A regtest invoice is reported as `bc`, so
    // that the examples' other checks run, and any other network still fails.
    const decode = keymaster.decodeLightningInvoice.bind(keymaster);
    keymaster.decodeLightningInvoice = async (bolt11) => {
        const decoded = await decode(bolt11);
        if (decoded.network !== 'bcrt') {
            throw new Error(`expected a regtest invoice, not ${decoded.network}`);
        }
        return { ...decoded, network: 'bc' };
    };
    return traced(keymaster);
}

function log(...values) {
    console.log(values.map(value => typeof value === 'string' ? value : JSON.stringify(value, null, 4)).join(' '));
}

const keymaster = await newKeymaster();

if (example === 'lightning') {
    // Alice's wallet is funded as soon as it has a Lightning wallet, before the
    // example pays from it.
    const addLightning = keymaster.addLightning.bind(keymaster);
    keymaster.addLightning = async (...args) => {
        const result = await addLightning(...args);
        await fund(keymaster, 2000);
        return result;
    };
    const { default: run } = await import('./book/payments/lightning.ts');
    await run({ keymaster, newKeymaster, gatekeeper: node, log });
}
else {
    // What the example says Alice's wallet has: a funded Lightning wallet, and for
    // Cashu the paid node's mint, funded from that Lightning wallet.
    await keymaster.createId('Alice');
    await keymaster.addLightning();
    await fund(keymaster, 1000);
    if (method === 'cashu') {
        await keymaster.addCashu();
        const quote = await keymaster.createCashuMintQuote(100);
        await keymaster.payLightningInvoice(quote.request);
        await until(() => keymaster.claimCashuMintQuote(quote.quote), 30);
    }
    const { default: run } = await import('./book/payments/l402.ts');
    await run({ keymaster, newKeymaster, gatekeeper: node, log, stack: { drawbridge: paywall } });
}
