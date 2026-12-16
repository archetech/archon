// The keys a wallet derives from its Keymaster's mnemonic. Keymaster stretches
// its passphrase to decrypt the mnemonic for every request, and deriving keys
// from a mnemonic stretches it again, so a wallet fetches the mnemonic once,
// when it first needs keys, and keeps only what it derived. `load` fetches the
// mnemonic again and replaces the keys, for `/wallet/setup`. A failed load
// leaves the keys as they were, so a wallet with none fetches again next time.
export class WalletKeys<K> {
    private keys?: K;
    private loading?: Promise<K>;

    constructor(
        private readonly fetchMnemonic: () => Promise<string>,
        private readonly derive: (mnemonic: string) => K | Promise<K>,
    ) {}

    get(): Promise<K> {
        return this.keys === undefined ? this.load() : Promise.resolve(this.keys);
    }

    load(): Promise<K> {
        this.loading ??= this.fetchMnemonic()
            .then(mnemonic => this.derive(mnemonic))
            .then(keys => {
                this.keys = keys;
                return keys;
            })
            .finally(() => {
                this.loading = undefined;
            });

        return this.loading;
    }
}
