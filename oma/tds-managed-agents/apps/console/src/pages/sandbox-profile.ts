export interface SandboxProfile {
  name: string;
  source: string;
  executionUser: string;
  filesystem: string;
  interfaces: string[];
  services: string[];
}

/** A catalog is descriptive only: resolving it never contacts a sandbox. */
export function sandboxProfileForImage(image: string | undefined): SandboxProfile | null {
  if (!image || !/^ghcr\.io\/agent-infra\/sandbox(?:[:@]|$)/.test(image)) return null;
  return {
    name: "AIO Sandbox",
    source: "Trusted image profile (not a live sandbox inspection)",
    executionUser: "Unknown — declare or verify this image profile before relying on it",
    filesystem: "Unified workspace shared by browser, shell, and file operations",
    interfaces: ["Shell", "Files", "Browser/Chrome", "VNC", "VS Code", "Jupyter"],
    services: ["MCP browser", "MCP file", "MCP shell", "MCP markitdown"],
  };
}
