import type { Book } from '../../../../lib/book.js';

export default async function challenge({ keymaster, newKeymaster, log }: Book) {
    // The app has an identity of its own, in its own wallet.
    const app = await keymaster.createId('Example app');

    // Alice's identity is in her wallet: a browser extension, a phone or a web
    // wallet. The app never sees her keys.
    const alicesWallet = await newKeymaster();
    const alice = await alicesWallet.createId('Alice');

    // 1. The app creates a challenge. It expires after an hour unless
    //    `validUntil` says otherwise.
    const challenge = await keymaster.createChallenge();
    log('Challenge:', challenge);
    log('Challenge controlled by the app:', (await keymaster.resolveDID(challenge)).didDocument?.controller === app);

    // 2. Alice's wallet answers it. The response is a DID too, encrypted to
    //    the app, and created by Alice.
    const response = await alicesWallet.createResponse(challenge);
    log('Response:', response);

    // 3. The app checks the answer.
    const verified = await keymaster.verifyResponse(response);
    log('Answers the challenge:', verified.challenge === challenge);
    log('Match:', verified.match);
    log('Responder is Alice:', verified.responder === alice);

    // Anyone can answer a challenge they have seen. What signs Alice in is
    // her answer to the challenge this app gave to her browser, which the app
    // checks itself: verifyResponse names the challenge, not who it was for.
    const bobsWallet = await newKeymaster();
    const bob = await bobsWallet.createId('Bob');
    const bobsAnswer = await keymaster.verifyResponse(await bobsWallet.createResponse(challenge));
    log('Bob answered the same challenge too:', bobsAnswer.match && bobsAnswer.responder === bob);
}
