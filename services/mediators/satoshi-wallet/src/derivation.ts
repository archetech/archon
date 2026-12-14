import * as bip39 from 'bip39';
import { HDKey } from '@scure/bip32';
import * as bitcoin from 'bitcoinjs-lib';
import type { WalletNetwork } from './config.js';

const MAINNET_VERSIONS = { private: 0x0488ADE4, public: 0x0488B21E }; // xprv / xpub
const TESTNET_VERSIONS = { private: 0x04358394, public: 0x043587CF }; // tprv / tpub

export function getCoinType(network: WalletNetwork): number {
    return network === 'mainnet' ? 0 : 1;
}

export function getHDKeyVersions(network: WalletNetwork) {
    return network === 'mainnet' ? MAINNET_VERSIONS : TESTNET_VERSIONS;
}

// The keys a wallet derives from its mnemonic: the master key, which signs a
// PSBT input at the full path bitcoind gives, and the account key
// m/84'/<coin>'/0', from which addresses are derived. Deriving them stretches
// the mnemonic (BIP-39 runs PBKDF2), so a wallet derives them once.
export interface BtcKeys {
    root: HDKey;
    account: HDKey;
}

export function deriveKeys(mnemonic: string, network: WalletNetwork): BtcKeys {
    const root = HDKey.fromMasterSeed(bip39.mnemonicToSeedSync(mnemonic), getHDKeyVersions(network));
    return { root, account: root.derive(`m/84'/${getCoinType(network)}'/0'`) };
}

export function getMasterFingerprint(keys: BtcKeys): string {
    const buf = Buffer.alloc(4);
    buf.writeUInt32BE(keys.root.fingerprint);
    return buf.toString('hex');
}

export function getXpub(keys: BtcKeys): string {
    return keys.account.publicExtendedKey;
}

export function getBtcNetwork(network: WalletNetwork): bitcoin.Network {
    return network === 'mainnet' ? bitcoin.networks.bitcoin : bitcoin.networks.testnet;
}

export function derivePath(network: WalletNetwork, chain: 0 | 1, index: number): string {
    return `m/84'/${getCoinType(network)}'/0'/${chain}/${index}`;
}

export function deriveAddress(
    keys: BtcKeys,
    network: WalletNetwork,
    chain: 0 | 1,
    index: number,
): { address: string; output: Buffer; path: string; publicKey: Buffer } {
    const child = keys.account.deriveChild(chain).deriveChild(index);

    if (!child.publicKey) {
        throw new Error(`Could not derive public key at ${chain}/${index}`);
    }

    const payment = bitcoin.payments.p2wpkh({
        pubkey: Buffer.from(child.publicKey),
        network: getBtcNetwork(network),
    });

    if (!payment.address || !payment.output) {
        throw new Error(`Could not derive address at ${chain}/${index}`);
    }

    return {
        address: payment.address,
        output: payment.output,
        path: derivePath(network, chain, index),
        publicKey: Buffer.from(child.publicKey),
    };
}

export function buildDescriptors(
    keys: BtcKeys,
    network: WalletNetwork,
): { external: string; internal: string } {
    const xpub = getXpub(keys);
    const fingerprint = getMasterFingerprint(keys);
    const coinType = getCoinType(network);
    const origin = `${fingerprint}/84h/${coinType}h/0h`;

    return {
        external: `wpkh([${origin}]${xpub}/0/*)`,
        internal: `wpkh([${origin}]${xpub}/1/*)`,
    };
}
