import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildEmail,
  classifyHostingerError,
  classifySmtpError,
  hostingerSendBody,
  pickMailbox,
  isPublicHttps,
  normalizeEmail,
  parseEmailList,
  parseUnsubscribeToken,
  renderEmail,
  textToHtml,
  unsubscribeToken,
  validateEmailTemplate,
} from '../src/email-map.ts';
import { contactVars } from '../src/template.ts';

test('normalizeEmail limpa e valida', () => {
  assert.equal(normalizeEmail('  <Maria.Silva@Exemplo.com.BR> '), 'maria.silva@exemplo.com.br');
  assert.equal(normalizeEmail('mailto:joao@acme.io'), 'joao@acme.io');
  assert.equal(normalizeEmail('joao@acme'), null, 'sem TLD');
  assert.equal(normalizeEmail('joao acme@x.com'), null, 'com espaço');
  assert.equal(normalizeEmail('joao..silva@x.com'), null);
  assert.equal(normalizeEmail(''), null);
  assert.equal(normalizeEmail(null), null);
});

test('parseEmailList separa vários e-mails e tira repetidos', () => {
  assert.deepEqual(parseEmailList('a@x.com; B@X.com / a@x.com, lixo'), ['a@x.com', 'b@x.com']);
  assert.deepEqual(parseEmailList(undefined), []);
});

test('isPublicHttps só aceita HTTPS fora da rede local', () => {
  assert.equal(isPublicHttps('https://prospecter.allpines.com.br'), true);
  assert.equal(isPublicHttps('http://prospecter.allpines.com.br'), false);
  assert.equal(isPublicHttps('https://localhost:3000'), false);
  assert.equal(isPublicHttps('https://192.168.0.10'), false);
  assert.equal(isPublicHttps('lixo'), false);
});

test('token de descadastro: confere a assinatura', () => {
  const token = unsubscribeToken(42, 'segredo');
  assert.equal(parseUnsubscribeToken(token, 'segredo'), 42);
  assert.equal(parseUnsubscribeToken(token, 'outro-segredo'), null);
  assert.equal(parseUnsubscribeToken(token.replace(/^42\./, '43.'), 'segredo'), null, 'trocar o id invalida');
  assert.equal(parseUnsubscribeToken('42', 'segredo'), null);
});

test('buildEmail põe rodapé, HTML e List-Unsubscribe com One-Click', () => {
  const m = buildEmail({
    from: { name: 'Ruan · Allpines', email: 'ruan@allpines.com.br' },
    to: { name: 'Maria', email: 'maria@x.com' },
    subject: 'Oi\nBcc: x@y.com',
    text: 'Olá Maria,\n\nveja https://revender.app.\n\nAbraço',
    unsubscribeUrl: 'https://p.allpines.com.br/unsubscribe/1.abc',
  });
  assert.equal(m.subject, 'Oi Bcc: x@y.com', 'assunto numa linha só');
  assert.match(m.text, /--\nSe não quiser mais receber nossos e-mails, descadastre-se aqui: https:\/\/p\.allpines\.com\.br\/unsubscribe\/1\.abc$/);
  assert.match(m.html, /<a href="https:\/\/revender\.app">https:\/\/revender\.app<\/a>\./, 'link sem o ponto final');
  assert.match(m.html, /descadastre-se aqui<\/a>/);
  assert.equal(m.headers['List-Unsubscribe'], '<https://p.allpines.com.br/unsubscribe/1.abc>, <mailto:ruan@allpines.com.br?subject=Descadastrar>');
  assert.equal(m.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
});

test('buildEmail sem link público: descadastro por resposta e mailto no reply-to', () => {
  const m = buildEmail({
    from: { email: 'ruan@allpines.com.br' },
    replyTo: 'comercial@allpines.com.br',
    to: { email: 'maria@x.com' },
    subject: 'Oi',
    text: 'Texto <b>',
  });
  assert.match(m.text, /responda com a palavra SAIR\.$/);
  assert.equal(m.headers['List-Unsubscribe'], '<mailto:comercial@allpines.com.br?subject=Descadastrar>');
  assert.equal(m.headers['List-Unsubscribe-Post'], undefined);
  assert.equal(m.replyTo, 'comercial@allpines.com.br');
  assert.match(m.html, /Texto &lt;b&gt;/);
});

test('textToHtml quebra parágrafos e linhas', () => {
  assert.equal(textToHtml('a\nb\n\nc'), '<p>a<br>b</p>\n<p>c</p>');
});

test('validateEmailTemplate exige assunto e confere a marcação dos dois', () => {
  assert.deepEqual(validateEmailTemplate('Oi {{nome}}', 'Corpo'), []);
  assert.deepEqual(validateEmailTemplate('', 'Corpo'), ['O assunto está vazio']);
  assert.equal(validateEmailTemplate('Oi {nome}', 'Corpo {x}')[0].startsWith('Assunto:'), true);
  assert.equal(validateEmailTemplate('Oi {nome}', 'Corpo {x}').length, 2);
});

test('renderEmail bloqueia variável vazia no assunto e usa {{lead}} nos links', () => {
  const vars = contactVars({ name: 'Maria', phone: null, email: 'maria@x.com', contact_id: 7, vars: {} });
  const ok = renderEmail({ subject: 'Oi {{primeiro_nome}}', template: 'https://revender.app/?utm_content=lead_{{lead}} ({{email}})' }, vars);
  assert.deepEqual(ok, { subject: 'Oi Maria', text: 'https://revender.app/?utm_content=lead_7 (maria@x.com)', problems: [] });
  const bad = renderEmail({ subject: 'Proposta para {{empresa}}', template: 'Oi' }, vars);
  assert.deepEqual(bad.problems, ['assunto: {{empresa}} vazio para este contato']);
  assert.equal(contactVars({ name: '', phone: null, vars: {} }).lead, 'teste');
});

test('classifySmtpError separa destinatário, conta e falha temporária', () => {
  const cases: [Parameters<typeof classifySmtpError>[0], string][] = [
    [{ code: 'EENVELOPE', responseCode: 550, command: 'RCPT TO', response: '550 5.1.1 <x@y.com>: Recipient address rejected: User unknown' }, 'invalid'],
    [{ code: 'EENVELOPE', responseCode: 553, command: 'RCPT TO', response: '553 sorry, that domain is not in my list' }, 'invalid'],
    [{ code: 'EENVELOPE', responseCode: 550, command: 'RCPT TO', response: '550 5.7.1 Message rejected as spam' }, 'rejected'],
    [{ code: 'EMESSAGE', responseCode: 552, command: 'DATA', response: '552 5.2.2 Mailbox full' }, 'rejected'],
    [{ code: 'EAUTH', responseCode: 535, command: 'AUTH PLAIN', response: '535 5.7.8 Username and Password not accepted' }, 'account'],
    [{ code: 'ECONNECTION', command: 'CONN', message: 'Connection closed unexpectedly' }, 'account'],
    [{ code: 'ETIMEDOUT', message: 'Greeting never received' }, 'account'],
    [{ code: 'EENVELOPE', responseCode: 550, command: 'MAIL FROM', response: '550 5.7.1 Sender not allowed' }, 'account'],
    [{ code: 'EMESSAGE', responseCode: 550, command: 'DATA', response: '550 5.4.5 Daily user sending quota exceeded' }, 'account'],
    [{ code: 'EENVELOPE', responseCode: 554, command: 'RCPT TO', response: '554 5.2.0 STOREDRV.Submission.Exception:SendAsDeniedException' }, 'account'],
    [{ code: 'EENVELOPE', responseCode: 451, command: 'RCPT TO', response: '451 4.7.1 Greylisted, try again later' }, 'retry'],
    [{ code: 'EMESSAGE', responseCode: 421, command: 'DATA', response: '421 4.7.0 Temporary System Problem' }, 'retry'],
    [{ message: 'algo estranho' }, 'retry'],
  ];
  for (const [err, kind] of cases) assert.equal(classifySmtpError(err), kind, err.response ?? err.message);
});

test('classifyHostingerError separa conta, destinatário inválido, recusa e temporário', () => {
  assert.equal(classifyHostingerError({ status: 401, code: 'ERR_UNAUTHORIZED' }), 'account');
  assert.equal(classifyHostingerError({ status: 403, code: 'ERR_FORBIDDEN' }), 'account');
  assert.equal(classifyHostingerError({ status: 422, code: 'ERR_OVER_QUOTA' }), 'account');
  assert.equal(classifyHostingerError({ status: 422, code: 'ERR_VALIDATION_FAILED', params: { 'to.0': ['inválido'] } }), 'invalid');
  assert.equal(classifyHostingerError({ status: 422, code: 'ERR_VALIDATION_FAILED', params: { subject: ['longo'] } }), 'rejected');
  assert.equal(classifyHostingerError({ status: 429, code: 'ERR_RATE_LIMITED' }), 'retry');
  assert.equal(classifyHostingerError({ status: 502, code: 'ERR_UPSTREAM_UNAVAILABLE' }), 'retry');
  assert.equal(classifyHostingerError({ status: 0, code: 'ERR_NETWORK' }), 'retry');
});

test('hostingerSendBody usa a caixa como remetente e mantém texto, HTML e rodapé', () => {
  const message = buildEmail({
    from: { name: 'Ruan · Revender', email: 'ruan@revender.app' },
    to: { name: 'Ana', email: 'ana@exemplo.com' },
    subject: 'Oi',
    text: 'Corpo https://www.revender.app/vendedor?utm_content=lead_1',
  });
  const body = hostingerSendBody(message);
  assert.deepEqual(body.to, ['ana@exemplo.com']);
  assert.equal(body.displayName, 'Ruan · Revender');
  assert.equal(body.subject, 'Oi');
  assert.match(body.text, /responda com a palavra SAIR/);
  assert.match(body.html, /utm_content=lead_1/);
  assert.equal('from' in body, false);
});

test('pickMailbox escolhe a caixa do remetente ou a única do token', () => {
  const boxes = [{ resourceId: 'AC1', address: 'Ruan@Revender.app' }, { resourceId: 'AC2', address: 'contato@revender.app' }];
  assert.deepEqual(pickMailbox(boxes, 'ruan@revender.app'), boxes[0]);
  assert.deepEqual(pickMailbox([boxes[1]], null), boxes[1]);
  assert.match(pickMailbox(boxes, null) as string, /Informe qual caixa/);
  assert.match(pickMailbox(boxes, 'outro@x.com') as string, /não dá acesso a outro@x.com/);
  assert.match(pickMailbox([], null) as string, /nenhuma caixa/);
});
