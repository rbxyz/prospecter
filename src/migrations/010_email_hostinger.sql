-- Conta de e-mail pela Mail API da Hostinger (https://api.mail.hostinger.com), além do SMTP.
-- O token só serve para os envios: nunca vai para o painel nem para as views de leitura.
ALTER TABLE instances ADD COLUMN email_transport text NOT NULL DEFAULT 'smtp'
  CHECK (email_transport IN ('smtp', 'hostinger'));
ALTER TABLE instances ADD COLUMN api_token text;
ALTER TABLE instances ADD COLUMN mailbox_id text;  -- resourceId da caixa na Hostinger (AC...), vem de GET /api/v1/me
