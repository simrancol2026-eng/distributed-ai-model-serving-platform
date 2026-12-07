import { createFileRoute } from "@tanstack/react-router";
import { PageTitle, Shell } from "@/components/nexus/Shell";
import { WorkspaceScreen } from "@/components/nexus/screens";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const Route = createFileRoute("/workspace")({
  // ?task=<id> lets a saved task be reopened directly, e.g. from a link on another device.
  validateSearch: (search: Record<string, unknown>): { task?: string } => {
    const task = search["task"];
    return typeof task === "string" && UUID.test(task) ? { task } : {};
  },
  head: () => ({
    meta: [
      { title: "My Tasks — NEXUS AI" },
      {
        name: "description",
        content:
          "Saved inference tasks that keep running after you close the page, available from any signed-in device.",
      },
      { property: "og:title", content: "My Tasks — NEXUS AI" },
      { property: "og:type", content: "website" },
    ],
  }),
  component: Page,
});

function Page() {
  const { task } = Route.useSearch();
  const navigate = Route.useNavigate();
  return (
    <Shell>
      <PageTitle eyebrow="Workspace" title="My Tasks" />
      <WorkspaceScreen
        selected={task}
        onSelect={(id) => void navigate({ search: id ? { task: id } : {}, replace: !id })}
      />
    </Shell>
  );
}
