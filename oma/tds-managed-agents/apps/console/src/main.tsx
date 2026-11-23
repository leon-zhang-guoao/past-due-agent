import { StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import {
  Navigate,
  RouterProvider,
  createBrowserRouter,
  type RouteObject,
  type UIMatch,
} from "react-router";
import { QueryClientProvider } from "@tanstack/react-query";
// Bundled font (woff2 shipped with the app) so Logo's `[ ]` brackets render
// in JetBrains Mono on first paint — Google Fonts `display=swap` would
// otherwise render the brackets in SF Mono first, then re-render in
// JetBrains Mono when the network fetch resolves, producing a visible
// width shift in the sidebar header.
import "@fontsource-variable/jetbrains-mono";
import "./index.css";
import { AuthProvider } from "./lib/auth";
import { Toaster } from "./components/ui/sonner";
import { WorkspaceAdminRoute } from "./components/WorkspaceAdminRoute";
import { AppShell } from "./components/AppShell";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { queryClient } from "./lib/query-client";
import { Login } from "./pages/Login";
import { Dashboard } from "./pages/Dashboard";
import { WorkspaceSettingsHome } from "./pages/WorkspaceSettingsHome";
import { UsageAnalytics } from "./pages/UsageAnalytics";
import { AgentsList } from "./pages/AgentsList";
import { AgentDetail } from "./pages/AgentDetail";
import { SessionsList } from "./pages/SessionsList";
import { AskOmaHistory } from "./pages/AskOmaHistory";
import { WorkflowRunsList } from "./pages/WorkflowRunsList";
import { WorkflowCatalog } from "./pages/WorkflowCatalog";
import { WorkflowRunDetail } from "./pages/WorkflowRunDetail";
import { FilesList } from "./pages/FilesList";
import { EnvironmentsList } from "./pages/EnvironmentsList";
import { EnvironmentDetail } from "./pages/EnvironmentDetail";
import { VaultsList } from "./pages/VaultsList";
import { VaultDetail } from "./pages/VaultDetail";
import { SkillsList } from "./pages/SkillsList";
import { McpCatalog } from "./pages/McpCatalog";
import { IntegrationsMetabase } from "./pages/IntegrationsMetabase";
import { PaperlessConnections } from "./pages/PaperlessConnections";
import { MemoryStoresList } from "./pages/MemoryStoresList";
import { MemoryStoreDetail } from "./pages/MemoryStoreDetail";
import { ModelCardsList } from "./pages/ModelCardsList";
import { HarnessCatalog } from "./pages/HarnessCatalog";
import { AppsCatalog, AppCatalogDetail, UnattributedSessions } from "./pages/AppsCatalog";
import { ApiKeysList } from "./pages/ApiKeysList";
import { WebhookSubscriptionsList } from "./pages/WebhookSubscriptionsList";
import { CliLogin } from "./pages/CliLogin";
import { RuntimesList } from "./pages/RuntimesList";
import { ConnectRuntime } from "./pages/ConnectRuntime";
import { EvalRunsList } from "./pages/EvalRunsList";
import { EvalRunDetail } from "./pages/EvalRunDetail";
import { EvaluationPlansList } from "./pages/EvaluationPlansList";
import { EvaluationPlanStudio } from "./pages/EvaluationPlanStudio";
import { SandboxesList } from "./pages/SandboxesList";
import { WorkspaceMembers } from "./pages/WorkspaceMembers";
import { OrgDefaults } from "./pages/OrgDefaults";
import { OrganizationWorkspaces } from "./pages/OrganizationWorkspaces";
import { AskOmaSettings } from "./pages/AskOmaSettings";
import { NotificationSettings } from "./pages/NotificationSettings";
import { WorkspaceMigration } from "./pages/WorkspaceAccess";
import { WorkspacePermissions } from "./pages/WorkspacePermissions";
import { UserGuide } from "./pages/UserGuide";
import { SdkReference } from "./pages/SdkReference";
import {
  IntegrationsLinearList,
  IntegrationsLinearWorkspace,
  IntegrationsLinearPublishPage,
  IntegrationsLinearPatInstallPage,
} from "./pages/IntegrationsLinear";
import {
  IntegrationsGitHubList,
  IntegrationsGitHubWorkspace,
  IntegrationsGitHubBindPage,
} from "./pages/IntegrationsGitHub";
import {
  IntegrationsSlackList,
  IntegrationsSlackWorkspace,
  IntegrationsSlackPublishPage,
} from "./pages/IntegrationsSlack";
import { consolePlugins } from "./plugins/registry";
import { useApiQuery } from "./lib/useApiQuery";
import { useWorkspaceRole } from "./hooks/useWorkspaceRole";

function WorkspaceSettingsIndex() {
  const { canManage, authDisabled } = useWorkspaceRole();
  const authInfo = useApiQuery<{ features?: string[] }>("/auth-info");
  const destination = authInfo.data?.features?.includes("membership-management") && !canManage && !authDisabled
    ? "members"
    : "permissions";
  if (canManage || authDisabled) return <WorkspaceSettingsHome />;
  return <Navigate to={destination} replace />;
}

/**
 * Router config. Migrated from declarative `<BrowserRouter><Routes>` to
 * the data router (`createBrowserRouter` + `<RouterProvider>`) so we
 * can use `useMatches()` / per-route `handle` / loaders / actions.
 * Hooks that throw "must be used within a data router" — AppBreadcrumb,
 * future loader-driven pages — now work.
 *
 * Lazy chunks use the data-router-native `lazy:` field, which returns
 * an object with `Component` (and optionally `loader`, `action`,
 * `errorElement` etc). Compared to wrapping `<React.lazy />` in a
 * `<Suspense>`, the data router knows to await the chunk before
 * rendering the route, avoiding a flash of fallback during navigation.
 *
 * Per-route `handle.crumb` publishes a label for AppBreadcrumb. For
 * fixed labels pass a string; for dynamic labels (resource name from
 * the loader) pass a function that reads the match.
 */

const protectedRoutes: RouteObject[] = [
  { index: true, element: <Dashboard />, handle: { crumb: "Explore" } },
  { path: "usage", element: <UsageAnalytics />, handle: { crumb: "Usage" } },
  // Nested route groups so detail pages publish a proper hierarchy
  // through `useMatches()` — `/agents/:id` resolves to
  // [agents-parent, agents/:id], so AppBreadcrumb renders
  // `Agents › Agent` instead of just `Agent` with no link back.
  {
    path: "apps", handle: { crumb: "Apps" }, children: [
      { index: true, element: <WorkspaceAdminRoute><AppsCatalog /></WorkspaceAdminRoute> },
      { path: "unattributed", element: <WorkspaceAdminRoute><UnattributedSessions /></WorkspaceAdminRoute>, handle: { crumb: "Unattributed Sessions" } },
      { path: ":id", element: <WorkspaceAdminRoute><AppCatalogDetail /></WorkspaceAdminRoute>, handle: { crumb: "App" } },
    ],
  },
  {
    path: "agents",
    handle: { crumb: "Agents" },
    children: [
      { index: true, element: <AgentsList /> },
      {
        path: ":id",
        element: <AgentDetail />,
        handle: { crumb: (m: UIMatch) => (m.params.id as string | undefined) ?? "Agent" },
      },
    ],
  },
  {
    path: "sessions",
    handle: { crumb: "Sessions" },
    children: [
      { index: true, element: <SessionsList /> },
      {
        path: ":id",
        handle: { crumb: (m: UIMatch) => (m.params.id as string | undefined) ?? "Session" },
        // SessionDetail lazy-loads — it pulls in ai-elements + Shiki +
        // Streamdown + mermaid + dozens of language defs (~500 kB
        // gzipped). Splitting it out keeps the initial bundle for
        // /agents, /sessions list, etc. under 350 kB.
        lazy: async () => {
          const { SessionDetail } = await import("./pages/SessionDetail");
          return { Component: SessionDetail };
        },
      },
    ],
  },
  { path: "workflow-runs", handle: { crumb: "Workflow Runs" }, children: [
    { index: true, element: <WorkspaceAdminRoute><WorkflowRunsList /></WorkspaceAdminRoute> },
    { path: ":id", element: <WorkspaceAdminRoute><WorkflowRunDetail /></WorkspaceAdminRoute>, handle: { crumb: (m: UIMatch) => (m.params.id as string | undefined) ?? "Workflow Run" } },
  ] },
  { path: "workflow-catalog", element: <WorkspaceAdminRoute><WorkflowCatalog /></WorkspaceAdminRoute>, handle: { crumb: "Workflow Catalog" } },
  {
    path: "artifacts",
    handle: { crumb: "Artifacts" },
    lazy: async () => {
      const { ArtifactsList } = await import("./pages/ArtifactsList");
      return { Component: ArtifactsList };
    },
  },
  { path: "files", element: <FilesList />, handle: { crumb: "Files" } },
  {
    path: "evals",
    handle: { crumb: "Eval Runs" },
    children: [
      { index: true, element: <WorkspaceAdminRoute><EvalRunsList /></WorkspaceAdminRoute> },
      {
        path: ":id",
        element: <WorkspaceAdminRoute><EvalRunDetail /></WorkspaceAdminRoute>,
        handle: { crumb: (m: UIMatch) => (m.params.id as string | undefined) ?? "Eval Run" },
      },
    ],
  },
  { path: "ask-oma", element: <AskOmaHistory />, handle: { crumb: "Ask OMA Activities" } },
  {
    path: "evaluation-plans",
    handle: { crumb: "Evaluation Plans" },
    children: [
      { index: true, element: <WorkspaceAdminRoute><EvaluationPlansList /></WorkspaceAdminRoute> },
      { path: ":id", element: <WorkspaceAdminRoute><EvaluationPlanStudio /></WorkspaceAdminRoute>, handle: { crumb: "Plan Studio" } },
    ],
  },
  {
    path: "environments",
    handle: { crumb: "Environments" },
    children: [
      { index: true, element: <EnvironmentsList /> },
      {
        path: ":id",
        element: <EnvironmentDetail />,
        handle: { crumb: (m: UIMatch) => (m.params.id as string | undefined) ?? "Environment" },
      },
    ],
  },
  { path: "skills", element: <SkillsList />, handle: { crumb: "Skills" } },
  { path: "mcp-catalog", element: <McpCatalog />, handle: { crumb: "Connectors Catalog" } },
  { path: "paperless-connections", element: <Navigate to="/workspace/settings/paperless-connections" replace /> },
  {
    path: "vaults",
    handle: { crumb: "Credential Vaults" },
    children: [
      { index: true, element: <VaultsList /> },
      {
        path: ":id",
        element: <VaultDetail />,
        handle: { crumb: (m: UIMatch) => (m.params.id as string | undefined) ?? "Vault" },
      },
    ],
  },
  {
    path: "memory",
    handle: { crumb: "Memory Stores" },
    children: [
      { index: true, element: <MemoryStoresList /> },
      {
        path: ":id",
        element: <MemoryStoreDetail />,
        handle: { crumb: (m: UIMatch) => (m.params.id as string | undefined) ?? "Memory Store" },
      },
    ],
  },
  { path: "model-cards", element: <ModelCardsList />, handle: { crumb: "Model Cards" } },
  { path: "harnesses", element: <HarnessCatalog />, handle: { crumb: "Harness Catalog" } },
  { path: "api-keys", element: <ApiKeysList />, handle: { crumb: "API Keys" } },
  { path: "webhooks", element: <WorkspaceAdminRoute><WebhookSubscriptionsList /></WorkspaceAdminRoute>, handle: { crumb: "Webhooks" } },
  { path: "notification-settings", element: <Navigate to="/workspace/settings/notifications" replace /> },
  {
    path: "workspace/settings",
    handle: { crumb: "Workspace Settings" },
    children: [
      { index: true, element: <WorkspaceSettingsIndex /> },
      { path: "members", element: <WorkspaceMembers />, handle: { crumb: "Members" } },
      { path: "permissions", element: <WorkspaceAdminRoute><WorkspacePermissions /></WorkspaceAdminRoute>, handle: { crumb: "Permissions" } },
      { path: "paperless-connections", element: <WorkspaceAdminRoute><PaperlessConnections /></WorkspaceAdminRoute>, handle: { crumb: "Paperless Connections" } },
      { path: "ask-oma", element: <WorkspaceAdminRoute><AskOmaSettings /></WorkspaceAdminRoute>, handle: { crumb: "Ask OMA" } },
      { path: "notifications", element: <WorkspaceAdminRoute><NotificationSettings /></WorkspaceAdminRoute>, handle: { crumb: "Notifications" } },
      { path: "access", element: <WorkspaceAdminRoute><WorkspaceMigration /></WorkspaceAdminRoute>, handle: { crumb: "Access Migration" } },
    ],
  },
  { path: "workspace/members", element: <Navigate to="/workspace/settings/members" replace /> },
  { path: "organization", element: <OrgDefaults />, handle: { crumb: "Organization Settings" } },
  { path: "organization/workspaces", element: <OrganizationWorkspaces />, handle: { crumb: "Organization Workspaces" } },
  { path: "user-guide", element: <UserGuide />, handle: { crumb: "User Guide" } },
  { path: "sdk-reference", element: <SdkReference />, handle: { crumb: "SDK Reference" } },
  { path: "runtimes", element: <WorkspaceAdminRoute><RuntimesList /></WorkspaceAdminRoute>, handle: { crumb: "Local Runtimes" } },
  { path: "sandboxes", element: <WorkspaceAdminRoute><SandboxesList /></WorkspaceAdminRoute>, handle: { crumb: "Sandboxes" } },
  {
    path: "integrations",
    handle: { crumb: "Integrations" },
    children: [
      { path: "metabase", element: <WorkspaceAdminRoute><IntegrationsMetabase /></WorkspaceAdminRoute>, handle: { crumb: "Metabase" } },
      {
        path: "linear",
        handle: { crumb: "Linear" },
        children: [
          { index: true, element: <IntegrationsLinearList /> },
          {
            path: "publish",
            element: <IntegrationsLinearPublishPage />,
            handle: { crumb: "Publish" },
          },
          {
            path: "install-pat",
            element: <IntegrationsLinearPatInstallPage />,
            handle: { crumb: "Install PAT" },
          },
          {
            path: "installations/:id",
            element: <IntegrationsLinearWorkspace />,
            handle: { crumb: "Workspace" },
          },
        ],
      },
      {
        path: "github",
        handle: { crumb: "GitHub" },
        children: [
          { index: true, element: <IntegrationsGitHubList /> },
          {
            path: "bind",
            element: <IntegrationsGitHubBindPage />,
            handle: { crumb: "Bind" },
          },
          {
            path: "installations/:id",
            element: <IntegrationsGitHubWorkspace />,
            handle: { crumb: "Workspace" },
          },
        ],
      },
      {
        path: "slack",
        handle: { crumb: "Slack" },
        children: [
          { index: true, element: <IntegrationsSlackList /> },
          {
            path: "publish",
            element: <IntegrationsSlackPublishPage />,
            handle: { crumb: "Publish" },
          },
          {
            path: "installations/:id",
            element: <IntegrationsSlackWorkspace />,
            handle: { crumb: "Workspace" },
          },
        ],
      },
    ],
  },
  // Plugin-contributed routes (hosted-only extensions). Default empty in
  // OSS — hosted deploy overlays plugins/registry.ts to inject billing
  // / etc. PluginRoute keeps the same `{ path, element }` shape that
  // RouteObject expects.
  ...consolePlugins.flatMap((p) => p.routes ?? []),
  { path: "*", element: <Navigate to="/agents" replace /> },
];

const router = createBrowserRouter([
  { path: "login", element: <Login /> },
  { path: "cli/login", element: <CliLogin /> },
  { path: "connect-runtime", element: <WorkspaceAdminRoute><ConnectRuntime /></WorkspaceAdminRoute> },
  {
    element: <AppShell />,
    children: protectedRoutes,
  },
]);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <Suspense fallback={null}>
            <RouterProvider router={router} />
          </Suspense>
        </AuthProvider>
        <Toaster />
      </QueryClientProvider>
    </ErrorBoundary>
  </StrictMode>,
);
