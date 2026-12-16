/**
 * Gmail (Google Workspace) and Outlook (Microsoft 365) sending + reply detection.
 * Each rep connects their own mailbox via OAuth; tokens are stored encrypted.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "@/db";
import type { Mailbox } from "@/db/schema";
import { decrypt, encrypt } from "@/lib/crypto";

export type SendInput = {
  to: string;
  subject: string;
  body: string;
  /** Provider thread/conversation to reply in (follow-ups) */
  threadId?: string | null;
  /** Gmail: RFC822 Message-ID of the message being replied to. Outlook: unused */
  inReplyTo?: string | null;
};
export type SendResult = { messageId: string; threadId: string; rfcMessageId?: string | null };
export type InboundMessage = { id: string; from: string; date: Date; snippet: string; isBounce: boolean };

export class MailError extends Error {
  constructor(message: string, public status?: number, public reconnect = false) {
    super(message);
  }
}

const appUrl = () => (process.env.APP_URL || process.env.NEXTAUTH_URL || "http://localhost:3000").replace(/\/$/, "");

/* ---------------------------------- OAuth --------------------------------- */

export const GOOGLE_SCOPES = [
  "openid",
  "email",
  "https://www.googleapis.com/auth/gmail.send",
  "https://www.googleapis.com/auth/gmail.readonly",
];
export const MS_SCOPES = ["offline_access", "openid", "email", "User.Read", "Mail.Send", "Mail.ReadWrite"];
const msTenant = () => process.env.MICROSOFT_TENANT_ID || "common";

export function authUrl(provider: Mailbox["provider"], state: string) {
  if (provider === "GOOGLE") {
    const p = new URLSearchParams({
      client_id: process.env.GOOGLE_CLIENT_ID ?? "",
      redirect_uri: `${appUrl()}/api/mail/google/callback`,
      response_type: "code",
      scope: GOOGLE_SCOPES.join(" "),
      access_type: "offline",
      prompt: "consent",
      include_granted_scopes: "true",
      state,
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${p}`;
  }
  const p = new URLSearchParams({
    client_id: process.env.MICROSOFT_CLIENT_ID ?? "",
    redirect_uri: `${appUrl()}/api/mail/microsoft/callback`,
    response_type: "code",
    response_mode: "query",
    scope: MS_SCOPES.join(" "),
    state,
  });
  return `https://login.microsoftonline.com/${msTenant()}/oauth2/v2.0/authorize?${p}`;
}

type TokenResponse = { access_token: string; refresh_token?: string; expires_in: number; error?: string; error_description?: string };

async function tokenRequest(provider: Mailbox["provider"], params: Record<string, string>): Promise<TokenResponse> {
  const url =
    provider === "GOOGLE" ? "https://oauth2.googleapis.com/token" : `https://login.microsoftonline.com/${msTenant()}/oauth2/v2.0/token`;
  const body = new URLSearchParams({
    client_id: provider === "GOOGLE" ? process.env.GOOGLE_CLIENT_ID ?? "" : process.env.MICROSOFT_CLIENT_ID ?? "",
    client_secret: provider === "GOOGLE" ? process.env.GOOGLE_CLIENT_SECRET ?? "" : process.env.MICROSOFT_CLIENT_SECRET ?? "",
    ...params,
    ...(provider === "MICROSOFT" ? { scope: MS_SCOPES.join(" ") } : {}),
  });
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body });
  const json = (await res.json()) as TokenResponse;
  if (!res.ok || json.error) throw new MailError(`Token request failed: ${json.error_description ?? json.error ?? res.status}`, res.status, true);
  return json;
}

/** Exchanges the OAuth code and stores (or updates) the rep's mailbox. */
export async function connectMailbox(provider: Mailbox["provider"], userId: string, code: string) {
  const t = await tokenRequest(provider, {
    grant_type: "authorization_code",
    code,
    redirect_uri: `${appUrl()}/api/mail/${provider === "GOOGLE" ? "google" : "microsoft"}/callback`,
  });
  let email: string;
  if (provider === "GOOGLE") {
    const r = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/profile", { headers: { Authorization: `Bearer ${t.access_token}` } });
    if (!r.ok) throw new MailError(`Gmail profile failed (${r.status})`, r.status);
    email = ((await r.json()) as { emailAddress: string }).emailAddress;
  } else {
    const r = await fetch("https://graph.microsoft.com/v1.0/me?$select=mail,userPrincipalName", { headers: { Authorization: `Bearer ${t.access_token}` } });
    if (!r.ok) throw new MailError(`Microsoft profile failed (${r.status})`, r.status);
    const me = (await r.json()) as { mail?: string; userPrincipalName: string };
    email = me.mail || me.userPrincipalName;
  }
  email = email.toLowerCase();
  const values = {
    userId,
    provider,
    email,
    accessToken: encrypt(t.access_token),
    refreshToken: t.refresh_token ? encrypt(t.refresh_token) : null,
    expiresAt: new Date(Date.now() + (t.expires_in - 60) * 1000),
    status: "CONNECTED",
    lastError: null,
  };
  const existing = await db.query.mailboxes.findFirst({ where: (m, { and, eq }) => and(eq(m.userId, userId), eq(m.email, email)) });
  if (existing) {
    await db
      .update(schema.mailboxes)
      .set({ ...values, refreshToken: values.refreshToken ?? existing.refreshToken })
      .where(eq(schema.mailboxes.id, existing.id));
    return existing.id;
  }
  const [row] = await db.insert(schema.mailboxes).values(values).returning({ id: schema.mailboxes.id });
  return row.id;
}

async function accessToken(mb: Mailbox): Promise<string> {
  if (mb.expiresAt && mb.expiresAt.getTime() > Date.now() + 30_000) return decrypt(mb.accessToken);
  if (!mb.refreshToken) throw new MailError("Mailbox needs to be reconnected (no refresh token)", 401, true);
  try {
    const t = await tokenRequest(mb.provider, { grant_type: "refresh_token", refresh_token: decrypt(mb.refreshToken) });
    const patch = {
      accessToken: encrypt(t.access_token),
      expiresAt: new Date(Date.now() + (t.expires_in - 60) * 1000),
      ...(t.refresh_token ? { refreshToken: encrypt(t.refresh_token) } : {}),
    };
    await db.update(schema.mailboxes).set(patch).where(eq(schema.mailboxes.id, mb.id));
    Object.assign(mb, patch);
    return t.access_token;
  } catch (e) {
    await db.update(schema.mailboxes).set({ status: "NEEDS_RECONNECT", lastError: (e as Error).message }).where(eq(schema.mailboxes.id, mb.id));
    throw e;
  }
}

async function api(mb: Mailbox, url: string, init: RequestInit = {}) {
  const token = await accessToken(mb);
  const res = await fetch(url, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers ?? {}) } });
  if (res.status === 401) throw new MailError("Mailbox authorization expired", 401, true);
  if (!res.ok) throw new MailError(`${init.method ?? "GET"} ${url.split("?")[0]} failed (${res.status}): ${(await res.text()).slice(0, 300)}`, res.status);
  return res;
}

/* ---------------------------------- Gmail --------------------------------- */

const b64url = (s: string) => Buffer.from(s, "utf8").toString("base64url");
const encodeHeader = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`);

function buildMime(from: string, i: SendInput) {
  const lines = [
    `From: ${from}`,
    `To: ${i.to}`,
    `Subject: ${encodeHeader(i.subject)}`,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
  ];
  if (i.inReplyTo) lines.push(`In-Reply-To: ${i.inReplyTo}`, `References: ${i.inReplyTo}`);
  return lines.join("\r\n") + "\r\n\r\n" + Buffer.from(i.body, "utf8").toString("base64").replace(/(.{76})/g, "$1\r\n");
}

const header = (headers: { name: string; value: string }[] | undefined, name: string) =>
  headers?.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value ?? "";

async function gmailSend(mb: Mailbox, i: SendInput): Promise<SendResult> {
  const G = "https://gmail.googleapis.com/gmail/v1/users/me";
  const res = await api(mb, `${G}/messages/send`, {
    method: "POST",
    body: JSON.stringify({ raw: b64url(buildMime(mb.email, i)), ...(i.threadId ? { threadId: i.threadId } : {}) }),
  });
  const sent = (await res.json()) as { id: string; threadId: string };
  let rfc: string | null = null;
  try {
    const m = await api(mb, `${G}/messages/${sent.id}?format=metadata&metadataHeaders=Message-ID`);
    const j = (await m.json()) as { payload?: { headers?: { name: string; value: string }[] } };
    rfc = header(j.payload?.headers, "Message-ID") || null;
  } catch {
    /* non-fatal */
  }
  return { messageId: sent.id, threadId: sent.threadId, rfcMessageId: rfc };
}

async function gmailInbound(mb: Mailbox, threadId: string, since: Date): Promise<InboundMessage[]> {
  const res = await api(
    mb,
    `https://gmail.googleapis.com/gmail/v1/users/me/threads/${threadId}?format=metadata&metadataHeaders=From&metadataHeaders=Subject`
  );
  const t = (await res.json()) as {
    messages?: { id: string; internalDate: string; snippet: string; labelIds?: string[]; payload?: { headers?: { name: string; value: string }[] } }[];
  };
  return (t.messages ?? [])
    .map((m) => ({ id: m.id, from: header(m.payload?.headers, "From"), date: new Date(Number(m.internalDate)), snippet: m.snippet, sent: m.labelIds?.includes("SENT") }))
    .filter((m) => !m.sent && !m.from.toLowerCase().includes(mb.email) && m.date > since)
    .map(({ sent: _s, ...m }) => ({ ...m, isBounce: isBounceSender(m.from) }));
}

/* -------------------------------- Outlook -------------------------------- */

const GRAPH = "https://graph.microsoft.com/v1.0/me";

async function graphConversation(mb: Mailbox, conversationId: string) {
  const q = new URLSearchParams({
    $filter: `conversationId eq '${conversationId.replace(/'/g, "''")}'`,
    $select: "id,from,receivedDateTime,bodyPreview,isDraft,internetMessageId",
    $top: "50",
  });
  const res = await api(mb, `${GRAPH}/messages?${q}`);
  const j = (await res.json()) as {
    value: { id: string; isDraft: boolean; receivedDateTime: string; bodyPreview: string; internetMessageId?: string; from?: { emailAddress?: { address?: string; name?: string } } }[];
  };
  return j.value.filter((m) => !m.isDraft).sort((a, b) => a.receivedDateTime.localeCompare(b.receivedDateTime));
}

async function outlookSend(mb: Mailbox, i: SendInput): Promise<SendResult> {
  let draftId: string;
  if (i.threadId) {
    // Reply inside the existing conversation so it threads for the prospect
    const conv = await graphConversation(mb, i.threadId);
    const last = conv[conv.length - 1];
    if (!last) throw new MailError("Original Outlook conversation not found");
    const r = await api(mb, `${GRAPH}/messages/${last.id}/createReply`, { method: "POST", body: "{}" });
    draftId = ((await r.json()) as { id: string }).id;
    await api(mb, `${GRAPH}/messages/${draftId}`, {
      method: "PATCH",
      body: JSON.stringify({
        subject: i.subject,
        body: { contentType: "Text", content: i.body },
        toRecipients: [{ emailAddress: { address: i.to } }],
      }),
    });
  } else {
    const r = await api(mb, `${GRAPH}/messages`, {
      method: "POST",
      body: JSON.stringify({ subject: i.subject, body: { contentType: "Text", content: i.body }, toRecipients: [{ emailAddress: { address: i.to } }] }),
    });
    draftId = ((await r.json()) as { id: string }).id;
  }
  const meta = await api(mb, `${GRAPH}/messages/${draftId}?$select=conversationId,internetMessageId`);
  const { conversationId, internetMessageId } = (await meta.json()) as { conversationId: string; internetMessageId?: string };
  await api(mb, `${GRAPH}/messages/${draftId}/send`, { method: "POST", body: "{}" });
  return { messageId: internetMessageId ?? draftId, threadId: conversationId, rfcMessageId: internetMessageId ?? null };
}

async function outlookInbound(mb: Mailbox, conversationId: string, since: Date): Promise<InboundMessage[]> {
  const conv = await graphConversation(mb, conversationId);
  return conv
    .map((m) => ({
      id: m.id,
      from: `${m.from?.emailAddress?.name ?? ""} <${m.from?.emailAddress?.address ?? ""}>`,
      date: new Date(m.receivedDateTime),
      snippet: m.bodyPreview,
    }))
    .filter((m) => !m.from.toLowerCase().includes(mb.email) && m.date > since)
    .map((m) => ({ ...m, isBounce: isBounceSender(m.from) }));
}

/* --------------------------------- Shared -------------------------------- */

export function isBounceSender(from: string) {
  return /mailer-daemon|postmaster|mail delivery (subsystem|system)|microsoftexchange/i.test(from);
}

const UNSUB = /\b(unsubscribe|remove me|take me off|stop emailing|do not (contact|email)|opt[- ]?out)\b/i;
export const looksLikeUnsubscribe = (text: string) => UNSUB.test(text);

export async function sendEmail(mb: Mailbox, i: SendInput) {
  return mb.provider === "GOOGLE" ? gmailSend(mb, i) : outlookSend(mb, i);
}

export async function inboundSince(mb: Mailbox, threadId: string, since: Date) {
  return mb.provider === "GOOGLE" ? gmailInbound(mb, threadId, since) : outlookInbound(mb, threadId, since);
}

/* --------------------------- Inbound lead emails ------------------------- */

export type FullMessage = { id: string; from: string; replyTo: string | null; subject: string; date: Date; text: string };

const stripHtml = (h: string) =>
  h
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h\d)>/gi, "\n")
    .replace(/<\/t[dh]>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();

type GPart = { mimeType?: string; body?: { data?: string }; parts?: GPart[] };
function gmailText(part: GPart): { plain: string; html: string } {
  const out = { plain: "", html: "" };
  const walk = (p: GPart) => {
    const data = p.body?.data ? Buffer.from(p.body.data, "base64url").toString("utf8") : "";
    if (p.mimeType === "text/plain") out.plain += data;
    else if (p.mimeType === "text/html") out.html += data;
    p.parts?.forEach(walk);
  };
  walk(part);
  return out;
}

/** Messages received since `since` that match a sender (address or domain) and optional subject text. */
export async function findMessages(mb: Mailbox, opts: { from?: string | null; subject?: string | null; since: Date; max?: number }): Promise<FullMessage[]> {
  const max = opts.max ?? 25;
  if (mb.provider === "GOOGLE") {
    const q = [
      opts.from ? `from:${opts.from}` : "",
      opts.subject ? `subject:(${opts.subject})` : "",
      `after:${Math.floor(opts.since.getTime() / 1000)}`,
    ].filter(Boolean).join(" ");
    const G = "https://gmail.googleapis.com/gmail/v1/users/me";
    const list = (await (await api(mb, `${G}/messages?maxResults=${max}&q=${encodeURIComponent(q)}`)).json()) as { messages?: { id: string }[] };
    const out: FullMessage[] = [];
    for (const { id } of list.messages ?? []) {
      const m = (await (await api(mb, `${G}/messages/${id}?format=full`)).json()) as {
        id: string; internalDate: string; payload: GPart & { headers?: { name: string; value: string }[] };
      };
      const t = gmailText(m.payload);
      out.push({
        id: m.id,
        from: header(m.payload.headers, "From"),
        replyTo: header(m.payload.headers, "Reply-To") || null,
        subject: header(m.payload.headers, "Subject"),
        date: new Date(Number(m.internalDate)),
        text: t.plain.trim() || stripHtml(t.html),
      });
    }
    return out;
  }
  const filter = [`receivedDateTime ge ${opts.since.toISOString()}`];
  if (opts.from && opts.from.includes("@")) filter.push(`from/emailAddress/address eq '${opts.from.replace(/'/g, "''")}'`);
  const q = new URLSearchParams({
    $filter: filter.join(" and "),
    $select: "id,from,replyTo,subject,receivedDateTime,body",
    $top: String(max),
    $orderby: "receivedDateTime desc",
  });
  const res = await api(mb, `${GRAPH}/messages?${q}`, { headers: { Prefer: 'outlook.body-content-type="text"' } });
  const j = (await res.json()) as {
    value: { id: string; subject: string; receivedDateTime: string; body?: { contentType: string; content: string }; from?: { emailAddress?: { address?: string; name?: string } }; replyTo?: { emailAddress?: { address?: string } }[] }[];
  };
  return j.value
    .map((m) => ({
      id: m.id,
      from: `${m.from?.emailAddress?.name ?? ""} <${m.from?.emailAddress?.address ?? ""}>`,
      replyTo: m.replyTo?.[0]?.emailAddress?.address ?? null,
      subject: m.subject ?? "",
      date: new Date(m.receivedDateTime),
      text: m.body?.contentType === "html" ? stripHtml(m.body.content) : (m.body?.content ?? "").trim(),
    }))
    .filter((m) => (!opts.from || m.from.toLowerCase().includes(opts.from.toLowerCase())) && (!opts.subject || m.subject.toLowerCase().includes(opts.subject.toLowerCase())));
}
