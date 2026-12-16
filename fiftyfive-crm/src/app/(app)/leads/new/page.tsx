import { requireUser } from "@/lib/auth";
import { listUsers } from "@/lib/queries";
import { createLead } from "@/lib/actions";
import { LeadForm } from "@/components/LeadForm";
import { PageHeader } from "@/components/ui";

export default async function NewLeadPage() {
  const me = await requireUser();
  const users = await listUsers();
  return (
    <div className="max-w-4xl">
      <PageHeader title="New lead" />
      <LeadForm action={createLead} users={users} defaults={{ ownerId: me.id }} submitLabel="Create lead" />
    </div>
  );
}
