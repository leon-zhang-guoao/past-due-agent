import { useState } from "react";
import {
  CheckCircleIcon,
  ChevronDownIcon,
  CircleIcon,
  Clock3Icon,
  ListTodoIcon,
} from "lucide-react";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import type { DeepAgentsTodo, DeepAgentsTodoPlan } from "./deepagents-todo-plan";

export function DeepAgentsTodoPlanCard({ plan }: { plan: DeepAgentsTodoPlan }) {
  const [open, setOpen] = useState(true);
  const total = plan.todos.length;
  const allComplete = total > 0 && plan.completed === total;

  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      className="w-full max-w-2xl overflow-hidden rounded-md border border-info/25 bg-info-subtle/25"
    >
      <CollapsibleTrigger
        className="group flex w-full items-center justify-between gap-3 px-3 py-2 text-left hover:bg-info-subtle/40"
        aria-label={open ? "Collapse execution plan" : "Expand execution plan"}
      >
        <div className="flex min-w-0 items-center gap-2">
          <ListTodoIcon className="size-4 shrink-0 text-info" />
          <span className="truncate text-[13px] font-medium text-fg">Execution plan</span>
          <span className={`shrink-0 rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
            allComplete ? "bg-success-subtle text-success" : "bg-bg-surface text-fg-muted"
          }`}>
            {plan.completed} of {total} complete
          </span>
        </div>
        <ChevronDownIcon className="size-3.5 shrink-0 text-fg-subtle transition-transform group-data-[state=open]:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent className="border-t border-info/15 px-3 py-2.5">
        <ol className="space-y-2">
          {plan.todos.map((todo, index) => (
            <TodoRow key={`${index}-${todo.content}`} todo={todo} />
          ))}
        </ol>
        {plan.updates > 1 && (
          <p className="mt-2 text-[11px] text-fg-subtle">
            Updated from {plan.updates} plan updates
          </p>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}

function TodoRow({ todo }: { todo: DeepAgentsTodo }) {
  const status = todo.status === "completed"
    ? { label: "Completed", icon: <CheckCircleIcon className="size-4 text-success" /> }
    : todo.status === "in_progress"
      ? { label: "In progress", icon: <Clock3Icon className="size-4 animate-pulse text-info" /> }
      : { label: "Not started", icon: <CircleIcon className="size-4 text-fg-subtle" /> };

  return (
    <li className="flex min-w-0 items-start gap-2 text-[13px] text-fg">
      <span className="mt-0.5 shrink-0" title={status.label}>{status.icon}</span>
      <span className={todo.status === "completed" ? "text-fg-muted line-through" : ""}>
        {todo.content}
      </span>
      {todo.status === "in_progress" && (
        <span className="ml-auto shrink-0 text-[10px] text-info">In progress</span>
      )}
    </li>
  );
}
