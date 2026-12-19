import { requireUser } from "@/lib/auth";
import { listUsers } from "@/lib/queries";
import { PageHeader } from "@/components/ui";
import { IcpBuilder } from "@/components/IcpBuilder";
import { WORKSPACE_INFO } from "@/lib/constants";

export default async function NewIcpPage({ searchParams }: { searchParams: { ai?: string } }) {
  const me = await requireUser();
  const users = await listUsers();
  return (
    <div className="max-w-6xl">
      <PageHeader title="New ICP list" subtitle={`${WORKSPACE_INFO[me.workspace].full} · describe your ideal customer to Claude, or pick the filters yourself, preview matches from Apollo, then start the sequence.`} />
      <IcpBuilder
        users={users.filter((u) => u.status === "ACTIVE" && (u.role === "ADMIN" || u.workspaces.includes(me.workspace)))}
        meId={me.id}
        workspace={me.workspace}
        focusAi={searchParams.ai === "1"}
        claudeReady={Boolean(process.env.ANTHROPIC_API_KEY)}
        apolloConfigured={Boolean(process.env.APOLLO_API_KEY)}
      />
    </div>
  );
}
