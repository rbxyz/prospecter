import { parseContactsInput } from './csv.ts';
import { sql } from './db.ts';
import { parseEmailList } from './email-map.ts';
import { parsePhoneList, phoneKey } from './phone.ts';

export interface ImportResult {
  received: number;
  queued: number;
  alreadyInCampaign: number;
  /** Entraram na campanha como "skipped" porque já receberam mensagem antes. */
  alreadyContacted: number;
  duplicatesInFile: number;
  /** Sem telefone válido (campanhas de WhatsApp) ou sem e-mail válido (campanhas de e-mail). */
  invalid: string[];
}

/** Um contato a importar, venha de CSV ou do WatchTower. */
export interface ContactInput {
  /** Um ou mais telefones no formato que vier ("(51) 3714-1234 / (51) 99999-8888"). */
  phonesRaw: string;
  /** E-mail (o primeiro válido, se vier mais de um). */
  emailRaw?: string;
  name: string;
  vars: Record<string, string>;
  wtProspectId?: string;
}

export function importCsvToCampaign(campaignId: number, input: string): Promise<ImportResult> {
  return importContactsToCampaign(
    campaignId,
    parseContactsInput(input).map((c) => ({ phonesRaw: c.phoneRaw, emailRaw: c.emailRaw, name: c.name, vars: c.vars })),
  );
}

interface Row {
  phone: string | null;
  phone_key: string | null;
  phone_keys: string[];
  alt_phones: string[];
  email: string | null;
  email_key: string | null;
  name: string;
  vars: Record<string, string>;
  wt_prospect_id: string | null;
}

/**
 * Importa contatos para a campanha. Quem tem telefone é deduplicado pelo phone_key (como sempre);
 * quem só tem e-mail, pelo e-mail. Campanha de WhatsApp exige telefone; campanha de e-mail exige e-mail.
 */
export async function importContactsToCampaign(campaignId: number, inputs: ContactInput[]): Promise<ImportResult> {
  const result: ImportResult = { received: inputs.length, queued: 0, alreadyInCampaign: 0, alreadyContacted: 0, duplicatesInFile: 0, invalid: [] };
  const [campaign] = await sql<{ provider: string }[]>`SELECT provider FROM campaigns WHERE id = ${campaignId}`;
  const byEmail = campaign?.provider === 'email';

  const byKey = new Map<string, Row>();
  const phoneKeysInFile = new Set<string>();
  for (const c of inputs) {
    const phones = parsePhoneList(c.phonesRaw);
    let phone: string | undefined = phones[0];
    let alt = phones.slice(1);
    const email = parseEmailList(c.emailRaw)[0] ?? null;
    if (byEmail ? !email : !phone) {
      const shown = byEmail ? c.emailRaw?.trim() : c.phonesRaw?.trim();
      result.invalid.push(shown || `(vazio${c.name ? `: ${c.name}` : ''})`);
      continue;
    }
    const key = byEmail ? `email:${email}` : phoneKey(phone!);
    if (byKey.has(key)) {
      result.duplicatesInFile++;
      continue;
    }
    // Na campanha de e-mail, dois e-mails diferentes com o mesmo telefone não podem virar o mesmo contato
    // (cada contato tem um e-mail): o segundo entra só com o e-mail.
    if (byEmail && phone && phoneKeysInFile.has(phoneKey(phone))) {
      phone = undefined;
      alt = [];
    }
    if (phone) phoneKeysInFile.add(phoneKey(phone));
    byKey.set(key, {
      phone: phone ?? null,
      phone_key: phone ? phoneKey(phone) : null,
      phone_keys: phone ? [phone, ...alt].map(phoneKey) : [],
      alt_phones: alt,
      email,
      email_key: email,
      name: c.name,
      vars: c.vars,
      wt_prospect_id: c.wtProspectId ?? null,
    });
  }

  const rows = [...byKey.values()];
  for (let i = 0; i < rows.length; i += 1000) {
    const chunk = rows.slice(i, i + 1000);
    const withPhone = chunk.filter((r) => r.phone_key);
    const emailOnly = chunk.filter((r) => !r.phone_key);
    await sql.begin(async (tx) => {
      const ids = new Set<number>();

      if (withPhone.length) {
        // Contato que existia só com e-mail e agora chegou com telefone: ganha o telefone em vez de duplicar.
        await tx`
          UPDATE contacts c
          SET phone = t.phone, phone_key = t.phone_key, phone_keys = t.phone_keys, alt_phones = t.alt_phones
          FROM jsonb_to_recordset(${tx.json(withPhone as never)}) AS t(phone text, phone_key text, phone_keys text[], alt_phones text[], email_key text)
          WHERE c.phone_key IS NULL AND t.email_key IS NOT NULL AND c.email_key = t.email_key
            AND NOT EXISTS (SELECT 1 FROM contacts x WHERE x.phone_key = t.phone_key)`;
        const upserted = await tx<{ id: number }[]>`
          INSERT INTO contacts (phone, phone_key, phone_keys, alt_phones, email, email_key, name, vars, wt_prospect_id)
          SELECT phone, phone_key, phone_keys, alt_phones, email, email_key, name, vars, wt_prospect_id
          FROM jsonb_to_recordset(${tx.json(withPhone as never)}) AS t(
            phone text, phone_key text, phone_keys text[], alt_phones text[], email text, email_key text,
            name text, vars jsonb, wt_prospect_id uuid
          )
          ON CONFLICT (phone_key) DO UPDATE SET
            phone = excluded.phone,
            alt_phones = excluded.alt_phones,
            phone_keys = excluded.phone_keys,
            email = coalesce(excluded.email, contacts.email),
            email_key = coalesce(excluded.email_key, contacts.email_key),
            name = coalesce(nullif(excluded.name, ''), contacts.name),
            vars = contacts.vars || excluded.vars,
            wt_prospect_id = coalesce(excluded.wt_prospect_id, contacts.wt_prospect_id)
          RETURNING id`;
        for (const r of upserted) ids.add(Number(r.id));
      }

      if (emailOnly.length) {
        // Só e-mail: usa o contato que já tem esse e-mail (de preferência o que tem telefone) ou cria um novo.
        const resolved = await tx<{ id: number }[]>`
          WITH t AS (
            SELECT * FROM jsonb_to_recordset(${tx.json(emailOnly as never)})
              AS t(email text, email_key text, name text, vars jsonb, wt_prospect_id uuid)
          ),
          existing AS (
            SELECT DISTINCT ON (c.email_key) c.id, c.email_key
            FROM contacts c JOIN t ON c.email_key = t.email_key
            ORDER BY c.email_key, (c.phone_key IS NULL), c.id
          ),
          upd AS (
            UPDATE contacts c SET
              name = coalesce(nullif(t.name, ''), c.name),
              vars = c.vars || t.vars,
              wt_prospect_id = coalesce(t.wt_prospect_id, c.wt_prospect_id)
            FROM existing e JOIN t ON t.email_key = e.email_key
            WHERE c.id = e.id
            RETURNING c.id
          ),
          ins AS (
            INSERT INTO contacts (email, email_key, name, vars, wt_prospect_id)
            SELECT t.email, t.email_key, t.name, t.vars, t.wt_prospect_id FROM t
            WHERE NOT EXISTS (SELECT 1 FROM existing e WHERE e.email_key = t.email_key)
            ON CONFLICT (email_key) WHERE phone_key IS NULL DO NOTHING
            RETURNING id
          )
          SELECT id FROM upd UNION ALL SELECT id FROM ins`;
        for (const r of resolved) ids.add(Number(r.id));
      }

      const inserted = await tx`
        INSERT INTO messages (campaign_id, contact_id)
        SELECT ${campaignId}, unnest(${tx.array([...ids])}::bigint[])
        ON CONFLICT (campaign_id, contact_id) DO NOTHING`;
      result.queued += inserted.count;
      result.alreadyInCampaign += ids.size - inserted.count;
    });
  }

  // Quem já se descadastrou entra na campanha como "skipped", para ficar visível no relatório.
  // No e-mail, vale o descadastro de qualquer contato com o mesmo endereço.
  await sql`
    UPDATE messages m SET status = 'skipped', error = 'contato pediu para sair'
    FROM contacts c
    WHERE m.contact_id = c.id AND m.campaign_id = ${campaignId} AND m.status = 'pending'
      AND (c.opted_out_at IS NOT NULL
           ${byEmail ? sql`OR EXISTS (SELECT 1 FROM contacts o WHERE o.email_key = c.email_key AND o.opted_out_at IS NOT NULL)` : sql``})`;

  // Quem já recebeu mensagem antes (em qualquer campanha ou canal) também. O disparador confere de novo antes de enviar.
  const contacted = await sql`
    UPDATE messages m SET status = 'skipped', error = ${ALREADY_CONTACTED}
    FROM contacts c
    WHERE m.contact_id = c.id AND m.campaign_id = ${campaignId} AND m.status = 'pending'
      AND EXISTS (SELECT 1 FROM send_ledger l WHERE ${ledgerMatch()})`;
  result.alreadyContacted = contacted.count;

  return result;
}

export const ALREADY_CONTACTED = 'contato já recebeu mensagem antes';

/** Linha do send_ledger que é do contato `c`: algum telefone, o prospecto do WatchTower ou o e-mail. */
const ledgerMatch = () => sql`
  l.phone_key = ANY(c.phone_keys)
  OR (c.wt_prospect_id IS NOT NULL AND l.wt_prospect_id = c.wt_prospect_id)
  OR (c.email_key IS NOT NULL AND l.email_key = c.email_key)`;

/** Algum telefone do contato, o e-mail ou o prospecto dele no WatchTower está no registro de envios. */
export async function wasContacted(contactId: number): Promise<boolean> {
  const [row] = await sql<{ contacted: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM contacts c JOIN send_ledger l ON ${ledgerMatch()}
      WHERE c.id = ${contactId}
    ) AS contacted`;
  return row.contacted;
}
