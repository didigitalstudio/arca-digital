-- Esquema mínimo para emitir con ARCA (PostgreSQL 13 o posterior).
-- Idempotente. No depende de otras tablas: relacioná arca_invoices.id con las tuyas.

-- 1. Ticket de acceso (TA) de WSAA, cifrado, con bloqueo de renovación.
CREATE TABLE IF NOT EXISTS arca_tickets (
  cache_key     text PRIMARY KEY,             -- arca:ambiente:servicio:huella-del-certificado
  ciphertext    text,
  nonce         text,
  expires_at    timestamptz,
  renewal_owner uuid,
  renewal_until timestamptz,
  updated_at    timestamptz NOT NULL DEFAULT now()
);

-- 2. Solicitudes de emisión (máquina de estados).
CREATE TABLE IF NOT EXISTS arca_requests (
  id              uuid PRIMARY KEY,           -- lo genera tu sistema: es la clave de idempotencia
  environment     text NOT NULL CHECK (environment IN ('homologacion', 'produccion')),
  cuit            text NOT NULL CHECK (cuit ~ '^[1-9][0-9]{10}$'),
  point_of_sale   integer NOT NULL,
  voucher_type    integer NOT NULL,
  state           text NOT NULL CHECK (state IN ('requested', 'uncertain', 'authorized', 'rejected', 'cancelled', 'released')),
  content_hash    text NOT NULL,              -- SHA-256 del pedido: mismo id con otro contenido es un error
  voucher         jsonb NOT NULL,             -- lo que se envía a ARCA
  document        jsonb NOT NULL DEFAULT '{}'::jsonb, -- datos congelados para el PDF (emisor, receptor, renglones)
  reserved_number integer,
  send_started_at timestamptz,                -- se graba ANTES de enviar: si es NULL, nunca se envió
  send_count      integer NOT NULL DEFAULT 0, -- envíos hechos, siempre con el mismo número y contenido
  lease_owner     uuid,
  lease_until     timestamptz,
  conflict        boolean NOT NULL DEFAULT false, -- ARCA avisó que otro sistema pudo usar la serie
  needs_review    boolean NOT NULL DEFAULT false, -- requiere que lo mire una persona
  messages        jsonb NOT NULL DEFAULT '[]'::jsonb,
  decisions       jsonb NOT NULL DEFAULT '[]'::jsonb, -- quién reenvió, resolvió o liberó, y cuándo
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

-- Una sola solicitud en curso por serie. Este índice serializa la numeración.
CREATE UNIQUE INDEX IF NOT EXISTS arca_active_series
  ON arca_requests (environment, cuit, point_of_sale, voucher_type)
  WHERE state IN ('requested', 'uncertain');

CREATE INDEX IF NOT EXISTS arca_requests_state_idx ON arca_requests (state, updated_at);

-- 3. Comprobantes autorizados. Solo entra lo que tiene CAE.
CREATE TABLE IF NOT EXISTS arca_invoices (
  id             bigserial PRIMARY KEY,
  request_id     uuid NOT NULL UNIQUE REFERENCES arca_requests (id),
  environment    text NOT NULL CHECK (environment IN ('homologacion', 'produccion')),
  cuit           text NOT NULL,
  point_of_sale  integer NOT NULL,
  voucher_type   integer NOT NULL,
  number         integer NOT NULL,
  issue_date     date NOT NULL,
  cae            text NOT NULL CHECK (cae ~ '^[0-9]{14}$'),
  cae_expires_on date NOT NULL,
  voucher        jsonb NOT NULL,
  document       jsonb NOT NULL,
  observations   jsonb NOT NULL DEFAULT '[]'::jsonb, -- uso interno: no se imprimen
  pdf_path       text,
  authorized_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (environment, cuit, point_of_sale, voucher_type, number)
);

-- Un comprobante autorizado no se edita ni se borra: se corrige con una nota.
-- Solo se puede completar pdf_path, una vez.
CREATE OR REPLACE FUNCTION arca_invoices_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Un comprobante autorizado no se borra: se corrige con una nota de crédito';
  END IF;
  IF (to_jsonb(NEW) - 'pdf_path') IS DISTINCT FROM (to_jsonb(OLD) - 'pdf_path')
     OR (OLD.pdf_path IS NOT NULL AND NEW.pdf_path IS DISTINCT FROM OLD.pdf_path) THEN
    RAISE EXCEPTION 'Un comprobante autorizado no se edita: se corrige con una nota de crédito';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS arca_invoices_immutable ON arca_invoices;
CREATE TRIGGER arca_invoices_immutable BEFORE UPDATE OR DELETE ON arca_invoices
  FOR EACH ROW EXECUTE FUNCTION arca_invoices_guard();

CREATE OR REPLACE FUNCTION arca_no_truncate() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'Los comprobantes autorizados no se vacían';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS arca_invoices_no_truncate ON arca_invoices;
CREATE TRIGGER arca_invoices_no_truncate BEFORE TRUNCATE ON arca_invoices
  FOR EACH STATEMENT EXECUTE FUNCTION arca_no_truncate();

-- Los triggers no frenan al dueño de la tabla. En producción, la aplicación se conecta con un
-- rol sin DDL ni TRUNCATE. voucher y document tienen datos fiscales y bancarios: limitá quién
-- lee estas tablas y sus copias de seguridad.
