import { useMemo, useState } from "react";
import type { PluginPendingInteractionProps } from "@get-bb/plugin-sdk/app";
import { Button } from "@/components/ui/button";
import { QuestionForm } from "@/components/ui/question-form";
import { interactionPayloadSchema } from "./src/contracts.js";

export default function AskUserQuestionInteraction({
  interaction,
  submit,
  cancel,
}: PluginPendingInteractionProps) {
  const parsed = useMemo(
    () => interactionPayloadSchema.safeParse(interaction.payload),
    [interaction.payload],
  );
  const questions = useMemo(
    () =>
      parsed.success
        ? parsed.data.questions.map((question) => ({
            ...question,
            required: true,
          }))
        : [],
    [parsed],
  );
  const [busy, setBusy] = useState(false);
  const handleCancel = () => {
    void cancel().catch(() => {});
  };
  if (!parsed.success) {
    return (
      <div className="space-y-3">
        <p className="text-sm text-muted-foreground">
          This question could not be displayed.
        </p>
        <Button type="button" variant="outline" onClick={handleCancel}>
          Cancel
        </Button>
      </div>
    );
  }
  return (
    <QuestionForm
      key={interaction.id}
      draftKey={`${interaction.threadId}:${interaction.id}`}
      questions={questions}
      disabled={busy}
      cancelDisabled={busy}
      onSubmit={(answers) => {
        setBusy(true);
        return submit({ answers }).finally(() => setBusy(false));
      }}
      onCancel={cancel}
    />
  );
}
