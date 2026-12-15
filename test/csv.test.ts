import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parseContactsInput, parseCsv } from '../src/csv.ts';

test('parseCsv detecta ";" e trata aspas', () => {
  const rows = parseCsv('﻿Telefone;Nome;Empresa\r\n11999998888;"Silva; Maria";"Acme ""SA"""\r\n');
  assert.deepEqual(rows, [{ telefone: '11999998888', nome: 'Silva; Maria', empresa: 'Acme "SA"' }]);
});

test('parseCsv com vírgula e linhas em branco', () => {
  const rows = parseCsv('phone,name\n5511999998888,João\n\n21988887777,Ana\n');
  assert.equal(rows.length, 2);
  assert.equal(rows[1].name, 'Ana');
});

test('parseContactsInput separa telefone/nome e mantém o resto como variáveis', () => {
  const [c] = parseContactsInput('Celular;Nome;Empresa\n11999998888;Maria;Acme');
  assert.deepEqual(c, { phoneRaw: '11999998888', emailRaw: '', name: 'Maria', vars: { empresa: 'Acme' } });
});

test('parseContactsInput aceita um telefone por linha (com nome opcional)', () => {
  const list = parseContactsInput('11999998888\n21988887777;Ana Souza\n');
  assert.deepEqual(list, [
    { phoneRaw: '11999998888', emailRaw: '', name: '', vars: {} },
    { phoneRaw: '21988887777', emailRaw: '', name: 'Ana Souza', vars: {} },
  ]);
});

test('parseContactsInput lê a coluna de e-mail (com ou sem telefone)', () => {
  const [a, b] = parseContactsInput('E-mail;Nome;Telefone;Empresa\nmaria@x.com;Maria;;Acme\njoao@y.com;João;11999998888;Beta');
  assert.deepEqual(a, { phoneRaw: '', emailRaw: 'maria@x.com', name: 'Maria', vars: { empresa: 'Acme' } });
  assert.equal(b.phoneRaw, '11999998888');
  assert.equal(b.emailRaw, 'joao@y.com');
});

test('parseContactsInput aceita um e-mail por linha', () => {
  assert.deepEqual(parseContactsInput('ana@x.com;Ana\n11999998888'), [
    { phoneRaw: '', emailRaw: 'ana@x.com', name: 'Ana', vars: {} },
    { phoneRaw: '11999998888', emailRaw: '', name: '', vars: {} },
  ]);
});
