import { PluginNewThreadComposer } from "@/components/plugin/PluginNewThreadComposer";
import { useImmediateRouteNavigate } from "@/components/ui/app-route-anchor";
import { useCreateThread } from "@/hooks/mutations/thread-runtime-mutations";
import { openThread } from "@/lib/split-layout/openThread";

export function ShowcaseHeroComposer({
  initialPrompt,
  placeholder,
  draftKey,
  focusRequest,
}: {
  initialPrompt: string | undefined;
  placeholder: string;
  draftKey: string;
  focusRequest: number;
}) {
  const navigateRoute = useImmediateRouteNavigate();
  const createThread = useCreateThread();

  return (
    <PluginNewThreadComposer
      initialPrompt={initialPrompt}
      placeholder={placeholder}
      draftKey={draftKey}
      focusRequest={focusRequest}
      onSubmit={async (request) => {
        const thread = await createThread.mutateAsync({
          input: request.input,
          projectId: request.projectId,
          providerId: request.providerId,
          model: request.model,
          reasoningLevel: request.reasoningLevel,
          permissionMode: request.permissionMode,
          ...(request.serviceTier ? { serviceTier: request.serviceTier } : {}),
          executionInputSources: request.executionInputSources,
          environment: request.environment,
        });
        openThread({
          navigate: navigateRoute,
          projectId: thread.projectId ?? request.projectId,
          threadId: thread.id,
        });
      }}
    />
  );
}
