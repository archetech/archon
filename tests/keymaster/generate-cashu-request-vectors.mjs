// Writes tests/fixtures/cashu-request-vectors.json: NUT-18 payment requests as
// cashu-ts encodes them, with what payCashuRequest makes of each. Both Keymasters
// run on the file, the Python one with its own decoder.
//
//   node tests/keymaster/generate-cashu-request-vectors.mjs

import { writeFileSync } from 'node:fs';
import { PaymentRequest } from '@cashu/cashu-ts';
import { bech32m } from '@scure/base';

const MINT = 'https://mint.example/cashu';
const OTHER = 'https://other.example';
const CALLBACK = 'https://pay.example/callback';

// A field given as null is left out of the request.
function request({ amount = 10, unit = 'sat', mints = [MINT], nut10, preferred, transport, methods } = {}) {
    return new PaymentRequest(transport, 'demo', amount ?? undefined, unit, mints ?? undefined, 'A priced call', true, nut10, preferred, methods);
}

// A creqB from NUT-26 fields given as [tag, bytes], for requests cashu-ts will not encode.
function creqBOf(fields) {
    const bytes = fields.flatMap(([tag, value]) => [tag, value.length >> 8, value.length & 0xff, ...value]);
    return bech32m.encode('creqb', bech32m.toWords(Uint8Array.from(bytes)), 1023).toUpperCase();
}

// A creqA whose mint list is the CBOR given, for requests cashu-ts will not
// encode: the plain request's bytes with its list of one mint replaced.
function creqAWithMints(cbor) {
    const bytes = [...Buffer.from(request().toEncodedCreqA().slice(5), 'base64')];
    const url = [...new TextEncoder().encode(MINT)];
    // An array of one text string, its length in one byte.
    const listed = [0x81, 0x78, url.length, ...url];
    const at = bytes.findIndex((_, index) => listed.every((byte, offset) => bytes[index + offset] === byte));

    if (at < 0) {
        throw new Error('the plain request does not hold its mint list as expected');
    }
    bytes.splice(at, listed.length, ...cbor);
    return 'creqA' + Buffer.from(bytes).toString('base64');
}

// CBOR for a text string of fewer than 256 bytes, and for a map of fewer than
// 24 [key, CBOR] pairs.
function text(value) {
    const bytes = [...new TextEncoder().encode(value)];
    return [...(bytes.length < 24 ? [0x60 + bytes.length] : [0x78, bytes.length]), ...bytes];
}
const map = pairs => [0xa0 + pairs.length, ...pairs.flatMap(([key, cbor]) => [...text(key), ...cbor])];

// A creqA with the plain request's fields but for the one given as CBOR, for
// requests cashu-ts will not encode.
function creqAWith(key, cbor) {
    const fields = new Map([
        ['i', text('demo')],
        ['a', [0x0a]],
        ['u', text('sat')],
        ['m', [0x81, ...text(MINT)]],
        ['d', text('A priced call')],
        ['s', [0xf5]],
    ]);
    return 'creqA' + Buffer.from(map([...fields.set(key, cbor)])).toString('base64');
}

// CBOR for a double-precision float.
function float(value) {
    const bytes = Buffer.alloc(9, 0xfb);
    bytes.writeDoubleBE(value, 1);
    return [...bytes];
}
// CBOR for the unsigned integer 2^53, the least that is not a safe number.
const unsafe = [0x1b, 0, 0x20, 0, 0, 0, 0, 0, 0];

const u64 = value => [0, 0, 0, 0, 0, 0, 0, value];
const mintField = [0x05, [...new TextEncoder().encode(MINT)]];

const plain = request();
const creqB = plain.toEncodedCreqB();
// One character of the checksum changed.
const corrupted = creqB.slice(0, -1) + (creqB.endsWith('Q') ? 'P' : 'Q');

const accepted = [
    { name: 'creqA', request: plain.toEncodedCreqA() },
    { name: 'creqA with a lowercase prefix', request: plain.toEncodedCreqA().replace(/^creqA/, 'creqa') },
    { name: 'creqB', request: creqB },
    { name: 'creqB in lowercase', request: creqB.toLowerCase() },
    { name: 'surrounding whitespace', request: ` ${creqB}\n` },
    {
        name: 'the NUT-26 example',
        request: 'CREQB1QYQQWER9D4HNZV3NQGQQSQQQQQQQQQQRAQPSQQGQQSQQZQG9QQVXSAR5WPEN5TE0D45KUAPWV4UXZMTSD3JJUCM0D5RQQRJRDANXVET9YPCXZ7TDV4H8GXHR3TQ',
        amount: 1000,
        mints: ['https://mint.example.com'],
    },
    {
        name: 'several mints, normalized, creqA',
        request: request({ mints: [`${OTHER}/`, 'HTTPS://MINT.EXAMPLE/cashu/'] }).toEncodedCreqA(),
        mints: [OTHER, MINT],
    },
    {
        name: 'several mints, normalized, creqB',
        request: request({ mints: [`${OTHER}/`, 'HTTPS://MINT.EXAMPLE/cashu/'] }).toEncodedCreqB(),
        mints: [OTHER, MINT],
    },
    {
        name: 'an unusable mint beside a usable one',
        request: request({ mints: ['not a url', MINT] }).toEncodedCreqA(),
    },
    { name: 'an advisory mint list', request: request({ preferred: true }).toEncodedCreqB() },
    { name: 'an empty list of payment methods', request: request({ methods: [] }).toEncodedCreqA() },
    { name: 'fields in another order', request: creqBOf([mintField, [0x03, [0]], [0x02, u64(10)]]) },
    {
        name: 'a transport',
        request: request({ transport: [{ type: 'post', target: 'https://pay.example/callback' }] }).toEncodedCreqA(),
    },
    // cashu-ts reads an amount given in other forms than an integer.
    { name: 'an amount that is a whole float', request: creqAWith('a', float(42)), amount: 42 },
    { name: 'an amount that is decimal text', request: creqAWith('a', text('42')), amount: 42 },
    // Its decoder gives a simple value from 32 up as that number.
    { name: 'an amount that is a simple value', request: creqAWith('a', [0xf8, 42]), amount: 42 },
    // Its decoder gives an undefined field as absent.
    { name: 'a lock that is undefined', request: creqAWith('nut10', [0xf7]) },
    // JavaScript's trim takes a byte order mark from either end.
    { name: 'a leading byte order mark', request: '\ufeff' + plain.toEncodedCreqA() },
].map(({ amount = 10, mints = [MINT], ...rest }) => ({ ...rest, amount, mints }));

const lock = { kind: 'P2PK', data: '02'.padEnd(66, 'a'), tags: [] };

const refused = [
    { name: 'not a request', request: 'garbage', error: 'request' },
    { name: 'empty', request: '', error: 'request' },
    { name: 'creqA that is not base64', request: 'creqA!!!', error: 'request' },
    { name: 'creqA that is not CBOR', request: 'creqAgarbage', error: 'request' },
    { name: 'creqB with a wrong checksum', request: corrupted, error: 'request' },
    { name: 'another unit, creqA', request: request({ unit: 'usd' }).toEncodedCreqA(), error: 'request: the unit is not sat' },
    { name: 'another unit, creqB', request: request({ unit: 'usd' }).toEncodedCreqB(), error: 'request: the unit is not sat' },
    { name: 'no amount, creqA', request: request({ amount: null }).toEncodedCreqA(), error: 'request: names no amount' },
    { name: 'no amount, creqB', request: request({ amount: null }).toEncodedCreqB(), error: 'request: names no amount' },
    { name: 'a locked token, creqA', request: request({ nut10: lock }).toEncodedCreqA(), error: 'request: asks for a locked token' },
    { name: 'a locked token, creqB', request: request({ nut10: lock }).toEncodedCreqB(), error: 'request: asks for a locked token' },
    { name: 'no mint list, creqA', request: request({ mints: null }).toEncodedCreqA(), error: 'request: names no mint' },
    { name: 'no mint list, creqB', request: request({ mints: null }).toEncodedCreqB(), error: 'request: names no mint' },
    { name: 'only an unusable mint', request: request({ mints: ['not a url'] }).toEncodedCreqA(), error: 'request: names no mint' },
    { name: 'a mint list that is not a list', request: creqAWithMints([0x18, 42]), error: 'request: names no mint' },
    {
        name: 'a mint list that holds what is not text',
        // An array of the mint and the unsigned integer 42.
        request: creqAWithMints([0x82, 0x78, MINT.length, ...new TextEncoder().encode(MINT), 0x18, 42]),
        error: 'request: names no mint',
    },
    {
        name: 'payment methods, creqA',
        request: request({ methods: [{ method: 'bolt12' }] }).toEncodedCreqA(),
        error: 'request: asks for particular payment methods',
    },
    {
        name: 'payment methods, creqB',
        request: request({ methods: [{ method: 'bolt12' }] }).toEncodedCreqB(),
        error: 'request: asks for particular payment methods',
    },
    // cashu-ts refuses a request whose fields have the wrong type, each here the
    // unsigned integer 42.
    { name: 'an id that is not text', request: creqAWith('i', [0x18, 42]), error: 'request' },
    { name: 'a unit that is not text', request: creqAWith('u', [0x18, 42]), error: 'request' },
    { name: 'a description that is not text', request: creqAWith('d', [0x18, 42]), error: 'request' },
    { name: 'transports that are not a list', request: creqAWith('t', [0x18, 42]), error: 'request' },
    { name: 'a transport that is not a map', request: creqAWith('t', [0x81, 0x18, 42]), error: 'request' },
    {
        name: 'a transport whose type is not text',
        request: creqAWith('t', [0x81, ...map([['t', [0x18, 42]], ['a', text(CALLBACK)]])]),
        error: 'request',
    },
    {
        name: 'a transport whose target is not text',
        request: creqAWith('t', [0x81, ...map([['t', text('post')], ['a', [0x18, 42]]])]),
        error: 'request',
    },
    {
        name: 'a transport whose tags are not a list of tags',
        request: creqAWith('t', [0x81, ...map([['t', text('post')], ['a', text(CALLBACK)], ['g', [0x18, 42]]])]),
        error: 'request',
    },
    { name: 'a lock that is not a map', request: creqAWith('nut10', [0x18, 42]), error: 'request' },
    {
        name: 'a lock whose kind is not text',
        request: creqAWith('nut10', map([['k', [0x18, 42]], ['d', text(lock.data)]])),
        error: 'request',
    },
    {
        name: 'a lock whose data is not text',
        request: creqAWith('nut10', map([['k', text('P2PK')], ['d', [0x18, 42]]])),
        error: 'request',
    },
    {
        name: 'a lock whose tags are not a list of tags',
        request: creqAWith('nut10', map([['k', text('P2PK')], ['d', text(lock.data)], ['t', [0x18, 42]]])),
        error: 'request',
    },
    { name: 'payment methods that are not a list', request: creqAWith('sm', [0x18, 42]), error: 'request' },
    { name: 'a payment method that is not a map', request: creqAWith('sm', [0x81, 0x18, 42]), error: 'request' },
    { name: 'a mint preference that is not a boolean', request: creqAWith('mp', [0x18, 42]), error: 'request' },
    // cashu-ts refuses an amount in a form it does not read, and a payment
    // method's fee, which it reads as an amount.
    { name: 'an amount that is null', request: creqAWith('a', [0xf6]), error: 'request: names no amount' },
    { name: 'an amount of zero', request: creqAWith('a', [0x00]), error: 'request: names no amount' },
    { name: 'an amount that is negative', request: creqAWith('a', [0x29]), error: 'request' },
    { name: 'an amount that is not a safe number', request: creqAWith('a', unsafe), error: 'request: names no amount' },
    { name: 'an amount that is a float not whole', request: creqAWith('a', float(2.5)), error: 'request' },
    { name: 'an amount that is not a number', request: creqAWith('a', float(NaN)), error: 'request' },
    { name: 'an amount that is infinite', request: creqAWith('a', float(Infinity)), error: 'request' },
    { name: 'an amount that is text with a sign', request: creqAWith('a', text('+10')), error: 'request' },
    { name: 'an amount that is text with a leading zero', request: creqAWith('a', text('010')), error: 'request' },
    { name: 'an amount that is text with a space', request: creqAWith('a', text(' 10')), error: 'request' },
    { name: 'an amount that is text with a decimal point', request: creqAWith('a', text('10.0')), error: 'request' },
    { name: 'an amount that is text with an exponent', request: creqAWith('a', text('1e1')), error: 'request' },
    { name: 'an amount that is empty text', request: creqAWith('a', text('')), error: 'request' },
    { name: 'an amount that is text and no number', request: creqAWith('a', text('ten')), error: 'request' },
    { name: 'an amount that is a boolean', request: creqAWith('a', [0xf5]), error: 'request' },
    { name: 'an amount that is a list', request: creqAWith('a', [0x81, 0x0a]), error: 'request' },
    // cashu-ts takes a map whose value is a bigint, which its decoder makes
    // only of an integer that is not a safe number.
    { name: 'an amount that is a map with a value', request: creqAWith('a', map([['value', unsafe]])), error: 'request: names no amount' },
    { name: 'an amount that is a map without a value', request: creqAWith('a', map([['amount', [0x0a]]])), error: 'request' },
    { name: 'an amount that is a byte string', request: creqAWith('a', [0x41, 0x0a]), error: 'request' },
    {
        name: 'a payment method whose fee is not an amount',
        request: creqAWith('sm', [0x81, ...map([['mn', text('bolt11')], ['mf', [0xf5]]])]),
        error: 'request',
    },
    // JavaScript's trim leaves a next-line character where it is.
    { name: 'a leading next-line character', request: '\u0085' + plain.toEncodedCreqA(), error: 'request' },
    { name: 'two amounts', request: creqBOf([[0x02, u64(30)], [0x02, u64(1)], [0x03, [0]], mintField]), error: 'request' },
    { name: 'two units', request: creqBOf([[0x02, u64(30)], [0x03, [0]], [0x03, [0]], mintField]), error: 'request' },
];

writeFileSync('tests/fixtures/cashu-request-vectors.json', JSON.stringify({ accepted, refused }, null, 4) + '\n');
