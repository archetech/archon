# OAuth Integration Guide

> Replace `https://your-domain.example` below with your actual deployment URL.

## Add to index.ts

### 1. Import the OAuth module

At the top of `index.ts`, add:

```typescript
import { createOAuthRoutes } from './oauth/index.js';
```

### 2. Create helper function to get member by DID

`db` is Herald's database (`DatabaseInterface`: JSON, SQLite or Redis).

```typescript
async function getMemberByDID(did: string): Promise<any> {
    const user = await db.getUser(did);
    return user ? { ...user, did, handle: user.name } : null;
}
```

### 3. Mount the OAuth routes

After setting up other routes (after the CORS setup), add:

```typescript
// OAuth routes. The third argument stores the clients registered through
// POST /oauth/clients; Herald's database does, so they survive a restart.
const oauthRouter = createOAuthRoutes(() => keymaster, getMemberByDID, db);
app.use('/oauth', oauthRouter);

// OIDC discovery (must be at root)
app.get('/.well-known/openid-configuration', (req, res) => {
    const issuer = `${(process.env.ARCHON_DRAWBRIDGE_PUBLIC_HOST || `http://localhost:${process.env.ARCHON_DRAWBRIDGE_PORT || 4222}`).replace(/\/$/, '')}/names`;
    res.json({
        issuer,
        authorization_endpoint: `${issuer}/oauth/authorize`,
        token_endpoint: `${issuer}/oauth/token`,
        userinfo_endpoint: `${issuer}/oauth/userinfo`,
        response_types_supported: ['code'],
        subject_types_supported: ['public'],
        id_token_signing_alg_values_supported: ['ES256'],
        scopes_supported: ['openid', 'profile'],
        claims_supported: ['sub', 'name', 'preferred_username', 'picture']
    });
});
```

## Test the OAuth flow

### 1. Get authorization challenge

```bash
curl "https://your-domain.example/oauth/authorize?client_id=demo-client&redirect_uri=http://localhost:4000/callback&response_type=code&scope=openid%20profile&state=xyz123"
```

### 2. User responds with wallet

```bash
keymaster create-response <challenge-did>
```

### 3. Wallet posts response

```bash
curl -X POST https://your-domain.example/oauth/callback \
  -H "Content-Type: application/json" \
  -d '{"response": "did:cid:..."}'
```

### 4. Exchange code for token

```bash
curl -X POST https://your-domain.example/oauth/token \
  -H "Content-Type: application/json" \
  -d '{
    "grant_type": "authorization_code",
    "code": "<auth-code>",
    "redirect_uri": "http://localhost:4000/callback",
    "client_id": "demo-client",
    "client_secret": "demo-secret"
  }'
```

### 5. Get user info

```bash
curl https://your-domain.example/oauth/userinfo \
  -H "Authorization: Bearer <access-token>"
```

## Registering a client

Herald registers no client of its own. The examples above use a client configured with:

```
ARCHON_HERALD_OAUTH_CLIENT_ID=demo-client
ARCHON_HERALD_OAUTH_CLIENT_SECRET=demo-secret
ARCHON_HERALD_OAUTH_REDIRECT_URIS=http://localhost:4000/callback
```

Use a secret of your own (`openssl rand -hex 32`) anywhere other than your own machine, or
register a client with `POST /oauth/clients` and the admin key. A registered client is kept in
Herald's database, so it survives a restart; `GET /oauth/clients` lists the clients and
`DELETE /oauth/clients/<client_id>` removes one.
