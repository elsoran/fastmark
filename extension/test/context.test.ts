import { describe, expect, it } from "vitest";
import { accessibleName, elementContext, looksGenerated, looksUtility, selectorFor } from "../src/content/context";

const box = (el: Element, left: number, top: number, width: number, height: number) => {
  el.getBoundingClientRect = () => ({ left, top, width, height, right: left + width, bottom: top + height, x: left, y: top, toJSON() {} });
};

describe("selectorFor", () => {
  it("follows the selector priority and stays unique", () => {
    document.body.innerHTML = `
      <button data-testid="save" id="save-btn">Save</button>
      <div id="main"><span>One</span><span>Two</span></div>
      <a role="link" aria-label="Home">x</a>
      <div class="card-body css-1x2y3z p-4">A</div><div class="card-body">B</div>
      <ul><li>a</li><li>b</li></ul>`;
    expect(selectorFor(document.querySelector("button")!)).toBe('[data-testid="save"]');
    expect(selectorFor(document.getElementById("main")!)).toBe("#main");
    expect(selectorFor(document.querySelector("a")!)).toBe('[role="link"][aria-label="Home"]');
    const li = document.querySelectorAll("li")[1];
    const s = selectorFor(li);
    expect(document.querySelectorAll(s)).toHaveLength(1);
    expect(document.querySelector(s)).toBe(li);
    const b = document.querySelectorAll(".card-body")[1];
    expect(document.querySelector(selectorFor(b))).toBe(b);
  });

  it("keeps paths through deeply nested markup short", () => {
    const deep = "<div>".repeat(30) + "<section><p>one</p><p>two</p></section>" + "</div>".repeat(30);
    document.body.innerHTML = deep + "<p>three</p>";
    const p = document.querySelectorAll("section p")[1];
    const s = selectorFor(p);
    expect(document.querySelectorAll(s)).toHaveLength(1);
    expect(document.querySelector(s)).toBe(p);
    expect(s.length).toBeLessThan(60);
  });

  it("skips generated ids", () => {
    document.body.innerHTML = `<div id="r1234567"><p>x</p></div>`;
    expect(selectorFor(document.querySelector("div")!)).not.toContain("#r1234567");
  });
});

describe("class heuristics", () => {
  it("flags hashed and utility classes", () => {
    for (const c of ["css-1x2y3z", "sc-bdVaJa", "Button_root__a1B2c", "_3xYz9", "x1234567"]) expect(looksGenerated(c), c).toBe(true);
    for (const c of ["card", "ticket-form", "actions", "nav-item"]) expect(looksGenerated(c), c).toBe(false);
    for (const c of ["p-4", "md:flex", "text-sm", "w-[200px]", "hidden"]) expect(looksUtility(c), c).toBe(true);
    expect(looksUtility("card")).toBe(false);
  });
});

describe("elementContext", () => {
  it("records name, role, text, ancestors and trims HTML", () => {
    document.body.innerHTML = `<form class="ticket-form"><div class="actions"><button data-testid="ticket-save">Save changes</button><script>x</script></div></form>`;
    const ctx = elementContext(document.querySelector("button")!);
    expect(ctx.tag).toBe("button");
    expect(ctx.name).toBe("Save changes");
    expect(ctx.role).toBe("button");
    expect(ctx.ancestors?.slice(0, 2)).toEqual(["div.actions", "form.ticket-form"]);
    expect(ctx.attributes?.["data-testid"]).toBe("ticket-save");
    const big = document.createElement("div");
    big.innerHTML = "<p>" + "x".repeat(5000) + "</p><script>secret()</script>";
    document.body.append(big);
    const c2 = elementContext(big);
    expect(c2.outerHTML!.length).toBeLessThanOrEqual(2048);
    expect(c2.outerHTML).not.toContain("secret()");
  });

  it("computes accessible names from labels", () => {
    document.body.innerHTML = `<label for="s">Subject</label><input id="s">`;
    expect(accessibleName(document.querySelector("input")!)).toBe("Subject");
  });

  it("strips password field values from captured HTML", () => {
    document.body.innerHTML = `<form><input type="password" value="hunter2"></form><input id="pw" type="password" value="secret">`;
    expect(elementContext(document.querySelector("form")!).outerHTML).not.toContain("hunter2");
    expect(elementContext(document.getElementById("pw")!).outerHTML).not.toContain("secret");
  });
});

describe("usefulTarget", () => {
  it("moves a click on a page-sized wrapper to the nearest element inside it", async () => {
    const { usefulTarget } = await import("../src/content/context");
    document.body.innerHTML = `<div id="wrap"><h1 id="title">T</h1><p id="far">P</p><div id="big"></div></div><div id="host"></div>`;
    const wrap = document.getElementById("wrap")!;
    const host = document.getElementById("host")!;
    box(wrap, 0, 0, 1000, 800);
    box(document.getElementById("title")!, 100, 100, 200, 40);
    box(document.getElementById("far")!, 100, 600, 200, 40);
    box(document.getElementById("big")!, 0, 0, 900, 700);
    expect(usefulTarget(wrap, 320, 120, host, 150, 1000, 800).id).toBe("title");
    // Nothing within reach: keep the wrapper.
    expect(usefulTarget(wrap, 800, 350, host, 150, 1000, 800)).toBe(wrap);
    // A normal-sized element is kept as it is.
    const title = document.getElementById("title")!;
    expect(usefulTarget(title, 120, 110, host, 150, 1000, 800)).toBe(title);
  });
});

describe("isBackdrop", () => {
  it("treats an empty full-viewport fixed layer as a backdrop, not a target", async () => {
    const { isBackdrop } = await import("../src/content/context");
    document.body.innerHTML = `<x-mask id="mask" style="position:fixed"></x-mask><div id="shell" style="position:fixed">Text</div><div id="flow"></div><canvas id="c" style="position:fixed"></canvas>`;
    for (const id of ["mask", "shell", "flow", "c"]) box(document.getElementById(id)!, 0, 0, 1000, 800);
    expect(isBackdrop(document.getElementById("mask")!, 1000, 800)).toBe(true);
    expect(isBackdrop(document.getElementById("shell")!, 1000, 800)).toBe(false); // has its own text
    expect(isBackdrop(document.getElementById("flow")!, 1000, 800)).toBe(false); // not positioned
    expect(isBackdrop(document.getElementById("c")!, 1000, 800)).toBe(false); // media
    box(document.getElementById("mask")!, 100, 100, 300, 200);
    expect(isBackdrop(document.getElementById("mask")!, 1000, 800)).toBe(false); // not full-viewport
  });
});
