import * as bip39 from 'bip39';
import { HDKey } from '@scure/bip32';
import { address, crypto, networks } from '@bitgo/utxo-lib';
import type { WalletNetwork } from './config.js';

const MAINNET_VERSIONS = { private: 0x0488ADE4, public: 0x0488B21E };
const TESTNET_VERSIONS = { private: 0x04358394, public: 0x043587CF };

export function getCoinType(network: WalletNetwork): number {
    return network === 'mainnet' ? 133 : 1;
}

export function getHDKeyVersions(network: WalletNetwork) {
    return network === 'mainnet' ? MAINNET_VERSIONS : TESTNET_VERSIONS;
}

export function getZcashNetwork(network: WalletNetwork) {
    return network === 'mainnet' ? networks.zcash : networks.zcashTest;
}

// The wallet's account key, m/44'/<coin>'/0'. Deriving it stretches the
// mnemonic (BIP-39 runs PBKDF2) and walks three hardened levels, so a wallet
// derives it once and derives every address and signing key from it.
export function deriveAccountKey(mnemonic: string, network: WalletNetwork): HDKey {
    const root = HDKey.fromMasterSeed(bip39.mnemonicToSeedSync(mnemonic), getHDKeyVersions(network));
    return root.derive(`m/44'/${getCoinType(network)}'/0'`);
}

export function deriveChildKey(account: HDKey, chain: 0 | 1, index: number): HDKey {
    return account.deriveChild(chain).deriveChild(index);
}

export function deriveTransparentAddress(
    account: HDKey,
    network: WalletNetwork,
    chain: 0 | 1,
    index: number,
): string {
    const child = deriveChildKey(account, chain, index);
    if (!child.publicKey) {
        throw new Error(`Could not derive public key at m/44'/${getCoinType(network)}'/0'/${chain}/${index}`);
    }

    const hash = crypto.hash160(Buffer.from(child.publicKey));
    const zecNetwork = getZcashNetwork(network);
    return address.toBase58Check(hash, zecNetwork.pubKeyHash, zecNetwork);
}

export function deriveAddressRange(
    account: HDKey,
    network: WalletNetwork,
    chain: 0 | 1,
    count: number,
): string[] {
    return Array.from({ length: count }, (_, index) => deriveTransparentAddress(account, network, chain, index));
}

export function getXpub(account: HDKey): string {
    return account.publicExtendedKey;
}
