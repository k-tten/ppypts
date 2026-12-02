export type Role = "owner" | "puppy";

export interface UserDoc {
    displayName: string;
    groupId: string | null;
}

export interface GroupDoc {
    createdBy: string;
    masterUid: string | null;
    earnText: string;
}

export interface Member {
    uid: string;
    role: Role;
    points: number;
    displayName: string;
}

export interface LedgerEntry {
    id: string;
    uid: string;
    kind: "adjust" | "purchase";
    delta: number;
    balanceAfter: number;
    reason: string;
    by: string;
    byName: string;
    createdAt: Date;
}

export interface Order {
    id: string;
    uid: string;
    displayName: string;
    itemId: string;
    itemName: string;
    cost: number;
    status: "pending" | "done";
    expiresAt: Date | null;
    createdAt: Date;
}

export interface ShopItem {
    id: string;
    name: string;
    description: string;
    cost: number;
}

export interface Invite {
    code: string;
    groupId: string;
    role: Role;
    claimsMaster: boolean;
    expiresAt: Date;
}
