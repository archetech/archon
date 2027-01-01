export interface User {
    firstLogin?: string;
    lastLogin?: string;
    logins?: number;
    name?: string;
    credentialDid?: string;
    credentialIssuedAt?: string;
    [key: string]: any;
}

export interface ReplyToken {
    token: string;
    originalDmailDid: string;
    senderDid: string;
    senderName: string;
    emailRecipient: string;
    createdAt: string;
}

export interface EmailMapping {
    dmailDid: string;
    emailAddress: string;
    recipientDid: string;
    createdAt: string;
}

// A sign-in client registered through `POST /oauth/clients`. Herald keeps
// only the SHA-256 of the client's secret, as lowercase hex.
export interface OAuthClientRecord {
    client_id: string;
    secret_hash: string;
    name?: string;
    redirect_uris: string[];
    members_only: boolean;
    created_at: string;
}

export interface DatabaseStructure {
    users?: Record<string, User>;
    replyTokens?: Record<string, ReplyToken>;
    emailMappings?: Record<string, EmailMapping>;
    oauthClients?: Record<string, OAuthClientRecord>;
}

export interface DatabaseInterface {
    init?(): Promise<void>;
    close?(): Promise<void>;
    getUser(did: string): Promise<User | null>;
    setUser(did: string, user: User): Promise<void>;
    deleteUser(did: string): Promise<boolean>;
    listUsers(): Promise<Record<string, User>>;
    findDidByName(name: string): Promise<string | null>;

    // Email bridge
    setReplyToken(token: string, data: ReplyToken): Promise<void>;
    getReplyToken(token: string): Promise<ReplyToken | null>;
    deleteExpiredReplyTokens(maxAgeMs: number): Promise<number>;
    setEmailMapping(dmailDid: string, mapping: EmailMapping): Promise<void>;
    getEmailMapping(dmailDid: string): Promise<EmailMapping | null>;

    // Registered sign-in clients
    setOAuthClient(client: OAuthClientRecord): Promise<void>;
    getOAuthClient(clientId: string): Promise<OAuthClientRecord | null>;
    deleteOAuthClient(clientId: string): Promise<boolean>;
    listOAuthClients(): Promise<OAuthClientRecord[]>;
}

export type OAuthClientStore = Pick<DatabaseInterface, 'setOAuthClient' | 'getOAuthClient' | 'deleteOAuthClient' | 'listOAuthClients'>;
