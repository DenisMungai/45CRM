import { z } from "zod";
import { TRPCError } from "@trpc/server";
import type { AnyRouter } from "@trpc/server";
import type { Context } from "./_core/trpc.js";
import type { ToolDefinition } from "./_core/llm.js";

/**
 * The actions 4S Insight is allowed to take on the workspace.
 *
 * Every entry points at a procedure that already exists in `appRouter`, and the assistant runs it
 * through `createCaller` with the signed-in user's own context. That means workspace scoping, the
 * `adminProcedure` guard, Zod validation and dashboard activity logging all apply exactly as they
 * do when a person clicks the same button - there is no second, weaker code path for the AI.
 */
export type InsightTool = {
  /** Name the model calls. Snake case reads better in tool-calling prompts than the tRPC path. */
  name: string;
  /** tRPC procedure path, e.g. "invoiceDocs.create". */
  path: string;
  description: string;
  /** Writes change workspace data; reads only look. Used for the "what it did" trail in the chat. */
  writes: boolean;
  /**
   * Queued for the person to confirm instead of running straight from a chat message. Set for
   * anything destructive, and for anything that changes who can get at the workspace or at a
   * client's records - the assistant reads untrusted business text (lead messages, notes, file
   * names), so a prompt-injection attempt must not be able to grant access on its own. The system
   * prompt warns the model about that text, but a prompt is guidance, not a security boundary.
   */
  confirm?: boolean;
  /** Procedures whose input is not an object (records.sync takes an array) are wrapped under this key. */
  wrapKey?: string;
  /** Short past-tense summary shown as a chip in the chat once the action has run. */
  label: (args: Record<string, unknown>) => string;
};

const str = (value: unknown, fallback = "") => (typeof value === "string" && value.trim() ? value.trim() : fallback);
const rowCount = (args: Record<string, unknown>) => (Array.isArray(args.rows) ? args.rows.length : 0);
const tableOf = (args: Record<string, unknown>) => {
  const rows = Array.isArray(args.rows) ? (args.rows as Array<{ tableName?: unknown }>) : [];
  const names = [...new Set(rows.map((r) => str(r?.tableName)).filter(Boolean))];
  return names.join(" and ") || "records";
};

export const INSIGHT_TOOLS: InsightTool[] = [
  // ---- Reading ----------------------------------------------------------------------------
  { name: "list_records", path: "records.list", writes: false, label: () => "Read the dashboard tables",
    description: "Every dashboard table as positional rows: clients, leads, projects, quotes, invoices, payments, inventory and transactions. Each row has an id, a tableName and recordData. Read this before changing a row so you reuse its id and column order." },
  { name: "list_invoices", path: "invoiceDocs.summaries", writes: false, label: () => "Read invoice summaries",
    description: "Invoice summaries with number, client, issue and due dates, total, balance and derived status (DRAFT, UNPAID, PART-PAID, PAID, OVERDUE, VOID)." },
  { name: "get_invoice", path: "invoiceDocs.view", writes: false, label: () => "Opened an invoice",
    description: "One invoice's full rendered view plus its editable fields. Call this before save_invoice so you edit a complete set of fields instead of blanking them." },
  { name: "list_contracts", path: "contracts.list", writes: false, label: () => "Read the agreements",
    description: "All service agreements with their status, parties and signing state." },
  { name: "get_contract", path: "contracts.get", writes: false, label: () => "Opened an agreement",
    description: "One agreement with all of its fields. Call this before update_contract." },
  { name: "list_renewals", path: "renewals.list", writes: false, label: () => "Read the renewals",
    description: "Hosting, domain, maintenance, SSL and email renewals with amounts, costs, margins and next due dates." },
  { name: "get_project_work", path: "work.get", writes: false, label: () => "Opened a project workspace",
    description: "One project's milestones, tasks, change requests and logged time. Needs the project's id from list_records." },
  { name: "get_quote", path: "quoteDocs.view", writes: false, label: () => "Opened a quotation",
    description: "One quotation's rendered view and editable fields. Call this before save_quote." },
  { name: "list_mpesa", path: "mpesa.list", writes: false, label: () => "Read M-Pesa payments",
    description: "M-Pesa transactions received, including any that are still unmatched to an invoice." },
  { name: "list_crm", path: "crm.bootstrap", writes: false, label: () => "Read the CRM records",
    description: "Clients and leads with their ids, contacts and pipeline status." },
  { name: "workspace_profile", path: "workspace.profile", writes: false, label: () => "Read the business profile",
    description: "The agency's own business name, email, phone, address and currency." },
  { name: "list_team", path: "admin.users", writes: false, label: () => "Read the team list",
    description: "Workspace members with their ids, names, emails and roles. Administrators only." },

  // ---- Clients, leads, projects, inventory, accounting -------------------------------------
  { name: "save_records", path: "records.sync", writes: true, wrapKey: "rows",
    label: (a) => `Saved ${rowCount(a)} ${tableOf(a)} row${rowCount(a) === 1 ? "" : "s"}`,
    description: "Create or update rows in the dashboard tables: clients, leads, projects, quotes, inventory, transactions and payments. Pass an existing row's id to update it, or any new unique string to create one. recordData is positional, so call list_records first and keep every column in place, filling blanks with \"\". Column order - clients: name, contact, email, phone, outstanding, status label, status. leads: name, company, source, value, status label, status, assigned to, email, phone. projects: name, client, progress, status label, status, due date, budget. quotes: number, client, project, value, status label, status, valid until. inventory: item, category, sku, qty, unit cost, stock value, stock label, tone. transactions: date, reference, description, type label, amount, sign. payments: number, client, invoice, date, amount, method, status label, status. Invoices cannot be saved here - use create_invoice and save_invoice." },
  { name: "delete_records", path: "records.remove", writes: true, confirm: true,
    label: (a) => `Deleted ${Array.isArray(a.ids) ? a.ids.length : 0} row(s) from ${str(a.tableName, "a table")}`,
    description: "Permanently delete rows from a dashboard table by id. Destructive, so it is queued for the person to confirm before it runs." },

  // ---- Invoices ----------------------------------------------------------------------------
  { name: "create_invoice", path: "invoiceDocs.create", writes: true,
    label: (a) => `Created an invoice for ${str((a.fields as { clientName?: string } | undefined)?.clientName, "a client")}`,
    description: "Create a new invoice. The server assigns the 45C-INV-#### number. Needs client details, at least one priced line item, an issue date and a due date (YYYY-MM-DD). Add `deposit` only when money has already been received." },
  { name: "create_balance_invoice", path: "invoiceDocs.createBalance", writes: true,
    label: (a) => `Recorded a balance invoice for ${str(a.clientName, "a client")}`,
    description: "Record an amount a client already owes as an invoice, without line items. Use for opening balances and adjustments." },
  { name: "save_invoice", path: "invoiceDocs.save", writes: true, label: () => "Updated invoice details",
    description: "Update an existing invoice's details. Call get_invoice first and send back the full set of fields with your changes applied, otherwise the missing ones are cleared." },
  { name: "send_invoice", path: "invoiceDocs.send", writes: true, label: (a) => `Prepared an invoice to send by ${str(a.channel, "email")}`,
    description: "Prepare an invoice to send by email or WhatsApp. This creates the draft and the secure client link and marks the invoice sent; the person still presses Send in their mail or WhatsApp app." },
  { name: "void_invoice", path: "invoiceDocs.void", writes: true, confirm: true, label: () => "Voided an invoice",
    description: "Void an invoice so it no longer counts towards what a client owes. Queued for confirmation." },
  { name: "prepare_reminder", path: "reminders.prepare", writes: true, label: (a) => `Prepared a payment reminder by ${str(a.channel, "email")}`,
    description: "Prepare a payment reminder for an invoice that has been sent and is still unpaid." },

  // ---- Quotations ---------------------------------------------------------------------------
  { name: "create_quote", path: "quoteDocs.create", writes: true,
    label: (a) => `Created a quotation for ${str((a.fields as { clientName?: string } | undefined)?.clientName, "a client")}`,
    description: "Create a new quotation with line items and a valid-until date. The server assigns the number." },
  { name: "save_quote", path: "quoteDocs.save", writes: true, label: () => "Updated quotation details",
    description: "Update a quotation the client has not yet accepted or declined. Call get_quote first and send back the full set of fields." },
  { name: "send_quote", path: "quoteDocs.send", writes: true, label: (a) => `Prepared a quotation to send by ${str(a.channel, "email")}`,
    description: "Prepare a quotation to send by email or WhatsApp, with its public accept/decline link." },

  // ---- Agreements ----------------------------------------------------------------------------
  { name: "create_contract", path: "contracts.create", writes: true,
    label: (a) => `Created an agreement for ${str(a.clientName, "a client")}`,
    description: "Create a service agreement. Needs both parties' names and the project fields (project name, cost, deposit percent, delivery, revisions)." },
  { name: "update_contract", path: "contracts.update", writes: true, label: () => "Updated an agreement",
    description: "Update an agreement that has not been signed or withdrawn. Call get_contract first and send back the full set of fields." },
  { name: "send_contract", path: "contracts.send", writes: true, label: (a) => `Prepared an agreement to send by ${str(a.channel, "email")}`,
    description: "Prepare an agreement to send to the client for signing by email or WhatsApp." },
  { name: "void_contract", path: "contracts.void", writes: true, confirm: true, label: () => "Withdrew an agreement",
    description: "Withdraw an agreement so it can no longer be signed. Queued for confirmation." },

  // ---- Project delivery -----------------------------------------------------------------------
  { name: "save_milestone", path: "work.saveMilestone", writes: true, label: (a) => `Saved the milestone "${str(a.title, "milestone")}"`,
    description: "Create or update a project milestone. Omit id to create. Setting status to awaiting-approval shows it to the client in their portal." },
  { name: "delete_milestone", path: "work.deleteMilestone", writes: true, confirm: true, label: () => "Deleted a milestone",
    description: "Delete a project milestone. Queued for confirmation." },
  { name: "invoice_milestone", path: "work.invoiceMilestone", writes: true, label: () => "Invoiced a milestone",
    description: "Raise an invoice for a priced milestone on a project linked to a client." },
  { name: "save_task", path: "work.saveTask", writes: true, label: (a) => `Saved the task "${str(a.title, "task")}"`,
    description: "Create or update a project task, including its assignee, due date, priority and whether it is done. Omit id to create." },
  { name: "delete_task", path: "work.deleteTask", writes: true, confirm: true, label: () => "Deleted a task",
    description: "Delete a project task. Queued for confirmation." },
  { name: "save_change_request", path: "work.saveChange", writes: true, label: (a) => `Saved the change request "${str(a.title, "change")}"`,
    description: "Create or update a revision or change request on a project, with its estimate and price." },
  { name: "invoice_changes", path: "work.invoiceChanges", writes: true, label: () => "Invoiced approved change requests",
    description: "Raise one invoice for all approved or done change requests on a project that carry a price." },
  { name: "log_time", path: "work.logTime", writes: true, label: (a) => `Logged ${Number(a.minutes) || 0} minutes of work`,
    description: "Log time worked on a project, with the date, minutes, whether it is billable and the hourly rate." },
  { name: "invoice_time", path: "work.invoiceTime", writes: true, label: () => "Invoiced unbilled time",
    description: "Raise an invoice for all unbilled billable time on a project that has an hourly rate." },

  // ---- Renewals ---------------------------------------------------------------------------------
  { name: "upsert_renewal", path: "renewals.upsert", writes: true, label: (a) => `Saved the renewal "${str(a.name, "renewal")}"`,
    description: "Create or update a hosting, domain, maintenance, SSL or email renewal, with what you charge, what it costs you and the next due date. Omit id to create." },
  { name: "delete_renewal", path: "renewals.delete", writes: true, confirm: true, label: () => "Deleted a renewal",
    description: "Remove a renewal. Queued for confirmation." },
  { name: "invoice_renewal", path: "renewals.invoice", writes: true, label: () => "Invoiced a renewal",
    description: "Raise an invoice for a renewal and roll its next due date forward by its cycle." },

  // ---- Payments -----------------------------------------------------------------------------------
  { name: "record_mpesa_code", path: "mpesa.recordCode", writes: true, label: (a) => `Recorded M-Pesa payment ${str(a.code, "")}`.trim(),
    description: "Record an M-Pesa payment against an invoice using the code from the confirmation SMS, the amount and the date paid." },
  { name: "match_mpesa_payment", path: "mpesa.match", writes: true, label: () => "Matched an M-Pesa payment to an invoice",
    description: "Match an M-Pesa payment that arrived unmatched to the invoice it belongs to." },

  // ---- Workspace, portal and team -------------------------------------------------------------------
  { name: "set_portal_access", path: "portal.set", writes: true, confirm: true, label: (a) => `${str(a.action, "Change")} this client's private portal link`,
    description: "Enable, disable or reset a client's private portal link. Queued for confirmation, because it changes who can see that client's records." },
  { name: "update_workspace_profile", path: "workspace.updateProfile", writes: true, confirm: true, label: (a) => `Set the business profile to "${str(a.name, "a new name")}", ${str(a.businessEmail, "no email")}`,
    description: "Update the agency's own business name, email, phone and address used on invoices and quotes. Administrators only, and queued for confirmation because clients reply to these details." },
  { name: "invite_member", path: "admin.invite", writes: true, confirm: true, label: (a) => `Invite ${str(a.email, "a teammate")} to the workspace as ${str(a.role, "member")}`,
    description: "Invite someone to the workspace by email as an admin or a member. Administrators only, and queued for confirmation because it grants access." },
  { name: "set_member_role", path: "admin.setRole", writes: true, confirm: true, label: (a) => `Change member ${str(a.userId, "unknown")} to ${str(a.role, "member")}`,
    description: "Change a workspace member's role between admin and member. Administrators only, and queued for confirmation." },
];

const byName = new Map(INSIGHT_TOOLS.map((tool) => [tool.name, tool]));
export const findInsightTool = (name: string) => byName.get(name);

/** Zod dates reach the model as plain "YYYY-MM-DD" strings, which `z.coerce.date()` then parses. */
function jsonSchemaFor(schema: z.ZodType) {
  return z.toJSONSchema(schema, {
    io: "input",
    unrepresentable: "any",
    override: (context) => {
      const node = context.jsonSchema as Record<string, unknown>;
      if ((context.zodSchema as { _zod?: { def?: { type?: string } } })._zod?.def?.type !== "date") return;
      for (const key of Object.keys(node)) delete node[key];
      node.type = "string";
      node.description = "Date as YYYY-MM-DD";
    },
  }) as Record<string, unknown>;
}

/**
 * Zod spells out a full regex for every uuid and email, which repeated across 40-odd tools costs
 * thousands of prompt tokens and tells the model nothing `format` doesn't. Drop those patterns.
 */
function slim(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(slim);
  if (!node || typeof node !== "object") return node;
  const copy = node as Record<string, unknown>;
  if (typeof copy.format === "string" && typeof copy.pattern === "string") delete copy.pattern;
  for (const value of Object.values(copy)) slim(value);
  return copy;
}

type ProcedureMap = Record<string, { _def?: { inputs?: z.ZodType[] } } | undefined>;
const schemaCache = new WeakMap<object, ToolDefinition[]>();

/** The tool list in OpenAI's function-calling shape, built from the real procedure input schemas. */
export function insightToolDefinitions(appRouter: AnyRouter) {
  const cached = schemaCache.get(appRouter as unknown as object);
  if (cached) return cached;
  const procedures = (appRouter as unknown as { _def: { procedures: ProcedureMap } })._def.procedures;
  const definitions: ToolDefinition[] = INSIGHT_TOOLS.map((tool) => {
    const input = procedures[tool.path]?._def?.inputs?.[0];
    let parameters: Record<string, unknown> = { type: "object", properties: {}, additionalProperties: false };
    if (input) {
      const generated = slim(jsonSchemaFor(input)) as Record<string, unknown>;
      delete generated.$schema;
      // records.sync takes a bare array, which function calling can't express at the top level.
      parameters = tool.wrapKey
        ? { type: "object", properties: { [tool.wrapKey]: generated }, required: [tool.wrapKey], additionalProperties: false }
        : generated;
    }
    return { type: "function" as const, function: { name: tool.name, description: tool.description, parameters } };
  });
  schemaCache.set(appRouter as unknown as object, definitions);
  return definitions;
}

/** Walks "invoiceDocs.create" to the matching function on a tRPC caller. */
function resolve(caller: unknown, path: string) {
  const fn = path.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], caller);
  if (typeof fn !== "function") throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: `4S Insight has no action wired to ${path}.` });
  return fn as (input?: unknown) => Promise<unknown>;
}

export type InsightActionResult = { ok: true; result: unknown } | { ok: false; error: string };

/**
 * Runs one action as the signed-in user. Errors are returned rather than thrown so the model can
 * read what went wrong (a missing field, a voided invoice) and either fix its arguments or explain.
 */
export async function runInsightTool(appRouter: AnyRouter, ctx: Context, tool: InsightTool, args: Record<string, unknown>): Promise<InsightActionResult> {
  const caller = (appRouter as unknown as { createCaller: (ctx: Context) => unknown }).createCaller(ctx);
  const input = tool.wrapKey ? args[tool.wrapKey] : args;
  try {
    return { ok: true, result: await resolve(caller, tool.path)(input) };
  } catch (error) {
    if (error instanceof TRPCError) return { ok: false, error: error.message };
    if (error instanceof z.ZodError) return { ok: false, error: error.issues.map((i) => `${i.path.join(".") || "input"}: ${i.message}`).join("; ") };
    console.error(`4S Insight action ${tool.name} failed:`, error);
    return { ok: false, error: "That action could not be completed." };
  }
}
