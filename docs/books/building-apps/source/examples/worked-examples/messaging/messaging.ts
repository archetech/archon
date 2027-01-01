import type Keymaster from '@didcid/keymaster';
import type { Book } from '../../../../../lib/book.js';

// A messenger: each user runs it on their own wallet, on their own device,
// and it talks only to a node. There is no messaging server. A message is a
// dmail (chapter 8), a vault on the node encrypted to its sender and its
// recipients, and a notice tells each recipient's wallet where to find it.
export class Messenger {
    private constructor(
        private readonly keymaster: Keymaster,
        private readonly name: string,
        readonly did: string,
    ) {}

    static async create(keymaster: Keymaster, name: string): Promise<Messenger> {
        return new Messenger(keymaster, name, await keymaster.createId(name));
    }

    // Changes to a chat take turns, and so does reading who is in it to send
    // a message: each change reads the group and writes a new version of it,
    // and one must not write over another's or send to a list that is being
    // changed.
    private turn: Promise<unknown> = Promise.resolve();
    private inTurn<T>(work: () => Promise<T>): Promise<T> {
        const next = this.turn.then(work);
        this.turn = next.catch(() => undefined);
        return next;
    }

    // Saves a contact under a name in the wallet, from a DID or from an
    // address `name@domain`. An address belongs to a DID only when its domain
    // says so, which checkAddress asks over HTTPS (chapter 5).
    async addContact(name: string, didOrAddress: string): Promise<string> {
        let did = didOrAddress;
        if (!did.startsWith('did:')) {
            const found = await this.keymaster.checkAddress(did);
            if (found.status !== 'claimed' || !found.did) {
                throw new Error(`${didOrAddress} names no DID`);
            }
            did = found.did;
        }
        await this.keymaster.addAlias(name, did);
        return did;
    }

    // Sends a message to one or more identities, named by DID or contact.
    async send(to: string[], subject: string, body: string): Promise<string> {
        const message = await this.keymaster.createDmail({ to, subject, body }, { controller: this.name });
        await this.keymaster.sendDmail(message, { identity: this.name });
        return message;
    }

    // Starts a group chat: a group of this identity's, whose members are the
    // chat's members, its owner included. Only the owner can change it.
    startChat(name: string, members: string[]): Promise<string> {
        return this.inTurn(async () => {
            const chat = await this.keymaster.createGroup(name, { controller: this.name });
            for (const member of [this.did, ...members]) {
                if (!await this.keymaster.addGroupMember(chat, member)) {
                    throw new Error(`could not add ${member} to the chat`);
                }
            }
            return chat;
        });
    }

    removeFromChat(chat: string, member: string): Promise<void> {
        return this.inTurn(async () => {
            if (!await this.keymaster.removeGroupMember(chat, member)) {
                throw new Error(`could not remove ${member} from the chat`);
            }
        });
    }

    // Sends a message to a group chat: one dmail to everyone in the group
    // now, apart from the sender. A dmail cannot name a group, and naming the
    // members at the time of sending is what keeps someone removed from the
    // chat from receiving what is said after.
    say(chat: string, body: string): Promise<string> {
        return this.inTurn(async () => {
            const group = await this.keymaster.getGroup(chat);
            if (!group) {
                throw new Error(`no chat ${chat}`);
            }
            if (!group.members.includes(this.did)) {
                throw new Error('not in the chat');
            }
            return this.send(group.members.filter(member => member !== this.did), `chat ${chat}`, body);
        });
    }

    // Collects what arrived since the last check and returns every message
    // in the inbox, in the order the wallet filed them. A message waits on the node while the
    // recipient is offline, and its notice for seven days.
    async inbox(): Promise<{ did: string, from: string, chat?: string, body: string }[]> {
        await this.keymaster.refreshNotices({ identity: this.name });
        const dmail = await this.keymaster.listDmail({ identity: this.name });
        const received = [];

        for (const [did, item] of Object.entries(dmail)) {
            if (!item.tags.includes('inbox')) {
                continue;
            }
            // The author is whoever created the message: listDmail names the
            // dmail's current controller, which a transfer could change.
            const first = await this.keymaster.resolveDID(did, { versionSequence: 1 });
            const from = first.didDocument?.controller ?? '';
            // Anyone can write a chat's DID in a subject, so a message is
            // shown in a chat only when its author is in the chat now, and
            // otherwise as a message to this user alone.
            const named = /^chat (did:\S+)$/.exec(item.message.subject)?.[1];
            const chat = named && (await this.inChat(named, from)) ? named : undefined;
            received.push({ did, from, chat, body: item.message.body });
        }
        return received;
    }

    private async inChat(chat: string, did: string): Promise<boolean> {
        return !!(await this.keymaster.getGroup(chat))?.members.includes(did);
    }
}

export default async function messaging({ newKeymaster, gatekeeper, log }: Book) {
    const alice = await Messenger.create(await newKeymaster(), 'Alice');
    const bob = await Messenger.create(await newKeymaster(), 'Bob');
    const carolsWallet = await newKeymaster();
    const carol = await Messenger.create(carolsWallet, 'Carol');
    const names = new Map([[alice.did, 'Alice'], [bob.did, 'Bob'], [carol.did, 'Carol']]);
    const show = async (who: Messenger) => (await who.inbox()).map(message =>
        `${names.get(message.from)}${message.chat ? ' in the chat' : ''}: ${message.body}`);

    // Alice saves Bob as a contact by his DID, and writes to him by name.
    await alice.addContact('Bob', bob.did);
    await alice.send(['Bob'], 'Saturday', 'Are you coming to the garden on Saturday?');

    // Bob is offline. Alice starts a chat with Bob and Carol and says
    // something there while he is away.
    const chat = await alice.startChat('garden', [bob.did, carol.did]);
    await alice.say(chat, 'The shed key is under the blue pot.');

    // Bob comes back and finds both messages waiting.
    log('Bob reads:', await show(bob));
    await bob.say(chat, 'Thanks, I will bring the seedlings.');
    log('Carol reads:', await show(carol));

    // Alice removes Carol from the chat. What is said afterwards is sent to
    // the members left, so Carol does not receive it.
    await alice.removeFromChat(chat, carol.did);
    const later = await bob.say(chat, 'Moving the hives on Friday.');
    log('Alice reads:', await show(alice));
    log('Carol reads:', await show(carol));

    // Carol cannot read it either, even knowing its DID.
    try {
        await carolsWallet.getDmailMessage(later);
        log('Carol reads the later message');
    }
    catch (error) {
        log('Carol cannot read the later message:', (error as Error).message);
    }

    // What anyone reading the node sees of a message: its sender, and a
    // notice that names its recipients. The words stay encrypted.
    const doc = await gatekeeper.resolveDID(later);
    log('Sender of the later message is Bob:', doc.didDocument?.controller === bob.did);
    log('The chat\'s members are public:', ((await gatekeeper.resolveDID(chat)).didDocumentData as { group: { members: string[] } }).group.members.map(did => names.get(did)));
}
