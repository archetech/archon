import { WalletKeys } from '../../services/mediators/zcash-wallet/src/wallet-keys.ts';

// The four wallets hold identical copies (tests/mediators/duplicated-helpers.test.ts).

function keymaster(mnemonics: string[]) {
    const fetches: string[] = [];
    let failures = 0;
    return {
        fetches,
        fail: (count: number) => { failures = count; },
        fetch: async () => {
            if (failures > 0) {
                failures--;
                throw new Error('Keymaster is not ready');
            }
            const mnemonic = mnemonics[Math.min(fetches.length, mnemonics.length - 1)];
            fetches.push(mnemonic);
            return mnemonic;
        },
    };
}

it('fetches the mnemonic once, however many times the keys are used', async () => {
    const source = keymaster(['first']);
    let derivations = 0;
    const keys = new WalletKeys(source.fetch, mnemonic => { derivations++; return `keys of ${mnemonic}`; });

    const concurrent = await Promise.all([keys.get(), keys.get(), keys.get()]);
    for (let n = 0; n < 10; n++) {
        await keys.get();
    }

    expect(concurrent).toStrictEqual(['keys of first', 'keys of first', 'keys of first']);
    expect(source.fetches).toHaveLength(1);
    expect(derivations).toBe(1);
});

it('fetches again on load and uses the new keys from then on', async () => {
    const source = keymaster(['first', 'second']);
    const keys = new WalletKeys(source.fetch, mnemonic => `keys of ${mnemonic}`);

    expect(await keys.get()).toBe('keys of first');
    expect(await keys.load()).toBe('keys of second');
    expect(await keys.get()).toBe('keys of second');
    expect(source.fetches).toStrictEqual(['first', 'second']);
});

it('fetches again after a failure while Keymaster is not ready', async () => {
    const source = keymaster(['first']);
    const keys = new WalletKeys(source.fetch, async mnemonic => `keys of ${mnemonic}`);

    source.fail(2);
    await expect(keys.get()).rejects.toThrow('Keymaster is not ready');
    await expect(keys.get()).rejects.toThrow('Keymaster is not ready');
    expect(await keys.get()).toBe('keys of first');
    expect(await keys.get()).toBe('keys of first');
    expect(source.fetches).toHaveLength(1);
});

it('keeps the keys it has when a load fails', async () => {
    const source = keymaster(['first']);
    const keys = new WalletKeys(source.fetch, mnemonic => `keys of ${mnemonic}`);

    expect(await keys.get()).toBe('keys of first');
    source.fail(1);
    await expect(keys.load()).rejects.toThrow('Keymaster is not ready');
    expect(await keys.get()).toBe('keys of first');
    expect(source.fetches).toHaveLength(1);
});
