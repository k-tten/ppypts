import {
    createUserWithEmailAndPassword,
    signInWithEmailAndPassword,
    signInWithPopup,
    signOut,
    updateProfile,
    type User,
} from "firebase/auth";
import {
    Timestamp,
    collection,
    deleteDoc,
    doc,
    getDoc,
    getDocs,
    increment,
    query,
    serverTimestamp,
    setDoc,
    updateDoc,
    where,
    writeBatch,
} from "firebase/firestore";
import { auth, db, googleProvider } from "./firebase";
import type { Invite, Role } from "./types";

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const INVITE_TTL_MS = 2 * 24 * 60 * 60 * 1000 - 60 * 1000;

const userRef = (uid: string) => doc(db, "users", uid);
const groupRef = (gid: string) => doc(db, "groups", gid);
const memberRef = (gid: string, uid: string) => doc(db, "groups", gid, "members", uid);
const shopRef = (gid: string, id: string) => doc(db, "groups", gid, "shop", id);
const inviteRef = (code: string) => doc(db, "invites", code);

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

const expiry = () => Timestamp.fromMillis(Date.now() + INVITE_TTL_MS);

export function normalizeCode(code: string): string {
    return code.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
}

// ---- auth ----

let pendingName: string | null = null;

export async function signUp(name: string, email: string, password: string): Promise<void> {
    pendingName = name.trim().slice(0, 50);
    try {
        const cred = await createUserWithEmailAndPassword(auth, email, password);
        await updateProfile(cred.user, { displayName: pendingName });
    } finally {
        pendingName = null;
    }
}

export const signIn = (email: string, password: string) =>
    signInWithEmailAndPassword(auth, email, password);

export const signInWithGoogle = () => signInWithPopup(auth, googleProvider);

export const logOut = () => signOut(auth);

export async function ensureUserDoc(user: User): Promise<void> {
    const snap = await getDoc(userRef(user.uid));
    if (snap.exists()) return;
    const name = pendingName || user.displayName || user.email?.split("@")[0] || "friend";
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
    const [members, shop, invites] = await Promise.all([
        getDocs(membersCol(gid)),
        getDocs(shopCol(gid)),
        getDocs(invitesQuery(gid)),
    ]);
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

export const adjustPoints = (gid: string, uid: string, delta: number) =>
    updateDoc(memberRef(gid, uid), { points: increment(delta) });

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
