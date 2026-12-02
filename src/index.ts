import { onAuthStateChanged, type User } from "firebase/auth";
import { onSnapshot, type Unsubscribe } from "firebase/firestore";
import * as api from "./api";
import { h, type Child } from "./dom";
import { auth } from "./firebase";
import type { GroupDoc, Invite, Member, Role, ShopItem, UserDoc } from "./types";

// ---- state ----

let user: User | null | undefined;
let profile: UserDoc | null = null;
let group: GroupDoc | null = null;
let me: Member | null = null;
let members: Member[] = [];
let shop: ShopItem[] = [];
let invites: Invite[] = [];
let authMode: "signin" | "signup" = "signin";
let editingItem: string | null = null;
let message = "";

const drafts: Record<string, string> = {};
let subscribedGid: string | null = null;
let userUnsub: Unsubscribe | null = null;
let groupUnsubs: Unsubscribe[] = [];
let inviteUnsub: Unsubscribe | null = null;
let inviteSubGid: string | null = null;

const app = document.getElementById("app") as HTMLElement;

// ---- subscriptions ----

function stopInvites(): void {
    inviteUnsub?.();
    inviteUnsub = null;
    inviteSubGid = null;
    invites = [];
}

function stopGroup(): void {
    for (const u of groupUnsubs) u();
    groupUnsubs = [];
    stopInvites();
    subscribedGid = null;
    group = null;
    me = null;
    members = [];
    shop = [];
}

function stopAll(): void {
    userUnsub?.();
    userUnsub = null;
    stopGroup();
    profile = null;
}

function startUser(uid: string): void {
    userUnsub = onSnapshot(
        api.userRef(uid),
        { includeMetadataChanges: true },
        (snap) => {
            profile = (snap.data() as UserDoc | undefined) ?? null;
            // Wait for the server to accept our own write before listening to
            // the group, otherwise the listener can be rejected.
            if (!snap.metadata.hasPendingWrites) syncGroup(uid);
            render();
        },
        (err) => fail(err),
    );
}

function syncGroup(uid: string): void {
    const gid = profile?.groupId ?? null;
    if (gid === subscribedGid) return;
    stopGroup();
    if (!gid) return;
    subscribedGid = gid;
    const onErr = (err: unknown) => console.warn(err);
    groupUnsubs = [
        onSnapshot(api.memberRef(gid, uid), (snap) => {
            if (!snap.exists()) {
                // Kicked, or the group was deleted.
                if (!snap.metadata.hasPendingWrites) api.clearGroupId(uid).catch(fail);
                return;
            }
            me = { uid, ...(snap.data() as Omit<Member, "uid">) };
            syncInvites();
            render();
        }, onErr),
        onSnapshot(api.groupRef(gid), (snap) => {
            group = (snap.data() as GroupDoc | undefined) ?? null;
            syncInvites();
            render();
        }, onErr),
        onSnapshot(api.membersCol(gid), (snap) => {
            members = snap.docs
                .map((d) => ({ uid: d.id, ...(d.data() as Omit<Member, "uid">) }))
                .sort((a, b) => a.role.localeCompare(b.role) || a.displayName.localeCompare(b.displayName));
            render();
        }, onErr),
        onSnapshot(api.shopCol(gid), (snap) => {
            shop = snap.docs
                .map((d) => ({ id: d.id, ...(d.data() as Omit<ShopItem, "id">) }))
                .sort((a, b) => a.cost - b.cost || a.name.localeCompare(b.name));
            render();
        }, onErr),
    ];
}

function canManageInvites(): boolean {
    if (!user || !group || !me) return false;
    return me.role === "owner" || (group.masterUid === null && group.createdBy === user.uid);
}

function syncInvites(): void {
    const gid = subscribedGid;
    if (!gid || !canManageInvites()) {
        stopInvites();
        return;
    }
    if (inviteSubGid === gid) return;
    stopInvites();
    inviteSubGid = gid;
    inviteUnsub = onSnapshot(api.invitesQuery(gid), (snap) => {
        invites = snap.docs
            .map((d) => api.toInvite(d.id, d.data()))
            .filter((i) => i.expiresAt.getTime() > Date.now())
            .sort((a, b) => a.expiresAt.getTime() - b.expiresAt.getTime());
        render();
    }, (err) => console.warn(err));
}

// ---- helpers ----

function fail(err: unknown): void {
    message = err instanceof Error ? err.message : String(err);
    render();
}

function run(fn: () => Promise<unknown>, after?: () => void): void {
    message = "";
    fn().then(() => {
        after?.();
        render();
    }).catch(fail);
}

function input(key: string, props: Record<string, unknown> = {}): HTMLInputElement {
    return h("input", {
        type: "text",
        ...props,
        "data-key": key,
        value: drafts[key] ?? "",
        oninput: (e: Event) => {
            drafts[key] = (e.target as HTMLInputElement).value;
        },
    });
}

function textarea(key: string, props: Record<string, unknown> = {}): HTMLTextAreaElement {
    return h("textarea", {
        ...props,
        "data-key": key,
        value: drafts[key] ?? "",
        oninput: (e: Event) => {
            drafts[key] = (e.target as HTMLTextAreaElement).value;
        },
    });
}

function select(key: string, options: [string, string][], fallback: string): HTMLSelectElement {
    return h(
        "select",
        {
            "data-key": key,
            value: drafts[key] ?? fallback,
            onchange: (e: Event) => {
                drafts[key] = (e.target as HTMLSelectElement).value;
            },
        },
        ...options.map(([value, label]) => h("option", { value }, label)),
    );
}

function button(label: string, onclick: () => void, cls = ""): HTMLButtonElement {
    return h("button", { type: "button", class: cls, onclick }, label);
}

const card = (title: string, ...children: Child[]) =>
    h("section", { class: "card" }, h("h2", null, title), ...children);

const draft = (key: string, fallback = ""): string => drafts[key] ?? fallback;

function parseInt0(value: string): number | null {
    return /^-?\d+$/.test(value.trim()) ? Number.parseInt(value, 10) : null;
}

// ---- views ----

function authView(): HTMLElement {
    const signup = authMode === "signup";
    const submit = () => {
        const email = draft("email").trim();
        const password = draft("password");
        if (signup) {
            const name = draft("name").trim();
            if (!name) return fail(new Error("Please enter a display name."));
            run(() => api.signUp(name, email, password));
        } else {
            run(() => api.signIn(email, password));
        }
    };
    return card(
        signup ? "Create account" : "Sign in",
        h(
            "form",
            {
                class: "stack",
                onsubmit: (e: Event) => {
                    e.preventDefault();
                    submit();
                },
            },
            signup && input("name", { placeholder: "Display name", maxlength: 50, autocomplete: "nickname" }),
            input("email", { type: "email", placeholder: "Email", autocomplete: "email" }),
            input("password", {
                type: "password",
                placeholder: "Password",
                autocomplete: signup ? "new-password" : "current-password",
            }),
            h("button", { type: "submit" }, signup ? "Create account" : "Sign in"),
        ),
        button("Continue with Google", () => run(() => api.signInWithGoogle()), "secondary"),
        button(
            signup ? "Have an account? Sign in" : "New here? Create an account",
            () => {
                authMode = signup ? "signin" : "signup";
                message = "";
                render();
            },
            "link",
        ),
    );
}

function noGroupView(u: User, p: UserDoc): HTMLElement {
    return h(
        "div",
        { class: "stack" },
        topBar(`Hi, ${p.displayName}`),
        card(
            "Join a group",
            h("p", null, "Have an invite code? Enter it below."),
            h(
                "form",
                {
                    class: "row",
                    onsubmit: (e: Event) => {
                        e.preventDefault();
                        run(
                            () => api.joinGroup(u.uid, p.displayName, draft("joinCode")),
                            () => delete drafts["joinCode"],
                        );
                    },
                },
                input("joinCode", { placeholder: "Invite code", autocapitalize: "characters" }),
                h("button", { type: "submit" }, "Join"),
            ),
        ),
        card(
            "Create a group",
            h("p", null, "Start a group and invite someone. They get the opposite role."),
            h(
                "div",
                { class: "row" },
                select("createRole", [["owner", "I'm the OWNER"], ["puppy", "I'm the PUPPY"]], "owner"),
                button("Create invite", () =>
                    run(() => api.createGroup(u.uid, p.displayName, draft("createRole", "owner") as Role)),
                ),
            ),
        ),
    );
}

function topBar(title: string, badge?: string): HTMLElement {
    return h(
        "header",
        { class: "top" },
        h("h1", null, title, badge ? h("span", { class: "badge" }, badge) : null),
        button("Sign out", () => run(() => api.logOut()), "secondary"),
    );
}

function groupView(u: User, g: GroupDoc, self: Member): HTMLElement {
    const gid = subscribedGid as string;
    const isOwner = self.role === "owner";
    const isMaster = g.masterUid === u.uid;
    const otherOwners = members.filter((m) => m.role === "owner" && m.uid !== u.uid);

    const memberRow = (m: Member): HTMLElement => {
        const isSelf = m.uid === u.uid;
        const key = `pts-${m.uid}`;
        const amount = (): number | null => parseInt0(draft(key, "1"));
        const adjust = (sign: 1 | -1) => {
            const n = amount();
            if (n === null || n <= 0) return fail(new Error("Enter a whole number greater than 0."));
            run(() => api.adjustPoints(gid, m.uid, sign * n));
        };
        return h(
            "li",
            { class: "member" },
            h(
                "div",
                { class: "who" },
                h("strong", null, m.displayName, isSelf ? " (you)" : ""),
                h("span", { class: "badge" }, m.uid === g.masterUid ? "master owner" : m.role),
                m.role === "puppy" && h("span", { class: "points" }, `${m.points} pts`),
            ),
            h(
                "div",
                { class: "row wrap" },
                isOwner && m.role === "puppy" && [
                    input(key, { class: "amount", inputmode: "numeric" }),
                    button("+", () => adjust(1)),
                    button("−", () => adjust(-1)),
                    button("Promote", () => run(() => api.setRole(gid, m.uid, "owner")), "secondary"),
                ],
                isMaster && m.role === "owner" && !isSelf && [
                    button("Demote", () => run(() => api.setRole(gid, m.uid, "puppy")), "secondary"),
                    button(
                        "Make master",
                        () => confirm(`Make ${m.displayName} the master owner?`) && run(() => api.transferMaster(gid, m.uid)),
                        "secondary",
                    ),
                ],
                isMaster && !isSelf &&
                    button(
                        "Kick",
                        () => confirm(`Remove ${m.displayName} from the group?`) && run(() => api.kick(gid, m.uid)),
                        "danger",
                    ),
            ),
        );
    };

    const saveItem = () => {
        const name = draft("itemName").trim();
        const cost = parseInt0(draft("itemCost"));
        if (!name) return fail(new Error("Item name is required."));
        if (cost === null || cost < 0) return fail(new Error("Cost must be a whole number, 0 or more."));
        run(
            () => api.saveShopItem(gid, editingItem, { name, description: draft("itemDesc").trim(), cost }),
            clearItemForm,
        );
    };

    const clearItemForm = () => {
        editingItem = null;
        delete drafts["itemName"];
        delete drafts["itemDesc"];
        delete drafts["itemCost"];
    };

    const shopItem = (it: ShopItem): HTMLElement =>
        h(
            "li",
            { class: "item" },
            h("div", null, h("strong", null, it.name), h("span", { class: "points" }, `${it.cost} pts`), h("p", null, it.description)),
            isOwner &&
                h(
                    "div",
                    { class: "row" },
                    button("Edit", () => {
                        editingItem = it.id;
                        drafts["itemName"] = it.name;
                        drafts["itemDesc"] = it.description;
                        drafts["itemCost"] = String(it.cost);
                        render();
                    }, "secondary"),
                    button("Delete", () => confirm(`Delete "${it.name}"?`) && run(() => api.deleteShopItem(gid, it.id)), "danger"),
                ),
        );

    const inviteSection = (): HTMLElement => {
        const pending = g.masterUid === null;
        return card(
            "Invites",
            h("p", { class: "muted" }, "Codes work once and expire after 2 days."),
            h(
                "div",
                { class: "row" },
                pending
                    ? h("span", null, "Invite your first owner")
                    : select("inviteRole", [["puppy", "Invite as PUPPY"], ["owner", "Invite as OWNER"]], "puppy"),
                button("New code", () =>
                    run(() =>
                        api.createInvite(gid, u.uid, pending ? "owner" : (draft("inviteRole", "puppy") as Role), pending),
                    ),
                ),
            ),
            h(
                "ul",
                { class: "list" },
                ...invites.map((i) =>
                    h(
                        "li",
                        { class: "item" },
                        h(
                            "div",
                            null,
                            h("code", null, i.code),
                            h("span", { class: "badge" }, i.role),
                            h("p", { class: "muted" }, `expires ${i.expiresAt.toLocaleString()}`),
                        ),
                        h(
                            "div",
                            { class: "row" },
                            button("Copy", () => navigator.clipboard?.writeText(i.code), "secondary"),
                            button("Revoke", () => run(() => api.revokeInvite(i.code)), "danger"),
                        ),
                    ),
                ),
            ),
        );
    };

    const leaveSection = (): HTMLElement => {
        const parts: Child[] = [];
        if (isMaster) {
            if (otherOwners.length > 0) {
                parts.push(
                    h("p", null, "Pick a new master owner to leave or step down."),
                    h(
                        "div",
                        { class: "row wrap" },
                        select("newMaster", otherOwners.map((m) => [m.uid, m.displayName] as [string, string]), otherOwners[0]?.uid ?? ""),
                        button("Transfer & leave", () => {
                            const to = draft("newMaster", otherOwners[0]?.uid ?? "");
                            if (confirm("Hand over the group and leave it?")) run(() => api.leaveGroup(gid, u.uid, to));
                        }),
                        button("Transfer & become puppy", () => {
                            const to = draft("newMaster", otherOwners[0]?.uid ?? "");
                            if (confirm("Hand over the group and become a puppy?")) run(() => api.stepDown(gid, u.uid, to));
                        }, "secondary"),
                    ),
                );
            } else {
                parts.push(h("p", { class: "muted" }, "You're the only owner: leaving deletes the group. Promote someone first to hand over instead."));
            }
            parts.push(
                button(
                    "Delete group",
                    () => confirm("Delete this group for everyone? This cannot be undone.") && run(() => api.deleteGroup(gid, u.uid)),
                    "danger",
                ),
            );
        } else if (members.length === 1) {
            parts.push(
                button(
                    "Leave & delete group",
                    () => confirm("You're the only member, so the group will be deleted. Continue?") && run(() => api.deleteGroup(gid, u.uid)),
                    "danger",
                ),
            );
        } else {
            parts.push(
                button("Leave group", () => confirm("Leave this group?") && run(() => api.leaveGroup(gid, u.uid)), "danger"),
            );
        }
        return card("Leave", ...parts);
    };

    return h(
        "div",
        { class: "stack" },
        topBar("Your group", isMaster ? "master owner" : self.role),
        g.masterUid === null &&
            h("p", { class: "notice" }, "Waiting for an owner to join. Share an invite code below."),
        card("Members", h("ul", { class: "list" }, ...members.map(memberRow))),
        card(
            "How to earn points",
            isOwner
                ? [
                      textarea("earnText", { rows: 4, maxlength: 2000, placeholder: "Describe how points are earned" }),
                      button("Save", () => run(() => api.saveEarnText(gid, draft("earnText")))),
                  ]
                : h("p", { class: "pre" }, g.earnText || "Nothing written yet."),
        ),
        card(
            "Shop",
            h("ul", { class: "list" }, ...(shop.length ? shop.map(shopItem) : [h("li", { class: "muted" }, "No items yet.")])),
            isOwner &&
                h(
                    "form",
                    {
                        class: "stack",
                        onsubmit: (e: Event) => {
                            e.preventDefault();
                            saveItem();
                        },
                    },
                    h("h3", null, editingItem ? "Edit item" : "Add item"),
                    input("itemName", { placeholder: "Name", maxlength: 60 }),
                    input("itemDesc", { placeholder: "Description", maxlength: 280 }),
                    input("itemCost", { placeholder: "Cost (points)", inputmode: "numeric" }),
                    h(
                        "div",
                        { class: "row" },
                        h("button", { type: "submit" }, editingItem ? "Save item" : "Add item"),
                        editingItem && button("Cancel", () => { clearItemForm(); render(); }, "secondary"),
                    ),
                ),
        ),
        canManageInvites() && inviteSection(),
        leaveSection(),
    );
}

// ---- render ----

let lastEarnGid: string | null = null;

function render(): void {
    const active = document.activeElement;
    const key = active instanceof HTMLElement ? active.dataset["key"] : undefined;
    const sel =
        active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement
            ? ([active.selectionStart, active.selectionEnd] as const)
            : null;

    let view: HTMLElement;
    if (user === undefined || (user && !profile)) {
        view = h("p", { class: "muted" }, "Loading…");
    } else if (!user || !profile) {
        view = h("div", { class: "stack" }, h("h1", null, "ppypts"), authView());
    } else if (!profile.groupId) {
        view = noGroupView(user, profile);
    } else if (!me || !group) {
        view = h("p", { class: "muted" }, "Loading…");
    } else {
        if (lastEarnGid !== profile.groupId) {
            drafts["earnText"] = group.earnText;
            lastEarnGid = profile.groupId;
        }
        view = groupView(user, group, me);
    }

    app.replaceChildren(view, message ? h("p", { class: "error", role: "alert" }, message) : "");

    if (key) {
        const el = app.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
        el?.focus();
        if (sel && el && (el instanceof HTMLTextAreaElement || (el instanceof HTMLInputElement && el.type === "text"))) {
            el.setSelectionRange(sel[0], sel[1]);
        }
    }
}

onAuthStateChanged(auth, (u) => {
    stopAll();
    user = u;
    message = "";
    lastEarnGid = null;
    for (const k of Object.keys(drafts)) delete drafts[k];
    if (u) {
        api.ensureUserDoc(u).then(() => startUser(u.uid)).catch(fail);
    }
    render();
});

render();
