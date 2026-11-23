import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { chromium } from "@playwright/test";
import Database from "better-sqlite3";
import { strToU8, zipSync } from "fflate";
import { it } from "vitest";
import { OpenMA } from "../../../packages/sdk/src/index";
import { NodeSessionArtifactStore } from "../src/lib/node-session-artifacts";

// Run against a disposable SQLite main-node serving its Console and Showcase.
const baseURL = process.env.OMA_PREVIEW_TEST_BASE_URL;
const database = process.env.OMA_PREVIEW_TEST_DATABASE;
const outputs = process.env.OMA_PREVIEW_TEST_OUTPUTS;

it.skipIf(!baseURL || !database || !outputs)("previews a collected Session Bundle on the OMA origin", async () => {
  const browser = await chromium.launch(process.env.OMA_PREVIEW_TEST_BROWSER_CHANNEL
    ? { channel: process.env.OMA_PREVIEW_TEST_BROWSER_CHANNEL }
    : {});
  try {
    const context = await browser.newContext({ baseURL, viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    await page.goto("/login");
    await page.getByRole("button", { name: "Sign up" }).click();
    await page.getByPlaceholder("Your name").fill("Preview Test");
    await page.getByPlaceholder("you@example.com").fill(`preview-${Date.now()}@test.example`);
    await page.getByPlaceholder("Min 8 characters").fill("fixture-password-42");
    await page.getByRole("button", { name: "Create account" }).click();
    await page.waitForURL("**/");

    const agentResponse = await context.request.post("/v1/agents", {
      data: { name: "Preview fixture", model: "claude-sonnet-4-6", system: "Fixture" },
    });
    assert.equal(agentResponse.ok(), true);
    const agentId = (await agentResponse.json()).id as string;
    const environmentResponse = await context.request.post("/v1/environments", {
      data: { name: "Preview fixture", config: { type: "cloud" } },
    });
    assert.equal(environmentResponse.ok(), true);
    const environmentId = (await environmentResponse.json()).id as string;
    const sessionResponse = await context.request.post("/v1/sessions", {
      data: { title: "Same-origin preview fixture", agent: { id: agentId }, environment_id: environmentId },
    });
    assert.equal(sessionResponse.ok(), true);
    const sessionId = (await sessionResponse.json()).id as string;
    const db = new Database(database!, { readonly: true, timeout: 5000 });
    const { tenant_id: tenantId } = db.prepare("SELECT tenant_id FROM sessions WHERE id = ?").get(sessionId) as { tenant_id: string };
    db.close();

    const site = zipSync({
      "index.html": strToU8('<link rel="stylesheet" href="assets/style.css"><img alt="Packaged graph" src="assets/chart.svg"><h1 id="status">Loading</h1><script type="module" src="assets/app.js"></script>'),
      "assets/style.css": strToU8("h1 { color: rgb(11, 85, 125); }"),
      "assets/chart.svg": strToU8('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="red"/></svg>'),
      "assets/data.json": strToU8('{"value":42}'),
      "assets/app.js": strToU8(`
        const status = document.querySelector("#status");
        const data = await fetch(new URL("./data.json", import.meta.url)).then((response) => response.json());
        status.textContent = "Packaged value " + data.value;
        status.dataset.parentBlocked = (() => { try { return parent.document.body ? "false" : "false"; } catch { return "true"; } })();
        let cookieBlocked = true;
        try { cookieBlocked = document.cookie === ""; } catch {}
        status.dataset.cookieBlocked = String(cookieBlocked);
        try { await fetch("${new URL(baseURL!).origin}/v1/sessions"); status.dataset.consoleBlocked = "false"; }
        catch { status.dataset.consoleBlocked = "true"; }
        try { await fetch("https://preview-external.invalid/probe"); status.dataset.externalBlocked = "false"; }
        catch { status.dataset.externalBlocked = "true"; }
      `),
    });
    const store = new NodeSessionArtifactStore(outputs!);
    const scope = { tenantId, sessionId, environmentId, sandboxId: "fixture", generation: 1, workId: "preview-fixture" };
    const { createHash } = await import("node:crypto");
    await store.begin({ ...scope, relativePath: "site.zip", size: site.length, sha256: createHash("sha256").update(site).digest("hex") });
    await store.append(scope, 0, site);
    const artifact = await store.complete(scope);
    const previewResponse = await context.request.post(
      `/v1/sessions/${sessionId}/outputs/artifacts/${artifact.id}/preview`,
      { data: {} },
    );
    assert.equal(previewResponse.status(), 200, await previewResponse.text());

    let leakedExternalRequest = false;
    const previewRequestOrigins = new Set<string>();
    page.on("request", (request) => {
      if (request.url().includes("/__artifact-preview/")) previewRequestOrigins.add(new URL(request.url()).origin);
    });
    await page.route("https://preview-external.invalid/**", async (route) => {
      leakedExternalRequest = true;
      await route.fulfill({ body: "external" });
    });
    await page.goto(`/sessions/${sessionId}?panel=outputs`);
    await page.getByRole("link", { name: "site.zip" }).waitFor();
    await page.getByRole("button", { name: "Save to Artifacts" }).click({ timeout: 15000 });
    const savedLink = page.getByRole("link", { name: "Saved to Artifacts" });
    await savedLink.waitFor();
    const savedHref = await savedLink.getAttribute("href");
    assert.ok(savedHref);
    const savedId = new URL(savedHref, baseURL).searchParams.get("q");
    assert.ok(savedId);
    await page.getByRole("button", { name: "Preview", exact: true }).click({ timeout: 15000 });
    const wrapper = page.locator('iframe[title="Preview of site.zip"]');
    await wrapper.waitFor();
    const embedded = wrapper.contentFrame().locator('iframe[title="Artifact content"]');
    assert.equal(await embedded.getAttribute("sandbox"), "allow-scripts");
    const frame = embedded.contentFrame();
    const heading = frame.getByRole("heading", { name: "Packaged value 42" });
    await heading.waitFor();
    for (const key of ["parent-blocked", "cookie-blocked", "console-blocked", "external-blocked"]) {
      assert.equal(await heading.getAttribute(`data-${key}`), "true", key);
    }
    assert.equal(await heading.evaluate((element) => getComputedStyle(element).color), "rgb(11, 85, 125)");
    assert.equal(await frame.getByAltText("Packaged graph").evaluate((element: HTMLImageElement) => element.naturalWidth), 32);
    assert.equal(leakedExternalRequest, false);
    assert.deepEqual([...previewRequestOrigins], [new URL(baseURL!).origin]);

    const cookieHeader = (await context.cookies()).map(({ name, value }) => `${name}=${value}`).join("; ");
    const sdk = new OpenMA({
      bearer: "cookie-auth-placeholder",
      baseUrl: baseURL,
      activeTenantId: tenantId,
      fetch: (input, init) => {
        const headers = new Headers(init?.headers);
        headers.delete("authorization");
        headers.set("cookie", cookieHeader);
        return fetch(input, { ...init, headers });
      },
      maxRetries: 0,
    });
    const grant = await sdk.sessions.outputs.previewArtifact(sessionId, artifact.id);
    assert.equal(new URL(grant.url).origin, new URL(baseURL!).origin);
    assert.ok(Date.parse(grant.expires_at) > Date.now());
    const grantPath = new URL(grant.url).pathname.replace(/\/$/, "");
    assert.equal((await context.request.get(`${grantPath}/file/assets/missing.js`)).status(), 404);
    assert.equal((await context.request.get(`${grantPath}/file/%2e%2e/index.html`)).status(), 404);
    assert.equal((await context.request.post(grantPath)).status(), 404);
    const grantPage = await context.newPage();
    await grantPage.goto(grant.url);
    assert.equal(new URL(grantPage.url()).origin, new URL(baseURL!).origin);

    // Exercise the same preview from the restored library after removing its
    // source execution state.
    const savedGrant = await sdk.artifacts.preview(savedId);
    assert.equal(new URL(savedGrant.url).origin, new URL(baseURL!).origin);

    await rm(outputs!, { recursive: true, force: true });
    const writableDb = new Database(database!, { timeout: 5000 });
    writableDb.pragma("foreign_keys = OFF");
    writableDb.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);
    writableDb.close();

    await page.goto(savedHref);
    await page.getByRole("button", { name: "Preview", exact: true }).click();
    const savedWrapper = page.locator('iframe[title="Preview of site.zip"]');
    const savedDocument = savedWrapper.contentFrame().locator('iframe[title="Artifact content"]');
    const savedHeading = savedDocument.contentFrame().getByRole("heading", { name: "Packaged value 42" });
    await savedHeading.waitFor();
    for (const key of ["parent-blocked", "cookie-blocked", "console-blocked", "external-blocked"]) {
      assert.equal(await savedHeading.getAttribute(`data-${key}`), "true", `saved preview ${key}`);
    }
    assert.equal(await savedHeading.evaluate((element) => getComputedStyle(element).color), "rgb(11, 85, 125)");
    assert.equal(await savedDocument.contentFrame().getByAltText("Packaged graph").evaluate((element: HTMLImageElement) => element.naturalWidth), 32);
    assert.ok(await page.getByRole("link", { name: "Download site.zip" }).count() > 0);

    assert.deepEqual([...previewRequestOrigins], [new URL(baseURL!).origin]);

    const showcaseResponse = await page.goto("/showcase/");
    assert.equal(showcaseResponse?.status(), 200);
    assert.match(await page.title(), /Open Managed Agents/);
    assert.ok(await page.locator('link[rel="stylesheet"]').count() > 0);
    assert.ok(await page.getByRole("link", { name: /Showcases/ }).count() > 0);
    await context.close();
  } finally {
    await browser.close();
  }
});
