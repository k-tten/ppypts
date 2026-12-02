# ppypts

TypeScript + esbuild app backed by Firebase Auth and Firestore.

```
npm install
npm run watch      # bundle to dist/ on change
npm run typecheck
npm run build
python -m http.server 3000
```

## Firebase setup

1. Enable **Email/Password** and **Google** sign-in in Authentication, and create a Firestore database.
2. Deploy the rules: `npx firebase-tools deploy --only firestore:rules`
3. Expire invites automatically with a TTL policy on `invites.expiresAt`:
   `gcloud firestore fields ttls update expiresAt --collection-group=invites --enable-ttl --project=ppypts-e4f80`

   TTL deletion can lag, so the rules also reject invites past `expiresAt`.

## Data model

```
users/{uid}               displayName, groupId
invites/{code}            groupId, createdBy, role, claimsMaster, expiresAt, createdAt
groups/{gid}              createdBy, masterUid, earnText, createdAt
  members/{uid}           role, points, displayName, joinedAt
  shop/{itemId}           name, description, cost
```

`masterUid` is always an owner. It is `null` only while a group's creator (a puppy)
is waiting for the first owner to join with a `claimsMaster` invite.
