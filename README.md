![ppy](banner.png)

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

1. Enable **Google** sign-in in Authentication, and create a Firestore database.
2. Deploy the rules: `npx firebase-tools deploy --only firestore:rules`
3. Expire invites automatically with a TTL policy on `invites.expiresAt`:
   `gcloud firestore fields ttls update expiresAt --collection-group=invites --enable-ttl --project=ppypts-e4f80`

   TTL deletion can lag, so the rules also reject invites past `expiresAt`.
4. Delete ledger entries after 7 days with a TTL policy on `ledger.expireAt`:
   `gcloud firestore fields ttls update expireAt --collection-group=ledger --enable-ttl --project=ppypts-e4f80`

   TTL deletion can lag, so the app also hides entries older than 7 days.
5. Likewise delete completed orders 7 days after completion (`expireAt` is only set on completion):
   `gcloud firestore fields ttls update expireAt --collection-group=orders --enable-ttl --project=ppypts-e4f80`

## Data model

```
users/{uid}               displayName, groupId
invites/{code}            groupId, createdBy, role, claimsMaster, expiresAt, createdAt
groups/{gid}              createdBy, masterUid, earnText, createdAt
  members/{uid}           role, points, displayName, joinedAt, lastLedger
  shop/{itemId}           name, description, cost
  ledger/{id}             uid, kind, delta, balanceAfter, reason, by, byName, createdAt, expireAt
  orders/{id}             uid, displayName, itemId, itemName, cost, status, createdAt, completedBy/completedAt/expireAt (once done) (id = ledger id)
```

`masterUid` is always an owner. It is `null` only while a group's creator (a puppy)
is waiting for the first owner to join with a `claimsMaster` invite.
