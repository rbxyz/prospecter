/**
 * Cliente da Mail API da Hostinger (https://docs.hostinger.com/emails/mail-api).
 * O token é criado no hPanel, em Agentic Mail → API access, e vale para as caixas de um pedido de e-mail.
 * O remetente é a própria caixa: a API não aceita outro "from", Reply-To nem cabeçalhos próprios.
 */
import type { HostingerErrorLike } from './email-map.ts';

const BASE = 'https://api.mail.hostinger.com/api/v1';

export interface HostingerMailbox {
  resourceId: string;
  address: string;
}

export interface HostingerSendBody {
  to: string[];
  displayName?: string;
  subject: string;
  text: string;
  html: string;
}

export class HostingerError extends Error implements HostingerErrorLike {
  status: number;
  code: string | null;
  params: Record<string, unknown>;
  retryAfter: number | null;
  constructor(status: number, body: { error?: string; code?: string; params?: Record<string, unknown> } | null, retryAfter: number | null) {
    const code = body?.code ?? null;
    super(`Hostinger ${status}${code ? ` ${code}` : ''}: ${body?.error ?? 'erro sem descrição'}`);
    this.status = status;
    this.code = code;
    this.params = body?.params ?? {};
    this.retryAfter = retryAfter;
  }
}

async function call<T>(token: string, method: string, path: string, body?: unknown): Promise<T | null> {
  let res: Response;
  try {
    res = await fetch(`${BASE}${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, accept: 'application/json', ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(30_000),
    });
  } catch (err) {
    // Rede ou timeout: status 0, tratado como temporário.
    throw new HostingerError(0, { error: (err as Error).message, code: 'ERR_NETWORK' }, null);
  }
  if (res.status === 204) return null;
  const text = await res.text();
  let json: any = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { error: text.slice(0, 300) };
  }
  if (!res.ok) {
    const retry = Number(res.headers.get('retry-after'));
    throw new HostingerError(res.status, json, Number.isFinite(retry) && retry > 0 ? retry : null);
  }
  return json as T;
}

export const hostinger = {
  /** Caixas que o token alcança (também serve para conferir o token). */
  mailboxes: async (token: string): Promise<HostingerMailbox[]> =>
    (await call<{ data: { mailboxes: HostingerMailbox[] } }>(token, 'GET', '/me'))?.data?.mailboxes ?? [],

  /** Aceito para entrega (204). Falha de entrega posterior não volta nesta chamada. */
  send: (token: string, mailboxId: string, body: HostingerSendBody) =>
    call<null>(token, 'POST', `/mailboxes/${encodeURIComponent(mailboxId)}/send`, body),
};
