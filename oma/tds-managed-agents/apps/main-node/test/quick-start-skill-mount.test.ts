import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LocalSubprocessSandbox } from "@open-managed-agents/sandbox/adapters/local-subprocess";
import { InMemoryKvStore } from "@open-managed-agents/kv-store/adapters/in-memory";
import { InMemoryBlobStore } from "@open-managed-agents/blob-store/adapters/in-memory";
import { getSkillFiles, resolveCustomSkills } from "../../agent/src/harness/skills.js";
import { mountSkillFiles } from "../src/lib/skill-file-mounter.js";

describe("Quick Start skill packages", () => {
  it("writes one supporting file under the sandbox home", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "oma-quick-start-skill-"));
    const sandbox = new LocalSubprocessSandbox({ workdir });
    try {
      const path = `${sandbox.getHomeDir()}/.skills/demo/scripts/run.py`;
      const writtenPath = await sandbox.writeFileBytes(path, new TextEncoder().encode("script"));
      expect(writtenPath).toBe(path);
      expect(await readFile(path, "utf8")).toBe("script");
    } finally {
      await sandbox.destroy();
    }
  });

  it("makes the complete versioned package readable at the advertised path", async () => {
    const workdir = await mkdtemp(join(tmpdir(), "oma-quick-start-skill-"));
    const sandbox = new LocalSubprocessSandbox({ workdir });
    try {
      const kv = new InMemoryKvStore();
      const blob = new InMemoryBlobStore();
      const files = [
        { filename: "SKILL.md", bytes: new TextEncoder().encode("---\nname: demo\ndescription: Mount fixture\n---\nRead scripts/run.py and assets/nested/data.bin.") },
        { filename: "scripts/run.py", bytes: new TextEncoder().encode("print('skill-script-ok')") },
        { filename: "assets/nested/data.bin", bytes: new Uint8Array([0, 255, 128, 10]) },
      ];
      await kv.put("t:test:skill:demo", JSON.stringify({ name: "demo", latest_version: "1" }));
      await kv.put("t:test:skillver:demo:1", JSON.stringify({ files: files.map(({ filename }) => ({ filename })), metadata: { name: "demo", description: "Mount fixture" } }));
      for (const file of files) await blob.put(`t/test/skills/demo/1/${file.filename}`, file.bytes);
      const bindings = [{ skill_id: "demo", type: "custom", version: "1" }];
      const root = `${sandbox.getHomeDir()}/.skills`;
      const reminders = await resolveCustomSkills(bindings, kv as never, blob as never, "test", { mountRoot: root });
      expect(reminders[0].system_prompt_addition).toContain(`${root}/demo/SKILL.md`);
      const packages = await getSkillFiles(bindings, kv as never, blob as never, "test");
      expect(packages[0].files.map((file) => file.filename)).toEqual(files.map((file) => file.filename));
      const mounted = await mountSkillFiles({ sandbox, skillDir: `${root}/demo`, files: packages[0].files });
      expect(mounted).toHaveLength(files.length);
      for (const file of files) {
        expect(new Uint8Array(await readFile(`${root}/demo/${file.filename}`))).toEqual(file.bytes);
        expect(await sandbox.readFileBytes(`${root}/demo/${file.filename}`)).toEqual(file.bytes);
      }
      expect(await sandbox.exec("cat .skills/demo/scripts/run.py")).toBe("print('skill-script-ok')");
    } finally {
      await sandbox.destroy();
      await rm(workdir, { recursive: true, force: true });
    }
  });
});
