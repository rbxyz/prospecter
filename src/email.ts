import { createTransport } from 'nodemailer';
import { config } from './config.ts';
import { sql } from './db.ts';
import { hostingerSendBody, isPublicHttps, pickMailbox, unsubscribeToken, type EmailMessage } from './email-map.ts';
import { hostinger } from './hostinger-mail.ts';

/** Conta de e-mail de envio, por SMTP ou pela Mail API da Hostinger (senha e token nunca vão para o painel). */
export interface SmtpAccount {
  name: string;
  email_transport: 'smtp' | 'hostinger';
  /** Token da Mail API da Hostinger (só com email_transport = 'hostinger'). */
  api_token: string | null;
  /** resourceId da caixa na Hostinger (AC...). */
  mailbox_id: string | null;
  /** Campos do SMTP: nulos nas contas da Hostinger. */
  smtp_host: string | null;
  smtp_port: number | null;
  smtp_secure: boolean | null;
  smtp_user: string | null;
  smtp_password: string | null;
  from_name: string | null;
  from_email: string;
  reply_to: string | null;
}

export class SmtpError extends Error {
  code?: string;
  responseCode?: number;
  command?: string;
  response?: string;
  constructor(err: SmtpError | Error) {
    super(err.message);
    Object.assign(this, { code: (err as SmtpError).code, responseCode: (err as SmtpError).responseCode, command: (err as SmtpError).command, response: (err as SmtpError).response });
  }
}

function transport(a: Pick<SmtpAccount, 'smtp_host' | 'smtp_port' | 'smtp_secure' | 'smtp_user' | 'smtp_password'>) {
  return createTransport({
    host: a.smtp_host ?? '',
    port: a.smtp_port ?? 587,
    secure: Boolean(a.smtp_secure),
    // Sem TLS direto, exige STARTTLS quando o servidor oferece (porta 587).
    requireTLS: !a.smtp_secure && a.smtp_port === 587,
    auth: a.smtp_user ? { user: a.smtp_user, pass: a.smtp_password ?? '' } : undefined,
    connectionTimeout: 20_000,
    greetingTimeout: 15_000,
    socketTimeout: 60_000,
  });
}

/** Conecta e autentica no servidor, sem enviar nada. Lança SmtpError quando falha. */
export async function verifySmtp(a: Pick<SmtpAccount, 'smtp_host' | 'smtp_port' | 'smtp_secure' | 'smtp_user' | 'smtp_password'>): Promise<void> {
  const t = transport(a);
  try {
    await t.verify();
  } catch (err) {
    throw new SmtpError(err as Error);
  } finally {
    t.close();
  }
}

/**
 * Confere a conta sem enviar nada. SMTP: login no servidor. Hostinger: o token e a caixa do remetente
 * (devolve o resourceId e o endereço da caixa, para gravar). Lança SmtpError, HostingerError ou Error.
 */
export async function verifyAccount(
  a: Pick<SmtpAccount, 'email_transport' | 'api_token' | 'from_email' | 'smtp_host' | 'smtp_port' | 'smtp_secure' | 'smtp_user' | 'smtp_password'>,
): Promise<{ mailbox_id: string | null; from_email: string }> {
  if (a.email_transport !== 'hostinger') {
    await verifySmtp(a);
    return { mailbox_id: null, from_email: a.from_email };
  }
  if (!a.api_token) throw new Error('Informe o token da Mail API da Hostinger');
  const box = pickMailbox(await hostinger.mailboxes(a.api_token), a.from_email || null);
  if (typeof box === 'string') throw new Error(box);
  return { mailbox_id: box.resourceId, from_email: box.address.toLowerCase() };
}

/** Envia uma mensagem (uma conexão por envio: os envios de cada conta são espaçados por minutos). */
export async function sendEmail(a: SmtpAccount, message: EmailMessage): Promise<{ messageId: string | null }> {
  if (a.email_transport === 'hostinger') {
    if (!a.api_token || !a.mailbox_id) throw new Error('Conta da Hostinger sem token ou caixa: teste a conexão de novo');
    // A API não devolve o Message-ID nem aceita cabeçalhos próprios (List-Unsubscribe fica só no rodapé).
    await hostinger.send(a.api_token, a.mailbox_id, hostingerSendBody(message));
    return { messageId: null };
  }
  const t = transport(a);
  try {
    const info = await t.sendMail(message);
    return { messageId: info.messageId ?? null };
  } catch (err) {
    throw new SmtpError(err as Error);
  } finally {
    t.close();
  }
}

export async function emailAccount(name: string): Promise<SmtpAccount | null> {
  const [row] = await sql<SmtpAccount[]>`
    SELECT name, email_transport, api_token, mailbox_id, smtp_host, smtp_port, smtp_secure, smtp_user, smtp_password,
           from_name, from_email, reply_to
    FROM instances WHERE name = ${name} AND provider = 'email'`;
  return row ?? null;
}

/** Marca a conta como pronta ou com erro (com erro ela sai dos disparos até um novo teste dar certo). */
export async function setEmailStatus(name: string, status: 'connected' | 'error', error: string | null): Promise<void> {
  await sql`
    UPDATE instances SET email_status = ${status}, email_error = ${error}, email_checked_at = now()
    WHERE name = ${name} AND provider = 'email'`;
}

/** Link de descadastro do contato, só quando o painel tem endereço público com HTTPS. */
export function unsubscribeUrl(contactId: number | null): string | null {
  if (contactId == null || !isPublicHttps(config.publicUrl)) return null;
  return `${config.publicUrl}/unsubscribe/${unsubscribeToken(contactId, config.webhook.token)}`;
}

/** Algum contato com este e-mail pediu para sair (o mesmo endereço pode estar em mais de um contato). */
export async function emailOptedOut(emailKey: string): Promise<boolean> {
  const [row] = await sql<{ out: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM contacts WHERE email_key = ${emailKey} AND opted_out_at IS NOT NULL) AS out`;
  return row.out;
}
