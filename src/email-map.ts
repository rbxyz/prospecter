import { createHmac, timingSafeEqual } from 'node:crypto';
import { renderChecked, validateTemplate, type TemplateVars } from './template.ts';

// Lógica pura do canal de e-mail (sem config/db): normalização de endereço, montagem da mensagem
// com o descadastro obrigatório, token de descadastro e classificação dos erros do SMTP.

const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/;

/** "  <Maria@Exemplo.com.br> " → "maria@exemplo.com.br". Null quando não parece um e-mail. */
export function normalizeEmail(raw: string | null | undefined): string | null {
  const text = String(raw ?? '')
    .trim()
    .replace(/^mailto:/i, '')
    .replace(/^<|>$/g, '')
    .trim()
    .toLowerCase();
  if (!text || text.length > 254 || text.includes('..')) return null;
  return EMAIL_RE.test(text) ? text : null;
}

/** Lê um campo com um ou mais e-mails ("a@x.com; b@y.com") e devolve os válidos, sem repetição. */
export function parseEmailList(raw: string | null | undefined): string[] {
  const seen = new Set<string>();
  for (const part of String(raw ?? '').split(/[\s;,/|]+/)) {
    const email = normalizeEmail(part);
    if (email) seen.add(email);
  }
  return [...seen];
}

/** Host público com HTTPS: só assim o link de descadastro funciona para quem recebe. */
export function isPublicHttps(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && !/^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|host\.docker\.internal)/.test(u.hostname);
  } catch {
    return false;
  }
}

// ---------- Token de descadastro ----------

const sign = (contactId: number, secret: string) =>
  createHmac('sha256', `prospecter-descadastro:${secret}`).update(String(contactId)).digest('base64url').slice(0, 22);

/** Token do link de descadastro: o id do contato assinado (não dá para descadastrar outro contato trocando o número). */
export function unsubscribeToken(contactId: number, secret: string): string {
  return `${contactId}.${sign(contactId, secret)}`;
}

/** Id do contato do token, ou null se o token foi alterado. */
export function parseUnsubscribeToken(token: string, secret: string): number | null {
  const m = /^(\d{1,18})\.([A-Za-z0-9_-]{22})$/.exec(String(token ?? ''));
  if (!m) return null;
  const id = Number(m[1]);
  const expected = Buffer.from(sign(id, secret));
  const given = Buffer.from(m[2]);
  return expected.length === given.length && timingSafeEqual(expected, given) ? id : null;
}

// ---------- Montagem da mensagem ----------

export interface EmailAddress {
  name?: string | null;
  email: string;
}

export interface BuildEmailInput {
  from: EmailAddress;
  replyTo?: string | null;
  to: EmailAddress;
  subject: string;
  /** Corpo em texto, já renderizado (variáveis e variações aplicadas). */
  text: string;
  /** Link público de descadastro (PUBLIC_URL/unsubscribe/<token>); sem ele, o descadastro é por resposta. */
  unsubscribeUrl?: string | null;
}

/** Opções no formato do nodemailer (sendMail). */
export interface EmailMessage {
  from: { name: string; address: string };
  to: { name: string; address: string };
  replyTo?: string;
  subject: string;
  text: string;
  html: string;
  headers: Record<string, string>;
}

/** Rodapé com o descadastro: obrigatório em todo e-mail de prospecção. */
export function unsubscribeFooter(unsubscribeUrl?: string | null): string {
  return unsubscribeUrl
    ? `Se não quiser mais receber nossos e-mails, descadastre-se aqui: ${unsubscribeUrl}`
    : 'Se não quiser mais receber nossos e-mails, responda com a palavra SAIR.';
}

const escapeHtml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/** Texto → HTML simples: escapa, transforma links em <a> e quebra em parágrafos. */
export function textToHtml(text: string): string {
  const linkify = (s: string) => s.replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)]/g, (url) => `<a href="${url}">${url}</a>`);
  return text
    .trim()
    .split(/\n{2,}/)
    .map((p) => `<p>${linkify(escapeHtml(p)).replace(/\n/g, '<br>')}</p>`)
    .join('\n');
}

/** Cabeçalho de assunto numa linha só (uma variável com quebra de linha não pode virar outro cabeçalho). */
export const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();

export function buildEmail(input: BuildEmailInput): EmailMessage {
  const footer = unsubscribeFooter(input.unsubscribeUrl);
  const text = `${input.text.trim()}\n\n--\n${footer}`;
  const html =
    `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#222">\n${textToHtml(input.text)}\n` +
    `<p style="margin-top:24px;font-size:12px;color:#777">${input.unsubscribeUrl ? `Se não quiser mais receber nossos e-mails, <a href="${escapeHtml(input.unsubscribeUrl)}">descadastre-se aqui</a>.` : escapeHtml(footer)}</p>\n</div>`;

  // List-Unsubscribe: o Gmail e o Outlook mostram o botão "Cancelar inscrição" e exigem o cabeçalho
  // para quem envia em volume. O One-Click (RFC 8058) só vale com link HTTPS.
  const mailto = `<mailto:${input.replyTo || input.from.email}?subject=${encodeURIComponent('Descadastrar')}>`;
  const headers: Record<string, string> = {
    'List-Unsubscribe': input.unsubscribeUrl ? `<${input.unsubscribeUrl}>, ${mailto}` : mailto,
  };
  if (input.unsubscribeUrl?.startsWith('https://')) headers['List-Unsubscribe-Post'] = 'List-Unsubscribe=One-Click';

  return {
    from: { name: oneLine(input.from.name ?? ''), address: input.from.email },
    to: { name: oneLine(input.to.name ?? ''), address: input.to.email },
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    subject: oneLine(input.subject),
    text,
    html,
    headers,
  };
}

// ---------- Template (assunto + corpo) ----------

/** Erros de marcação do assunto e do corpo de uma campanha de e-mail (vazio = pode salvar). */
export function validateEmailTemplate(subject: string | null | undefined, body: string): string[] {
  const s = String(subject ?? '');
  const errors = [
    ...(s.trim() ? validateTemplate(s).map((e) => `Assunto: ${e}`) : ['O assunto está vazio']),
    ...validateTemplate(body),
  ];
  if (/[\r\n]/.test(s)) errors.push('O assunto deve ter uma linha só');
  return errors;
}

/** Assunto e corpo do contato, com a mesma validação do WhatsApp (`renderChecked`) nos dois. */
export function renderEmail(
  campaign: { subject: string | null; template: string },
  vars: TemplateVars,
  random: () => number = Math.random,
): { subject: string; text: string; problems: string[] } {
  const subject = renderChecked(campaign.subject ?? '', vars, random);
  const body = renderChecked(campaign.template, vars, random);
  return {
    subject: oneLine(subject.text),
    text: body.text,
    problems: [...subject.problems.map((p) => `assunto: ${p.replace('mensagem vazia', 'assunto vazio')}`), ...body.problems],
  };
}

// ---------- Erros do SMTP ----------

/**
 * O que fazer com uma falha de envio:
 *  - invalid: o endereço não existe (5.1.x, 550/551/553 no RCPT) → mensagem "invalid", sem nova tentativa;
 *  - rejected: o servidor do destinatário recusou esta mensagem (política/spam, caixa cheia) → "failed", sem nova tentativa;
 *  - account: o problema é da conta que envia (autenticação, conexão, cota diária, remetente recusado)
 *    → conta tirada dos disparos e a mensagem volta para a fila sem gastar tentativa;
 *  - retry: temporário (4xx) ou desconhecido → tenta de novo até o limite de tentativas.
 */
export type SmtpErrorKind = 'invalid' | 'rejected' | 'account' | 'retry';

export interface SmtpErrorLike {
  code?: string;
  responseCode?: number;
  command?: string;
  response?: string;
  message?: string;
}

const ACCOUNT_CODES = new Set(['EAUTH', 'ENOAUTH', 'EOAUTH2', 'ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS', 'ETLS', 'EPROXY', 'ECONFIG']);
const NETWORK_CODES = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EHOSTUNREACH', 'ECONNRESET', 'EAI_AGAIN']);
/** Mensagens que indicam bloqueio ou limite da conta que envia, não do destinatário. */
const ACCOUNT_TEXT = /quota|sending limit|limit exceeded|rate limit|too many messages|sendasdenied|relay(ing)? (access )?denied|not owned|authenticat|sender address rejected|5\.4\.5|5\.7\.708|5\.7\.705/i;

export function classifySmtpError(err: SmtpErrorLike): SmtpErrorKind {
  const text = `${err.response ?? ''} ${err.message ?? ''}`;
  const code = err.responseCode ?? Number(/^\s*(\d{3})\b/.exec(err.response ?? '')?.[1] ?? 0);
  const enhanced = /\b([245])\.(\d{1,3})\.(\d{1,3})\b/.exec(text);
  const command = (err.command ?? '').toUpperCase();

  if (code === 530 || code === 534 || code === 535 || code === 454) return 'account';
  if (err.code && (ACCOUNT_CODES.has(err.code) || NETWORK_CODES.has(err.code))) {
    // EENVELOPE/EMESSAGE ficam para as regras abaixo; erro de rede ou autenticação é da conta.
    return 'account';
  }
  if (command === 'CONN' || command.startsWith('AUTH') || command === 'EHLO' || command === 'HELO' || command === 'STARTTLS') {
    return code >= 500 || !code ? 'account' : 'retry';
  }
  if (ACCOUNT_TEXT.test(text) && (code >= 400 || !code)) return code >= 500 ? 'account' : 'retry';
  if (code >= 400 && code < 500) return 'retry';
  if (code >= 500) {
    if (command === 'MAIL FROM') return 'account';
    if (enhanced && enhanced[1] === '5' && enhanced[2] === '1') return 'invalid';
    if (enhanced && enhanced[1] === '5' && enhanced[2] === '7') return 'rejected';
    if (command === 'RCPT TO' && (code === 550 || code === 551 || code === 553)) return 'invalid';
    return 'rejected';
  }
  return 'retry';
}

// ---------- Mail API da Hostinger ----------

export interface HostingerErrorLike {
  status: number;
  code: string | null;
  params?: Record<string, unknown>;
}

/**
 * Mesmo critério do SMTP para as respostas da Mail API da Hostinger:
 *  - 401/403, ERR_OVER_QUOTA → problema da conta (token revogado, caixa fora do token, cota);
 *  - 422 apontando o destinatário (params.to...) → endereço inválido; outro 422 → mensagem recusada;
 *  - 429, 5xx e falha de rede → temporário.
 */
export function classifyHostingerError(err: HostingerErrorLike): SmtpErrorKind {
  if (err.status === 401 || err.status === 403 || err.code === 'ERR_UNAUTHORIZED' || err.code === 'ERR_FORBIDDEN') return 'account';
  if (err.code === 'ERR_OVER_QUOTA' || err.code === 'ERR_PAYWALL') return 'account';
  if (err.status === 422 || err.code === 'ERR_VALIDATION_FAILED') {
    const fields = Object.keys(err.params ?? {});
    return fields.some((f) => /^(to|cc|bcc)\b/.test(f)) ? 'invalid' : 'rejected';
  }
  if (err.status === 413 || err.code === 'ERR_PAYLOAD_TOO_LARGE') return 'rejected';
  return 'retry';
}

/** Corpo do POST /send: a caixa é o remetente; o nome vai em displayName. */
export function hostingerSendBody(message: EmailMessage): {
  to: string[];
  displayName?: string;
  subject: string;
  text: string;
  html: string;
} {
  return {
    to: [message.to.address],
    ...(message.from.name ? { displayName: message.from.name } : {}),
    subject: message.subject,
    text: message.text,
    html: message.html,
  };
}

/** Escolhe a caixa do token: a do e-mail informado ou, sem e-mail, a única disponível. */
export function pickMailbox<T extends { address: string }>(mailboxes: T[], fromEmail: string | null): T | string {
  if (!mailboxes.length) return 'O token não dá acesso a nenhuma caixa de e-mail';
  const list = mailboxes.map((m) => m.address).join(', ');
  if (!fromEmail) return mailboxes.length === 1 ? mailboxes[0] : `Informe qual caixa usar: ${list}`;
  return mailboxes.find((m) => m.address.toLowerCase() === fromEmail.toLowerCase()) ?? `O token não dá acesso a ${fromEmail}. Caixas disponíveis: ${list}`;
}
