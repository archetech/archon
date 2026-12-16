import { createRequire } from 'module';
import path from 'path';

// The wallet's own @bitgo/utxo-lib, which the service installs at the version
// its image locks: broadcasts are parsed and checked with the library that
// signs them, not the root's copy.
export const WALLET_DIR = path.resolve('services/mediators/zcash-wallet');
export const walletRequire = createRequire(path.join(WALLET_DIR, 'package.json'));
export const utxolib = walletRequire('@bitgo/utxo-lib');

export type ZcashNetworkName = 'mainnet' | 'testnet';

export interface FixtureUtxo {
    address: string;
    txid: string;
    outputIndex: number;
    script: string;
    satoshis?: number;
    zatoshis?: number;
    valueZat?: number;
    height: number;
}

export function networkOf(name: ZcashNetworkName) {
    return name === 'mainnet' ? utxolib.networks.zcash : utxolib.networks.zcashTest;
}

// A UTXO at `address`, whose script is the P2PKH script of that address.
export function fixtureUtxo(
    address: string,
    network: ZcashNetworkName,
    options: { zats: number; txid: string; outputIndex: number; height: number },
): FixtureUtxo {
    return {
        address,
        txid: options.txid,
        outputIndex: options.outputIndex,
        script: utxolib.address.toOutputScript(address, networkOf(network)).toString('hex'),
        satoshis: options.zats,
        height: options.height,
    };
}

export function parseTransaction(hex: string, network: ZcashNetworkName) {
    return utxolib.bitgo.createTransactionFromHex(hex, networkOf(network));
}

function outpoint(txid: string, index: number) {
    return `${txid}:${index}`;
}

function valueOf(utxo: FixtureUtxo): number {
    return utxo.satoshis ?? utxo.zatoshis ?? utxo.valueZat ?? 0;
}

// Why a broadcast transaction does not spend exactly `spent`, or undefined when
// it does. Each input is matched to its UTXO by outpoint, and must carry a
// SIGHASH_ALL signature that verifies, for `branch`, against that UTXO's own
// script and value, by a key whose hash is the one in that script.
export function spendProblem(
    hexOrTx: string | any,
    spent: FixtureUtxo[],
    network: ZcashNetworkName,
    branch: number,
): string | undefined {
    const tx = typeof hexOrTx === 'string' ? parseTransaction(hexOrTx, network) : hexOrTx;
    tx.consensusBranchId = branch;

    if (tx.ins.length !== spent.length) {
        return `${tx.ins.length} inputs, expected ${spent.length}`;
    }

    const byOutpoint = new Map(spent.map(utxo => [outpoint(utxo.txid, utxo.outputIndex), utxo]));
    const seen = new Set<string>();

    for (let index = 0; index < tx.ins.length; index++) {
        const input = tx.ins[index];
        const key = outpoint(Buffer.from(input.hash).reverse().toString('hex'), input.index);
        const utxo = byOutpoint.get(key);
        if (!utxo || seen.has(key)) {
            return `input ${index} spends ${key}, which is not an expected UTXO`;
        }
        seen.add(key);

        const chunks = utxolib.script.decompile(input.script) as Buffer[] | null;
        if (!chunks || chunks.length !== 2 || !Buffer.isBuffer(chunks[0]) || !Buffer.isBuffer(chunks[1])) {
            return `input ${index} has no P2PKH signature and key`;
        }
        const [signature, publicKey] = chunks;
        const script = Buffer.from(utxo.script, 'hex');
        const scriptHash = utxolib.payments.p2pkh({ output: script, network: networkOf(network) }).hash as Buffer;
        if (!utxolib.crypto.hash160(publicKey).equals(scriptHash)) {
            return `input ${index} is signed by a key that does not match ${utxo.address}`;
        }

        const decoded = utxolib.script.signature.decode(signature);
        if (decoded.hashType !== utxolib.Transaction.SIGHASH_ALL) {
            return `input ${index} has hash type ${decoded.hashType}`;
        }
        const hash = tx.hashForSignatureByNetwork(index, script, valueOf(utxo), decoded.hashType);
        if (!utxolib.ECPair.fromPublicKey(publicKey).verify(hash, decoded.signature)) {
            return `input ${index} has a signature that does not verify`;
        }
    }

    return undefined;
}

// Replaces input `index`'s signature with one made by `privateKey` over the
// same sighash, giving the input `publicKey` as its key.
export function resignInput(
    tx: any,
    index: number,
    utxo: FixtureUtxo,
    branch: number,
    privateKey: Uint8Array,
    publicKey: Uint8Array,
) {
    tx.consensusBranchId = branch;
    const hashType = utxolib.Transaction.SIGHASH_ALL;
    const hash = tx.hashForSignatureByNetwork(index, Buffer.from(utxo.script, 'hex'), valueOf(utxo), hashType);
    const signature = utxolib.ECPair.fromPrivateKey(Buffer.from(privateKey)).sign(hash);
    tx.ins[index].script = utxolib.script.compile([
        utxolib.script.signature.encode(signature, hashType),
        Buffer.from(publicKey),
    ]);
}
