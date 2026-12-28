// Pipe-only utility for trusted operators. Never put messages in argv.
import KeymasterClient from '@didcid/clients/keymaster';

try {
    const [operation, did, pubkey, peer] = process.argv.slice(2);
    const apiKey = process.env.ARCHON_ADMIN_API_KEY;
    const url = process.env.ARCHON_KEYMASTER_URL || 'http://127.0.0.1:4226';
    if (!apiKey || !/^http:\/\/127\.0\.0\.1:\d+$/.test(url) || process.stdin.isTTY ||
        process.stdout.isTTY || !['encrypt', 'decrypt'].includes(operation)) {
        throw new Error();
    }
    const client = await KeymasterClient.create({ url, apiKey });
    let data = '';
    for await (const chunk of process.stdin.setEncoding('utf8')) {
        data += chunk;
        if (data.length > 90000) throw new Error();
    }
    const method = operation === 'encrypt' ? 'nip44Encrypt' : 'nip44Decrypt';
    process.stdout.write(await client[method](did, pubkey, peer, data));
} catch {
    console.error('NIP-44 failed. Check loopback configuration, scope and input/output pipes.');
    process.exitCode = 1;
}
