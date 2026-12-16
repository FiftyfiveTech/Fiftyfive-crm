import { notFound } from "next/navigation";
import Link from "next/link";
import { getLead, listUsers } from "@/lib/queries";
import { updateLead } from "@/lib/actions";
import { LeadForm } from "@/components/LeadForm";
import { PageHeader } from "@/components/ui";
import { fullName } from "@/lib/constants";

export default async function EditLeadPage({ params }: { params: { id: string } }) {
  const [lead, users] = await Promise.all([getLead(params.id), listUsers()]);
  if (!lead) notFound();
  return (
    <div className="max-w-4xl">
      <PageHeader title={`Edit ${fullName(lead)}`} actions={<Link href={`/leads/${lead.id}`} className="btn-secondary">Back to lead</Link>} />
      <LeadForm
        action={updateLead.bind(null, lead.id)}
        users={users}
        defaults={{ ...lead, companyName: lead.company?.name, companyDomain: lead.company?.domain, companyCountry: lead.company?.country }}
      />
    </div>
  );
}
