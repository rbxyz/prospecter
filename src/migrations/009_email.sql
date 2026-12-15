-- Prospecção por e-mail (SMTP). Uma conta de e-mail é uma "instância" com provider = 'email', então
-- limite diário, habilitar/desabilitar, intervalo, horários sorteados e campaigns.instances valem igual.
ALTER TABLE instances DROP CONSTRAINT instances_provider_check;
ALTER TABLE instances ADD CONSTRAINT instances_provider_check CHECK (provider IN ('evolution', 'cloud', 'email'));
ALTER TABLE instances ADD COLUMN smtp_host text;
ALTER TABLE instances ADD COLUMN smtp_port integer;
ALTER TABLE instances ADD COLUMN smtp_secure boolean;           -- true = TLS direto (465); false = STARTTLS (587)
ALTER TABLE instances ADD COLUMN smtp_user text;
ALTER TABLE instances ADD COLUMN smtp_password text;            -- nunca vai para o painel
ALTER TABLE instances ADD COLUMN from_name text;
ALTER TABLE instances ADD COLUMN from_email text;
ALTER TABLE instances ADD COLUMN reply_to text;
-- connected = o último teste/envio autenticou no servidor; error = autenticação, conexão ou bloqueio da conta.
ALTER TABLE instances ADD COLUMN email_status text CHECK (email_status IN ('connected', 'error'));
ALTER TABLE instances ADD COLUMN email_error text;
ALTER TABLE instances ADD COLUMN email_checked_at timestamptz;

-- Contatos só com e-mail (ex.: telefone fixo, sem WhatsApp). phone_key continua sendo a chave de quem
-- tem telefone; quem não tem é deduplicado pelo e-mail normalizado.
ALTER TABLE contacts ALTER COLUMN phone DROP NOT NULL;
ALTER TABLE contacts ALTER COLUMN phone_key DROP NOT NULL;
ALTER TABLE contacts ADD COLUMN email text;
ALTER TABLE contacts ADD COLUMN email_key text;                 -- e-mail em minúsculas, sem espaços
ALTER TABLE contacts ADD CONSTRAINT contacts_has_channel CHECK (phone_key IS NOT NULL OR email_key IS NOT NULL);
CREATE INDEX contacts_email_key_idx ON contacts (email_key);
CREATE UNIQUE INDEX contacts_email_only_key ON contacts (email_key) WHERE phone_key IS NULL;

-- Campanha de e-mail: assunto com o mesmo motor de template (variáveis e variações).
ALTER TABLE campaigns DROP CONSTRAINT campaigns_provider_check;
ALTER TABLE campaigns ADD CONSTRAINT campaigns_provider_check CHECK (provider IN ('evolution', 'cloud', 'email'));
ALTER TABLE campaigns ADD COLUMN subject text;

ALTER TABLE messages ADD COLUMN to_email text;
ALTER TABLE messages ADD COLUMN email_message_id text;          -- Message-ID, para casar respostas no futuro

-- O registro de envios também guarda o e-mail: quem já recebeu por qualquer canal não recebe de novo.
ALTER TABLE send_ledger ADD COLUMN email_key text;
ALTER TABLE send_ledger DROP CONSTRAINT send_ledger_check;
ALTER TABLE send_ledger ADD CONSTRAINT send_ledger_check CHECK (phone_key IS NOT NULL OR wt_prospect_id IS NOT NULL OR email_key IS NOT NULL);
CREATE INDEX send_ledger_email_key_idx ON send_ledger (email_key);
