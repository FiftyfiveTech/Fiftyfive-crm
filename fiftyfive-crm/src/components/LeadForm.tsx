"use client";

import { useFormState, useFormStatus } from "react-dom";
import { REGIONS, SERVICE_LINES, SOURCES, STAGES } from "@/lib/constants";
import type { FormState } from "@/lib/actions";

type Defaults = Partial<{
  firstName: string; lastName: string | null; title: string | null; email: string | null; phone: string | null;
  linkedinUrl: string | null; companyName: string | null; companyDomain: string | null; companyCountry: string | null;
  region: string; serviceLine: string; stage: string; source: string; dealValue: number | null;
  hiringFor: string | null; ownerId: string | null;
}>;

function Submit({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return <button className="btn-primary" disabled={pending}>{pending ? "Saving…" : label}</button>;
}

export function LeadForm({
  action,
  users,
  defaults = {},
  submitLabel = "Save lead",
}: {
  action: (prev: FormState, fd: FormData) => Promise<FormState>;
  users: { id: string; name: string }[];
  defaults?: Defaults;
  submitLabel?: string;
}) {
  const [state, formAction] = useFormState(action, undefined);
  const v = (x: unknown) => (x == null ? "" : String(x));
  return (
    <form action={formAction} className="space-y-6">
      <section className="card p-5">
        <h2 className="mb-4 text-sm font-semibold">Contact</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field name="firstName" label="First name *" defaultValue={v(defaults.firstName)} required />
          <Field name="lastName" label="Last name" defaultValue={v(defaults.lastName)} />
          <Field name="title" label="Job title" defaultValue={v(defaults.title)} placeholder="CTO, VP Engineering…" />
          <Field name="email" label="Email" type="email" defaultValue={v(defaults.email)} />
          <Field name="phone" label="Phone" defaultValue={v(defaults.phone)} />
          <Field name="linkedinUrl" label="LinkedIn URL" defaultValue={v(defaults.linkedinUrl)} />
        </div>
      </section>
      <section className="card p-5">
        <h2 className="mb-4 text-sm font-semibold">Company</h2>
        <div className="grid gap-4 sm:grid-cols-3">
          <Field name="companyName" label="Company" defaultValue={v(defaults.companyName)} />
          <Field name="companyDomain" label="Website / domain" defaultValue={v(defaults.companyDomain)} placeholder="acme.com" />
          <Field name="companyCountry" label="Country" defaultValue={v(defaults.companyCountry)} />
        </div>
      </section>
      <section className="card p-5">
        <h2 className="mb-4 text-sm font-semibold">Deal</h2>
        <div className="grid gap-4 sm:grid-cols-3">
          <Select name="region" label="Region" options={REGIONS} defaultValue={v(defaults.region) || "MIDDLE_EAST"} />
          <Select name="serviceLine" label="Service line" options={SERVICE_LINES} defaultValue={v(defaults.serviceLine) || "STAFF_AUGMENTATION"} />
          <Select name="stage" label="Stage" options={STAGES} defaultValue={v(defaults.stage) || "NEW"} />
          <Select name="source" label="Source" options={SOURCES} defaultValue={v(defaults.source) || "OUTBOUND"} />
          <Field name="dealValue" label="Est. deal value (USD)" type="number" min={0} defaultValue={v(defaults.dealValue)} />
          <Select
            name="ownerId"
            label="Owner"
            options={[{ value: "", label: "Unassigned" }, ...users.map((u) => ({ value: u.id, label: u.name }))]}
            defaultValue={v(defaults.ownerId)}
          />
          <div className="sm:col-span-3">
            <Field name="hiringFor" label="Hiring for / needs" defaultValue={v(defaults.hiringFor)} placeholder="e.g. 3 Java devs, 1 DevOps, data platform build" />
          </div>
        </div>
      </section>
      <div className="flex items-center gap-3">
        <Submit label={submitLabel} />
        {state?.error && <p className="text-sm text-red-600">{state.error}</p>}
        {state?.ok && <p className="text-sm text-emerald-700">Saved.</p>}
      </div>
    </form>
  );
}

function Field({ label, ...props }: { label: string } & React.InputHTMLAttributes<HTMLInputElement>) {
  return (
    <div>
      <label className="label" htmlFor={props.name}>{label}</label>
      <input id={props.name} className="input" {...props} />
    </div>
  );
}

function Select({ label, options, ...props }: { label: string; options: { value: string; label: string }[] } & React.SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <div>
      <label className="label" htmlFor={props.name}>{label}</label>
      <select id={props.name} className="input" {...props}>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </div>
  );
}
