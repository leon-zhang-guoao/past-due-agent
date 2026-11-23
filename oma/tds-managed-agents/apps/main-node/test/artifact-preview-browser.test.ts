import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { chromium } from "@playwright/test";
import Database from "better-sqlite3";
import { strToU8, zipSync } from "fflate";
import { it } from "vitest";
import { NodeSessionArtifactStore } from "../src/lib/node-session-artifacts";

// Run against a disposable SQLite main-node serving a built Console with
// email signup enabled and the preview origin routed to the same listener.
const baseURL = process.env.OMA_PREVIEW_TEST_BASE_URL;
const previewOrigin = process.env.OMA_PREVIEW_TEST_ORIGIN;
const database = process.env.OMA_PREVIEW_TEST_DATABASE;
const outputs = process.env.OMA_PREVIEW_TEST_OUTPUTS;

it.skipIf(!baseURL || !previewOrigin || !database || !outputs)("previews a built ZIP from Session Outputs and saved Artifacts in the real Console", async () => {
  const channel = process.env.OMA_PREVIEW_TEST_BROWSER_CHANNEL;
  const browser = await chromium.launch(channel ? { channel } : {});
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
    const agent = await context.request.post("/v1/agents", { data: { name: "Preview fixture", model: "claude-sonnet-4-6", system: "Fixture" } });
    if (!agent.ok()) throw new Error(`Agent create ${agent.status()} ${await agent.text()}`);
    const agentId = (await agent.json()).id;
    const environment = await context.request.post("/v1/environments", { data: { name: "Preview fixture", config: { type: "cloud" } } });
    if (!environment.ok()) throw new Error(`Environment create ${environment.status()} ${await environment.text()}`);
    const environmentId = (await environment.json()).id;
    const session = await context.request.post("/v1/sessions", { data: { title: "Interactive preview fixture", agent: { id: agentId }, environment_id: environmentId } });
    if (!session.ok()) throw new Error(`Session create ${session.status()} ${await session.text()}`);
    const sessionId = (await session.json()).id;
    const db = new Database(database!, { readonly: true, timeout: 5000 });
    const { tenant_id: tenantId } = db.prepare("SELECT tenant_id FROM sessions WHERE id = ?").get(sessionId) as { tenant_id: string };
    db.close();
    const store = new NodeSessionArtifactStore(outputs!);
    const fixture = zipSync({
      "index.html": strToU8('<link rel="stylesheet" href="assets/style.css"><h1 id="status">Loading</h1><button id="navigate">Navigate frame</button><img alt="Packaged graph" src="assets/chart.svg"><script type="module" src="assets/app.js"></script>'),
      "assets/style.css": strToU8("h1 { color: rgb(11, 85, 125); }"),
      "assets/chart.svg": strToU8('<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="red"/></svg>'),
      "assets/nested/format.js": strToU8('export const format = (value) => "Packaged value " + value;'),
      "assets/data.json": strToU8('{"value":42}'),
      "assets/app.js": strToU8(`
import { format } from "./nested/format.js";
const target = document.querySelector("#status");
document.querySelector("#navigate").onclick = () => {
  window.location.href = "https://preview-external.invalid/navigation";
};
const data = await fetch(new URL("./data.json", import.meta.url)).then(r => r.json());
target.textContent = format(data.value);
try { parent.document.body; } catch { target.dataset.parentBlocked = "true"; }
try { document.cookie; } catch { target.dataset.cookieBlocked = "true"; }
try { await fetch("${baseURL}/v1/me"); } catch { target.dataset.consoleBlocked = "true"; }
try { await fetch("https://preview-external.invalid/probe"); } catch { target.dataset.externalBlocked = "true"; }
`),
    });
    async function collect(filename: string, bytes: Uint8Array) {
      const scope = { tenantId, sessionId, environmentId, sandboxId: "fixture", generation: 1, workId: filename };
      await store.begin({ ...scope, relativePath: filename, size: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
      await store.append(scope, 0, bytes);
      return store.complete(scope);
    }
    const output = await collect("site.zip", fixture);
    const requests: Array<Promise<Record<string, string>>> = [];
    let leakedExternalRequest = false;
    await page.route("https://preview-external.invalid/**", (route) => route.fulfill({ body: "external probe" }));
    page.on("request", (request) => {
      const url = new URL(request.url());
      if (url.hostname === "preview-external.invalid") leakedExternalRequest = true;
      if (url.origin === previewOrigin) requests.push(request.allHeaders());
    });
    await page.goto(`/sessions/${sessionId}?panel=outputs`);
    await page.getByRole("button", { name: "Preview", exact: true }).click({ timeout: 15000 });
    const verifyFrame = async () => {
      const iframe = page.locator('iframe[title="Preview of site.zip"]');
      await iframe.waitFor();
      const content = iframe.contentFrame().locator('iframe[title="Artifact content"]');
      assert.equal(await content.getAttribute("sandbox"), "allow-scripts");
      const frame = content.contentFrame();
      const heading = frame.getByRole("heading", { name: "Packaged value 42" });
      await heading.waitFor();
      await frame.locator("#status[data-external-blocked=true]").waitFor();
      for (const key of ["parent-blocked", "cookie-blocked", "console-blocked", "external-blocked"]) {
        assert.equal(await heading.getAttribute("data-" + key), "true", key);
      }
      assert.equal(await heading.evaluate((el) => getComputedStyle(el).color), "rgb(11, 85, 125)");
      assert.equal(await frame.getByAltText("Packaged graph").evaluate((el: HTMLImageElement) => el.naturalWidth), 32);
      assert.ok(requests.length >= 5);
      assert.ok((await Promise.all(requests)).every(({ cookie, referer }) => !cookie && !referer));
      assert.equal(leakedExternalRequest, false);
      const url = await content.getAttribute("src");
      assert.equal(new URL(url!).origin, previewOrigin);
      return url!;
    };
    const url = await verifyFrame();
    await page.getByRole("button", { name: "Close preview" }).click();
    await page.getByRole("button", { name: "Save to Artifacts" }).click();
    await page.getByRole("link", { name: "Saved to Artifacts" }).click();
    await page.getByRole("heading", { name: "Interactive preview fixture" }).waitFor();
    await page.getByRole("button", { name: "Preview site.zip" }).click();
    assert.notEqual(await verifyFrame(), url);
    await page.getByRole("link", { name: "Download", exact: true }).waitFor();
    const unsafe = await context.request.get(new URL("%2e%2e%2findex.html", url).href);
    assert.equal(unsafe.status(), 404);
    assert.equal((await context.request.get(previewOrigin + "/v1/me")).status(), 404);
    assert.equal((await context.request.get(baseURL! + new URL(url).pathname)).status(), 404);
    const source = await context.request.get(`/v1/sessions/${sessionId}/outputs/artifacts/${output.id}`);
    assert.equal(source.status(), 200);
    assert.deepEqual(await source.body(), Buffer.from(fixture));

    const verifyBlockedNavigation = async (tab: typeof page, frame: typeof page | ReturnType<typeof page.frameLocator>) => {
      const attemptedNavigation = tab.waitForRequest("https://preview-external.invalid/navigation", { timeout: 1000 })
        .then(() => true, () => false);
      await frame.getByRole("button", { name: "Navigate frame" }).click();
      assert.equal(await attemptedNavigation, false, "preview attempted external self-navigation");
    };
    await verifyBlockedNavigation(page, page.frameLocator('iframe[title="Preview of site.zip"]')
      .frameLocator('iframe[title="Artifact content"]'));

    const directTab = await context.newPage();
    await directTab.route("https://preview-external.invalid/**", (route) => route.fulfill({ body: "external probe" }));
    await directTab.goto(url);
    const directFrame = directTab.locator('iframe[title="Artifact content"]');
    await verifyBlockedNavigation(directTab, await directFrame.count() ? directFrame.contentFrame() : directTab);
    await directTab.close();

    const fixtureDb = new Database(database!, { timeout: 5000 });
    try {
      const setMetadata = fixtureDb.prepare("UPDATE sessions SET metadata = ? WHERE id = ?");
      const sessionPath = `/v1/sessions/${sessionId}`;
      const sourcePath = `${sessionPath}/outputs/artifacts/${output.id}`;
      setMetadata.run(JSON.stringify({ internal: true }), sessionId);
      assert.equal((await context.request.get(sessionPath)).status(), 404);
      assert.equal((await context.request.post(sourcePath + "/save")).status(), 404);
      assert.equal((await context.request.post(sourcePath + "/preview")).status(), 404);
      setMetadata.run(JSON.stringify({ internal: true, ask_oma_diagnostic: true }), sessionId);
      assert.equal((await context.request.get(sessionPath)).status(), 200);
      assert.equal((await context.request.post(sourcePath + "/save")).status(), 200);
      assert.equal((await context.request.post(sourcePath + "/preview")).status(), 200);
      setMetadata.run(null, sessionId);
    } finally {
      fixtureDb.close();
    }

    const unbuilt = zipSync({ "src/index.js": strToU8("export const fixture = true;") });
    const unbuiltOutput = await collect("unbuilt.zip", unbuilt);
    const saved = await context.request.post(`/v1/sessions/${sessionId}/outputs/artifacts/${unbuiltOutput.id}/save`);
    assert.equal(saved.status(), 200);
    const unbuiltId = (await saved.json()).id;
    await page.goto(`/artifacts?q=${unbuiltId}`);
    await page.getByRole("button", { name: "Preview unbuilt.zip" }).click();
    const dialog = page.getByRole("dialog", { name: "Artifact preview" });
    await dialog.getByRole("alert").getByText("Preview unavailable.", { exact: false }).waitFor();
    const download = dialog.getByRole("link", { name: "Download", exact: true });
    assert.equal(await download.getAttribute("href"), `/v1/artifacts/${unbuiltId}/download`);
    assert.deepEqual(await (await context.request.get((await download.getAttribute("href"))!)).body(), Buffer.from(unbuilt));
  } finally {
    await browser.close();
  }
});
