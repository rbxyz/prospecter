-- Contatos importados antes da 009 (WatchTower e CSV) guardavam o e-mail só em vars->>'email'.
-- Copia para email/email_key quando o campo tem um único endereço válido (mesma regra de normalizeEmail).
-- Todos esses contatos têm telefone, então o índice único de contatos só com e-mail não se aplica.
UPDATE contacts
SET email = lower(trim(vars->>'email')),
    email_key = lower(trim(vars->>'email'))
WHERE email_key IS NULL
  AND phone_key IS NOT NULL
  AND lower(trim(vars->>'email')) ~ '^[^\s@<>()\[\]\\,;:"]+@([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$'
  AND position('..' in vars->>'email') = 0;
