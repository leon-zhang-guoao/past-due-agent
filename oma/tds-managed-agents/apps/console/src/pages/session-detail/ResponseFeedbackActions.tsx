import { useState } from "react";
import { ThumbsDownIcon, ThumbsUpIcon } from "lucide-react";
import { toast } from "sonner";
import type { SessionResponseFeedback, SessionResponseFeedbackInput } from "@open-managed-agents/api-types";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Textarea } from "@/components/ui/textarea";
import { useApi } from "../../lib/api";

export function ResponseFeedbackActions({
  sessionId,
  responseSeq,
  feedback,
  onSaved,
}: {
  sessionId: string;
  responseSeq: number;
  feedback: SessionResponseFeedback | null;
  onSaved: (feedback: SessionResponseFeedback) => void;
}) {
  const { api } = useApi();
  const [saving, setSaving] = useState(false);
  const [editingReason, setEditingReason] = useState(false);
  const [reason, setReason] = useState("");
  const reasonLabel = feedback?.reason ? "Edit feedback reason" : "Add feedback reason";

  async function save(input: SessionResponseFeedbackInput) {
    if (saving) return;
    setSaving(true);
    try {
      const saved = await api<SessionResponseFeedback>(
        `/v1/sessions/${encodeURIComponent(sessionId)}/response-feedback/${responseSeq}`,
        { method: "PUT", body: JSON.stringify(input), quiet: true },
      );
      onSaved(saved);
      setEditingReason(false);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save feedback");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div role="group" aria-label="Response feedback" className="flex items-center gap-0.5">
      {([
        { rating: "helpful", label: "Helpful response", Icon: ThumbsUpIcon },
        { rating: "unhelpful", label: "Unhelpful response", Icon: ThumbsDownIcon },
      ] as const).map(({ rating, label, Icon }) => {
        const selected = feedback?.rating === rating;
        return (
          <Button key={rating} type="button" variant={selected ? "secondary" : "ghost"} size="icon-sm"
            className={`size-5 ${selected ? "text-fg" : "text-fg-subtle"}`}
            aria-label={label} title={label} aria-pressed={selected} disabled={saving}
            onClick={() => void save({ rating })}>
            <Icon className="size-3" />
          </Button>
        );
      })}
      {feedback && (
        <Popover open={editingReason} onOpenChange={(open) => {
          if (saving) return;
          if (open) setReason(feedback.reason ?? "");
          setEditingReason(open);
        }}>
          <PopoverTrigger asChild>
            <Button type="button" variant="ghost" size="sm" className="h-5 px-1 text-[11px]" disabled={saving} aria-label={reasonLabel}>
              {feedback.reason ? "Edit reason" : "Add reason"}
            </Button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-72">
            <form className="space-y-2" onSubmit={(event) => {
              event.preventDefault();
              void save({ rating: feedback.rating, reason });
            }}>
              <label htmlFor={`feedback-reason-${sessionId}-${responseSeq}`} className="text-xs font-medium">Feedback reason</label>
              <Textarea id={`feedback-reason-${sessionId}-${responseSeq}`} rows={3} maxLength={4000}
                value={reason} onChange={(event) => setReason(event.target.value)} disabled={saving} />
              <div className="flex justify-end gap-2">
                <Button type="button" variant="ghost" size="sm" disabled={saving} onClick={() => setEditingReason(false)}>Cancel</Button>
                <Button type="submit" size="sm" disabled={saving}>Save reason</Button>
              </div>
            </form>
          </PopoverContent>
        </Popover>
      )}
    </div>
  );
}
