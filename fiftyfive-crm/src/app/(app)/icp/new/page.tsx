import { requireUser } from "@/lib/auth";
import { listUsers } from "@/lib/queries";
import { PageHeader } from "@/components/ui";
import { IcpBuilder } from "@/components/IcpBuilder";

export default async function NewIcpPage() {
  const me = await requireUser();
  const users = await listUsers();
  return (
    <div className="max-w-6xl">
      <PageHeader title="New ICP list" subtitle="Pick who to target and the hiring signal, preview matches from Apollo, then start the sequence." />
      <IcpBuilder users={users} meId={me.id} apolloConfigured={Boolean(process.env.APOLLO_API_KEY)} />
    </div>
  );
}
