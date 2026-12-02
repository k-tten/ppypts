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
