import { useMemo, useState } from "react";
import { Trash2Icon, UsersIcon } from "lucide-react";

import { DataTable, type ColumnDef } from "../components/DataTable";
import { Modal } from "../components/Modal";
import { RowActionsMenu } from "../components/RowActionsMenu";
import { Select, SelectOption } from "../components/Select";
import { setActiveTenantId, useApi } from "../lib/api";
import { useApiQuery } from "../lib/useApiQuery";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";

type TenantRole = "owner" | "admin" | "operator" | "member";

interface WorkspaceMember {
  user_id: string;
  name: string;
  email: string;
  role: TenantRole;
  created_at: number;
}

interface MembersResponse {
  data: WorkspaceMember[];
  tenant_id: string;
  current_user_id: string;
  current_user_role: TenantRole;
}

export function WorkspaceMembers() {
  const { api } = useApi();
  const { data, isLoading, refetch } = useApiQuery<MembersResponse>(
    "/v1/tenants/current/members",
  );
  const [addOpen, setAddOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<TenantRole>("member");
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");

  const actorRole = data?.current_user_role ?? "member";
  const canInvite = actorRole === "owner" || actorRole === "admin";

  const updateRole = async (member: WorkspaceMember, nextRole: TenantRole) => {
    if (nextRole === member.role) return;
    setWorking(true);
    try {
      await api(`/v1/tenants/current/members/${encodeURIComponent(member.user_id)}`, {
        method: "PATCH",
        body: JSON.stringify({ role: nextRole }),
      });
      await refetch();
    } finally {
      setWorking(false);
    }
  };

  const remove = async (member: WorkspaceMember) => {
    if (!confirm(`Remove ${member.email} from this workspace?`)) return;
    setWorking(true);
    try {
      await api(`/v1/tenants/current/members/${encodeURIComponent(member.user_id)}`, {
        method: "DELETE",
      });
      if (member.user_id === data?.current_user_id) {
        setActiveTenantId(null);
        window.location.reload();
        return;
      }
      await refetch();
    } finally {
      setWorking(false);
    }
  };

  const add = async () => {
    if (working) return;
    setWorking(true);
    setError("");
    try {
      await api("/v1/tenants/current/members", {
        method: "POST",
        body: JSON.stringify({ email, role }),
      });
      setAddOpen(false);
      setEmail("");
      setRole("member");
      await refetch();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add member");
    } finally {
      setWorking(false);
    }
  };

  const columns = useMemo<ColumnDef<WorkspaceMember>[]>(() => [
    {
      id: "member",
      accessorKey: "name",
      header: "Member",
      enableHiding: false,
      cell: ({ row }) => (
        <div>
          <div className="flex items-center gap-2 font-medium text-fg">
            <span>{row.original.name || row.original.email}</span>
            {row.original.user_id === data?.current_user_id && (
              <Badge variant="outline">You</Badge>
            )}
          </div>
          <div className="text-xs text-fg-muted">{row.original.email}</div>
        </div>
      ),
    },
    {
      id: "role",
      accessorKey: "role",
      header: "Role",
      cell: ({ row }) => {
        const target = row.original;
        const canEdit = target.role !== "owner" && (actorRole === "owner" || (actorRole === "admin" && target.role !== "admin"));
        if (!canEdit) return <RoleBadge role={target.role} />;
        return (
          <Select
            value={target.role}
            onValueChange={(value) => void updateRole(target, value as TenantRole)}
            disabled={working}
            className="w-32"
          >
            <SelectOption value="member">Member</SelectOption>
            <SelectOption value="operator">Operator</SelectOption>
            {actorRole === "owner" && <SelectOption value="admin">Admin</SelectOption>}
          </Select>
        );
      },
    },
    {
      id: "id",
      accessorKey: "user_id",
      header: "ID",
      cell: ({ row }) => (
        <code className="block max-w-56 truncate text-xs text-fg-muted" title={row.original.user_id}>
          {row.original.user_id}
        </code>
      ),
    },
    {
      id: "joined",
      accessorKey: "created_at",
      header: "Joined",
      cell: ({ row }) => (
        <span className="text-xs text-fg-muted">
          {new Date(Number(row.original.created_at)).toLocaleDateString()}
        </span>
      ),
    },
    {
      id: "actions",
      header: "",
      enableHiding: false,
      size: 56,
      cell: ({ row }) => {
        const target = row.original;
        const canRemove = target.role !== "owner" && (actorRole === "owner" || (actorRole === "admin" && target.role !== "admin"));
        return canRemove ? (
          <RowActionsMenu
            label={`Actions for ${target.email}`}
            actions={[{
              label: "Remove",
              icon: <Trash2Icon className="size-4" />,
              destructive: true,
              disabled: working,
              onSelect: () => void remove(target),
            }]}
          />
        ) : null;
      },
    },
  ], [actorRole, data?.current_user_id, working]);

  return (
    <DataTable
      subtitle="Control who can access this workspace and what they can administer."
      createLabel={canInvite ? "+ Add member" : undefined}
      onCreate={canInvite ? () => setAddOpen(true) : undefined}
      columns={columns}
      data={data?.data ?? []}
      getRowId={(member) => member.user_id}
      loading={isLoading}
      emptyTitle="No workspace members"
      emptySubtitle="Add an existing TD SYNNEX user to this workspace."
      emptyIcon={<UsersIcon className="size-9" />}
    >
      <Modal
        open={addOpen}
        onClose={() => setAddOpen(false)}
        title="Add workspace member"
        subtitle="The user must already have signed in with a @tdsynnex.com account."
        footer={(
          <>
            <Button variant="outline" onClick={() => setAddOpen(false)}>Cancel</Button>
            <Button onClick={() => void add()} disabled={working || !email.trim()}>
              {working ? "Adding..." : "Add member"}
            </Button>
          </>
        )}
      >
        <div className="space-y-4">
          <div className="space-y-1.5">
            <label htmlFor="member-email" className="text-sm font-medium text-fg">Corporate email</label>
            <Input
              id="member-email"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="name@tdsynnex.com"
              autoFocus
            />
          </div>
          <div className="space-y-1.5">
            <label className="text-sm font-medium text-fg">Role</label>
            <Select value={role} onValueChange={(value) => setRole(value as TenantRole)}>
              <SelectOption value="member">Member - create and manage own resources</SelectOption>
              <SelectOption value="operator">Operator - create, update, and archive resources</SelectOption>
              {actorRole === "owner" && (
                <SelectOption value="admin">Admin - manage resources and Member/Operator access</SelectOption>
              )}
            </Select>
          </div>
          {error && <p className="text-sm text-danger">{error}</p>}
        </div>
      </Modal>
    </DataTable>
  );
}

function RoleBadge({ role }: { role: TenantRole }) {
  return (
    <Badge variant={role === "owner" ? "default" : "outline"} className="capitalize">
      {role}
    </Badge>
  );
}
