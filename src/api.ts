import {
    signInWithPopup,
    signOut,
    type User,
} from "firebase/auth";
import {
    Timestamp,
    collection,
    deleteDoc,
    doc,
    getDoc,
    getDocs,
    limit,
    orderBy,
    query,
    runTransaction,
    serverTimestamp,
    setDoc,
    updateDoc,
    where,
    writeBatch,
} from "firebase/firestore";
import { auth, db, googleProvider } from "./firebase";
import type { Invite, LedgerEntry, Order, Role } from "./types";

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const INVITE_TTL_MS = 2 * 24 * 60 * 60 * 1000 - 60 * 1000;

const userRef = (uid: string) => doc(db, "users", uid);
const groupRef = (gid: string) => doc(db, "groups", gid);
const memberRef = (gid: string, uid: string) => doc(db, "groups", gid, "members", uid);
const shopRef = (gid: string, id: string) => doc(db, "groups", gid, "shop", id);
const inviteRef = (code: string) => doc(db, "invites", code);
const orderRef = (gid: string, id: string) => doc(db, "groups", gid, "orders", id);

export const ledgerCol = (gid: string) => collection(db, "groups", gid, "ledger");
export const ordersCol = (gid: string) => collection(db, "groups", gid, "orders");

export const membersCol = (gid: string) => collection(db, "groups", gid, "members");
export const shopCol = (gid: string) => collection(db, "groups", gid, "shop");
export const invitesQuery = (gid: string) =>
    query(collection(db, "invites"), where("groupId", "==", gid));
export { groupRef, memberRef, userRef };

const oppositeRole = (role: Role): Role => (role === "owner" ? "puppy" : "owner");

function newCode(): string {
    const bytes = crypto.getRandomValues(new Uint8Array(12));
    return Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
}

export const LEDGER_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const ledgerExpiry = () => Timestamp.fromMillis(Date.now() + LEDGER_TTL_MS);

const expiry = () => Timestamp.fromMillis(Date.now() + INVITE_TTL_MS);

export function normalizeCode(code: string): string {
    return code.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

// ---- auth ----

export const signInWithGoogle = () => signInWithPopup(auth, googleProvider);

export const logOut = () => signOut(auth);

export async function ensureUserDoc(user: User): Promise<void> {
    const snap = await getDoc(userRef(user.uid));
    if (snap.exists()) return;
    const name = user.displayName || user.email?.split("@")[0] || "friend";
    await setDoc(userRef(user.uid), { displayName: name.slice(0, 50), groupId: null });
}

// ---- groups ----

/** Creates a group plus its first invite; the invitee gets the opposite role. */
export async function createGroup(uid: string, displayName: string, role: Role): Promise<void> {
    const gid = doc(collection(db, "groups")).id;
    const batch = writeBatch(db);
    batch.set(groupRef(gid), {
        createdBy: uid,
        createdAt: serverTimestamp(),
        masterUid: role === "owner" ? uid : null,
        earnText: "",
    });
    batch.set(memberRef(gid, uid), {
        role,
        points: 0,
        displayName,
        joinedAt: serverTimestamp(),
    });
    batch.update(userRef(uid), { groupId: gid });
    batch.set(inviteRef(newCode()), {
        groupId: gid,
        createdBy: uid,
        role: oppositeRole(role),
        claimsMaster: role === "puppy",
        expiresAt: expiry(),
        createdAt: serverTimestamp(),
    });
    await batch.commit();
}

export async function joinGroup(uid: string, displayName: string, rawCode: string): Promise<void> {
    const code = normalizeCode(rawCode);
    if (code.length < 10) throw new Error("That invite code doesn't look right.");
    const snap = await getDoc(inviteRef(code));
    const data = snap.data();
    if (!data || (data["expiresAt"] as Timestamp).toMillis() <= Date.now()) {
        throw new Error("Invite code not found or expired.");
    }
    const gid = data["groupId"] as string;
    const batch = writeBatch(db);
    batch.set(memberRef(gid, uid), {
        role: data["role"] as Role,
        points: 0,
        displayName,
        joinedAt: serverTimestamp(),
        inviteCode: code,
    });
    batch.update(userRef(uid), { groupId: gid });
    batch.delete(inviteRef(code));
    if (data["claimsMaster"] === true) batch.update(groupRef(gid), { masterUid: uid });
    await batch.commit();
}

/** Leaves a group; a master must name another owner to hand over to. */
export async function leaveGroup(gid: string, uid: string, newMasterUid?: string): Promise<void> {
    const batch = writeBatch(db);
    if (newMasterUid) batch.update(groupRef(gid), { masterUid: newMasterUid });
    batch.delete(memberRef(gid, uid));
    batch.update(userRef(uid), { groupId: null });
    await batch.commit();
}

export async function stepDown(gid: string, uid: string, newMasterUid: string): Promise<void> {
    const batch = writeBatch(db);
    batch.update(groupRef(gid), { masterUid: newMasterUid });
    batch.update(memberRef(gid, uid), { role: "puppy" });
    await batch.commit();
}

export async function deleteGroup(gid: string, uid: string): Promise<void> {
    const [members, shop, invites, ledger, orders] = await Promise.all([
        getDocs(membersCol(gid)),
        getDocs(shopCol(gid)),
        getDocs(invitesQuery(gid)),
        getDocs(ledgerCol(gid)),
        getDocs(ordersCol(gid)),
    ]);
    // Ledger/orders can exceed the 500-write batch limit, so clear them first in chunks.
    const history = [...ledger.docs, ...orders.docs];
    for (let i = 0; i < history.length; i += 400) {
        const chunk = writeBatch(db);
        for (const snap of history.slice(i, i + 400)) chunk.delete(snap.ref);
        await chunk.commit();
    }
    const batch = writeBatch(db);
    for (const snap of [...members.docs, ...shop.docs, ...invites.docs]) batch.delete(snap.ref);
    batch.delete(groupRef(gid));
    batch.update(userRef(uid), { groupId: null });
    await batch.commit();
}

/** Clears a stale groupId after being kicked or the group being deleted. */
export const clearGroupId = (uid: string) => updateDoc(userRef(uid), { groupId: null });

export const transferMaster = (gid: string, uid: string) =>
    updateDoc(groupRef(gid), { masterUid: uid });

export const saveEarnText = (gid: string, text: string) =>
    updateDoc(groupRef(gid), { earnText: text });

// ---- members ----

export async function adjustPoints(
    gid: string,
    uid: string,
    delta: number,
    by: { uid: string; name: string },
): Promise<void> {
    const mRef = memberRef(gid, uid);
    const lRef = doc(ledgerCol(gid));
    await runTransaction(db, async (tx) => {
        const snap = await tx.get(mRef);
        if (!snap.exists() || snap.data()["role"] !== "puppy") throw new Error("Only puppies have points.");
        const balanceAfter = (snap.data()["points"] as number) + delta;
        tx.update(mRef, { points: balanceAfter, lastLedger: lRef.id });
        tx.set(lRef, {
            uid,
            kind: "adjust",
            delta,
            balanceAfter,
            reason: delta > 0 ? "Points added" : "Points removed",
            by: by.uid,
            byName: by.name,
            createdAt: serverTimestamp(),
            expireAt: ledgerExpiry(),
        });
    });
}

/** Spends points on a shop item; the ledger entry and order are written atomically. */
export async function buyItem(gid: string, uid: string, itemId: string, displayName: string): Promise<void> {
    const mRef = memberRef(gid, uid);
    const iRef = shopRef(gid, itemId);
    const lRef = doc(ledgerCol(gid));
    await runTransaction(db, async (tx) => {
        const [member, item] = await Promise.all([tx.get(mRef), tx.get(iRef)]);
        if (!item.exists()) throw new Error("That item no longer exists.");
        const cost = item.data()["cost"] as number;
        const name = item.data()["name"] as string;
        const points = (member.data()?.["points"] as number | undefined) ?? 0;
        if (!(points > 0 && points > cost)) throw new Error("Not enough points for that item.");
        const balanceAfter = points - cost;
        tx.update(mRef, { points: balanceAfter, lastLedger: lRef.id });
        tx.set(lRef, {
            uid,
            kind: "purchase",
            delta: -cost,
            balanceAfter,
            reason: `Bought ${name}`,
            itemId,
            by: uid,
            byName: displayName,
            createdAt: serverTimestamp(),
            expireAt: ledgerExpiry(),
        });
        tx.set(orderRef(gid, lRef.id), {
            uid,
            displayName,
            itemId,
            itemName: name,
            cost,
            status: "pending",
            createdAt: serverTimestamp(),
        });
    });
}

export const completeOrder = (gid: string, id: string, by: string) =>
    updateDoc(orderRef(gid, id), {
        status: "done",
        completedBy: by,
        completedAt: serverTimestamp(),
        expireAt: ledgerExpiry(),
    });

export const ledgerQuery = (gid: string, uid: string | null) =>
    uid
        ? query(ledgerCol(gid), where("uid", "==", uid))
        : query(ledgerCol(gid), orderBy("createdAt", "desc"), limit(100));

export const ordersQuery = (gid: string, uid: string | null) =>
    uid
        ? query(ordersCol(gid), where("uid", "==", uid))
        : query(ordersCol(gid), orderBy("createdAt", "desc"), limit(100));

export function toLedger(id: string, d: Record<string, unknown>): LedgerEntry {
    return {
        id,
        uid: d["uid"] as string,
        kind: d["kind"] as LedgerEntry["kind"],
        delta: d["delta"] as number,
        balanceAfter: d["balanceAfter"] as number,
        reason: d["reason"] as string,
        by: d["by"] as string,
        byName: d["byName"] as string,
        createdAt: (d["createdAt"] as Timestamp | null)?.toDate() ?? new Date(),
    };
}

export function toOrder(id: string, d: Record<string, unknown>): Order {
    return {
        id,
        uid: d["uid"] as string,
        displayName: d["displayName"] as string,
        itemId: d["itemId"] as string,
        itemName: d["itemName"] as string,
        cost: d["cost"] as number,
        status: d["status"] as Order["status"],
        expiresAt: d["expireAt"] ? (d["expireAt"] as Timestamp).toDate() : null,
        createdAt: (d["createdAt"] as Timestamp | null)?.toDate() ?? new Date(),
    };
}

export const setRole = (gid: string, uid: string, role: Role) =>
    updateDoc(memberRef(gid, uid), { role });

export const kick = (gid: string, uid: string) => deleteDoc(memberRef(gid, uid));

// ---- shop ----

export async function saveShopItem(
    gid: string,
    id: string | null,
    item: { name: string; description: string; cost: number },
): Promise<void> {
    const ref = id ? shopRef(gid, id) : doc(shopCol(gid));
    await setDoc(ref, item);
}

export const deleteShopItem = (gid: string, id: string) => deleteDoc(shopRef(gid, id));

// ---- invites ----

export async function createInvite(gid: string, uid: string, role: Role, claimsMaster: boolean) {
    await setDoc(inviteRef(newCode()), {
        groupId: gid,
        createdBy: uid,
        role,
        claimsMaster,
        expiresAt: expiry(),
        createdAt: serverTimestamp(),
    });
}

export const revokeInvite = (code: string) => deleteDoc(inviteRef(code));

export function toInvite(code: string, data: Record<string, unknown>): Invite {
    return {
        code,
        groupId: data["groupId"] as string,
        role: data["role"] as Role,
        claimsMaster: data["claimsMaster"] === true,
        expiresAt: (data["expiresAt"] as Timestamp).toDate(),
    };
}
