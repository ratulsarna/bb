import {
  definePluginApp,
  experimental_lazy,
  experimental_THREAD_INFO_ROW_GROUPS,
  experimental_THREAD_INFO_SECTION_GROUPS,
} from "@get-bb/plugin-sdk/app";
import {
  PullRequestRowMetadata,
  usePullRequestRows,
} from "./ui/PullRequestRowMetadata";
import { usePullRequestSegmentVisible } from "./ui/segment-visibility";

const PullRequestSegmentSummary = experimental_lazy(() =>
  import("./ui/PullRequestContextSegment").then((module) => ({
    default: module.PullRequestSegmentSummary,
  })),
);
const PullRequestSegmentAction = experimental_lazy(() =>
  import("./ui/PullRequestContextSegment").then((module) => ({
    default: module.PullRequestSegmentAction,
  })),
);
const PullRequestContextCardRow = experimental_lazy(() =>
  import("./ui/PullRequestContextCardRow").then((module) => ({
    default: module.PullRequestContextCardRow,
  })),
);
const PullRequestInfoRow = experimental_lazy(() =>
  import("./ui/PullRequestInfoRow").then((module) => ({
    default: module.PullRequestInfoRow,
  })),
);
const PullRequestsContextCardSection = experimental_lazy(() =>
  import("./ui/PullRequestsSection").then((module) => ({
    default: module.PullRequestsContextCardSection,
  })),
);
const PullRequestsInfoSection = experimental_lazy(() =>
  import("./ui/PullRequestsSection").then((module) => ({
    default: module.PullRequestsInfoSection,
  })),
);

export default definePluginApp((app) => {
  app.slots.experimental_threadContextItem({
    id: "pull-request",
    title: "Pull request",
    group: experimental_THREAD_INFO_ROW_GROUPS.pullRequest,
    order: 10,
    banner: {
      summary: PullRequestSegmentSummary,
      action: PullRequestSegmentAction,
      useVisible: usePullRequestSegmentVisible,
    },
    card: { row: PullRequestContextCardRow },
  });
  app.slots.experimental_threadContextItem({
    id: "pull-requests",
    title: "Pull requests",
    group: experimental_THREAD_INFO_SECTION_GROUPS.related,
    order: 25,
    card: { section: PullRequestsContextCardSection },
  });
  app.slots.experimental_threadInfoRow({
    id: "pull-request",
    group: experimental_THREAD_INFO_ROW_GROUPS.pullRequest,
    order: 10,
    component: PullRequestInfoRow,
  });
  app.slots.experimental_threadInfoSection({
    id: "pull-requests",
    group: experimental_THREAD_INFO_SECTION_GROUPS.related,
    order: 35,
    component: PullRequestsInfoSection,
  });
  app.slots.experimental_threadRowMetadata({
    id: "pull-request",
    useData: usePullRequestRows,
    component: PullRequestRowMetadata,
  });
});
