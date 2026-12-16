import { requireUser } from "@/lib/auth";
import { listUsers } from "@/lib/queries";
import { PageHeader } from "@/components/ui";
import { ImportClient } from "@/components/ImportClient";

export default async function ImportPage() {
  const me = await requireUser();
  const users = await listUsers();
  return (
    <>
      <PageHeader title="Import leads" subtitle="Pull prospects from Apollo or upload a CSV. Duplicates (same email or Apollo ID) are skipped." />
      <ImportClient users={users} meId={me.id} apolloConfigured={Boolean(process.env.APOLLO_API_KEY)} />
    </>
  );
}
