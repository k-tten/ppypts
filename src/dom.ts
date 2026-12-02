export type Child = Node | string | number | null | false | undefined | Child[];
type Props = Record<string, unknown>;

export function h<K extends keyof HTMLElementTagNameMap>(
    tag: K,
    props: Props | null = null,
    ...children: Child[]
): HTMLElementTagNameMap[K] {
    const el = document.createElement(tag);
    let value: string | undefined;
    for (const [k, v] of Object.entries(props ?? {})) {
        if (v === undefined || v === null || v === false) continue;
        if (k.startsWith("on") && typeof v === "function") {
            el.addEventListener(k.slice(2), v as EventListener);
        } else if (k === "value") {
            value = String(v);
        } else if (v === true) {
            el.setAttribute(k, "");
        } else {
            el.setAttribute(k, String(v));
        }
    }
    const flat: Child[] = [];
    const walk = (list: Child[]): void => {
        for (const c of list) {
            if (Array.isArray(c)) walk(c);
            else flat.push(c);
        }
    };
    walk(children);
    for (const c of flat) {
        if (c === null || c === undefined || c === false || Array.isArray(c)) continue;
        el.append(c instanceof Node ? c : String(c));
    }
    // Set after children so <select> options exist.
    if (value !== undefined) (el as unknown as HTMLInputElement).value = value;
    return el;
}
