"use strict";

class PortfolioShellError extends Error {
    constructor(message, reaction = "error") {
        super(message);
        this.reaction = reaction;
    }
}

function readShellWords(input, partial = false) {
    const words = [];
    let value = "";
    let start = -1;
    let quote = "";
    let escaped = false;

    for (let index = 0; index < input.length; index += 1) {
        const character = input[index];
        if (!quote && !escaped && /\s/u.test(character)) {
            if (start !== -1) words.push({ value, start, end: index });
            value = "";
            start = -1;
            continue;
        }
        if (start === -1) start = index;

        if (escaped) {
            value += character;
            escaped = false;
        } else if (character === "\\" && quote !== "'") {
            escaped = true;
        } else if (quote) {
            if (character === quote) quote = "";
            else value += character;
        } else if (character === '"' || character === "'") {
            quote = character;
        } else if (/[<>|;&]/u.test(character)) {
            throw new PortfolioShellError("Permission denied", "denied");
        } else {
            value += character;
        }
    }

    if (!partial && (quote || escaped)) {
        throw new PortfolioShellError("Unclosed quote or escape");
    }
    if (start !== -1) words.push({ value, start, end: input.length });
    return words;
}

function readPortfolioText(source) {
    const copy = source.cloneNode(true);
    copy.querySelectorAll('[aria-hidden="true"]').forEach((element) => element.remove());
    return copy.textContent.trim().replace(/\s+/g, " ");
}

const portfolioFilesystem = (() => {
    const home = ["home", "visitor", "portfolio"];
    const directory = (items, target) => ({ kind: "directory", items, target });
    const text = (selector, target) => {
        const sources = Array.from(document.querySelectorAll(selector));
        const contents = sources.map((node) => {
            const line = readPortfolioText(node);
            return node instanceof HTMLAnchorElement ? line + " — " + node.href : line;
        }).join("\n");
        return { kind: "text", sources, bytes: new TextEncoder().encode(contents).length, target };
    };
    const image = (node, bytes) => {
        const extension = node.getAttribute("src").split(".").at(-1);
        return { kind: "image", extension, bytes, target: { image: node } };
    };
    const section = (id) => ({ section: id });
    const huffman = { link: document.querySelector("#project-huffman a") };
    const novaWindows = { link: document.querySelector("#project-nova-windows a") };
    const nova = { nova: true };

    const files = directory({
        ".profile": text("#profile-summary h1, #profile-summary p", section("home")),
        "about.md": text("#about .about-copy p", section("about")),
        "profile.png": image(document.querySelector(".profile-window img"), 360154),
        hobbies: directory({
            breaking: directory({
                "photo_01": image(galleryImages[0], 1466037),
                "photo_02": image(galleryImages[1], 238315),
                "photo_03": image(galleryImages[2], 11153427),
            }, section("hobbies")),
        }, section("hobbies")),
        projects: directory({
            ieee754: directory({
                "README.md": text("#project-ieee754 :is(h3, p)", section("project-ieee754")),
            }, section("project-ieee754")),
            huffman: directory({
                "README.md": text("#project-huffman :is(h3, p, a)", huffman),
            }, huffman),
            "nova-windows": directory({
                "README.md": text("#project-nova-windows :is(h3, p, a)", novaWindows),
            }, novaWindows),
        }, section("projects")),
        nova: directory({
            "README.md": text(".nova-about-copy p", nova),
        }, nova),
        "now.md": text("#current .terminal-list li", section("current")),
        "plans.md": text("#plans .terminal-list li", section("plans")),
        "contacts.txt": text("#contact .actions a, #contact .contact-email", section("contact")),
    }, section("home"));
    const root = directory({ home: directory({ visitor: directory({ portfolio: files }) }) });
    const actualImageName = (name, node) => name.replace(/\.[^.]+$/, "") + "." + node.extension;

    function resolve(path, cwd) {
        if (path === "") throw new PortfolioShellError("No such file or directory");

        const pieces = path === "~" || path.startsWith("~/")
            ? [...home, ...path.slice(1).split("/")]
            : [...(path.startsWith("/") ? [] : cwd), ...path.split("/")];
        const ancestors = [root];
        const parts = [];
        for (const piece of pieces) {
            if (!piece) continue;
            const parent = ancestors.at(-1);
            if (parent.kind !== "directory") throw new PortfolioShellError("Not a directory");
            if (piece === ".") continue;
            if (piece === "..") {
                if (parts.length) {
                    parts.pop();
                    ancestors.pop();
                }
                continue;
            }
            const name = Object.hasOwn(parent.items, piece) ? piece : Object.keys(parent.items).find((key) => {
                const child = parent.items[key];
                return child.kind === "image" && actualImageName(key, child) === piece;
            });
            if (!name) throw new PortfolioShellError("No such file or directory");
            ancestors.push(parent.items[name]);
            parts.push(name);
        }

        const node = ancestors.at(-1);
        if (path.endsWith("/") && node.kind !== "directory") throw new PortfolioShellError("Not a directory");
        return { node, parts };
    }

    function complete(path, cwd, directoriesOnly) {
        if (path === "~" || path === "." || path === "..") return [path + "/"];
        const slash = path.lastIndexOf("/") + 1;
        const prefix = path.slice(0, slash);
        const fragment = path.slice(slash);
        let folder;
        try {
            folder = resolve(prefix || ".", cwd).node;
        } catch (error) {
            if (error instanceof PortfolioShellError) return [];
            throw error;
        }
        if (folder.kind !== "directory") return [];

        const matches = [];
        for (const [name, node] of Object.entries(folder.items)) {
            if ((!fragment.startsWith(".") && name.startsWith(".")) || (directoriesOnly && node.kind !== "directory")) continue;
            const candidate = node.kind === "image" && fragment.includes(".") && !name.startsWith(fragment)
                ? actualImageName(name, node)
                : name;
            if (candidate.startsWith(fragment)) {
                matches.push(prefix + candidate + (node.kind === "directory" ? "/" : ""));
            }
        }
        return matches.sort();
    }

    function promptPath(parts) {
        const inHome = home.every((part, index) => part === parts[index]);
        return inHome ? ["~", ...parts.slice(home.length)].join("/") : "/" + parts.join("/");
    }

    return { home, resolve, complete, promptPath };
})();
