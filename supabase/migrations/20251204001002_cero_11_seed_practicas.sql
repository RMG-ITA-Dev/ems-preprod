-- Migración cero — Fase 4 (plan §4.1/§4.2): seed de practicas (8), categories (61) y
-- activity_codes (24 + ADM). Fuente: bugs/migracion_cero/practicas.md /
-- bugs/practicas/Configuracion_Practicas_EMS.md, columna "Rol por Defecto" ya cerrada
-- (bugs/migracion_cero/autoria/default_app_role.md — 61/61 filas con rol, cero NULL).
-- Depende de: nada (practicas es la base de este archivo). cero_14/cero_15 dependen de este.

-- 1. Practicas (8) — códigos 0-7. Firmwide no tiene categorías propias, por eso
-- allows_rates_activities queda en false para ella; las 7 restantes sí ofrecen tarifas y
-- actividades (categories/activity_codes sembradas más abajo), por eso true.
-- Baja Jauregui (26/11/2026, D-8): las prácticas 2–7 quedan inactivas.
INSERT INTO public.practicas (code, name, abbreviation, allows_rates_activities, is_active) VALUES
  (0, 'Firmwide',                    'FIR', false, true),
  (1, 'Auditoría',                   'AUD', true,  true),
  (2, 'Compliance',                  'COM', true,  false),
  (3, 'Tax & Advisory',              'TAX', true,  false),
  (4, 'Precios de Transferencias',   'PTR', true,  false),
  (5, 'M&A',                         'MYA', true,  false),
  (6, 'Legal',                       'LEG', true,  false),
  (7, 'Growth & Strategy',           'GYS', true,  false)
ON CONFLICT (code) DO NOTHING;

-- 2. Categories (61) — AUD 15 + COM 8 + TAX 8 + PTR 8 + MYA 8 + LEG 6 + GYS 8. Firmwide sin
-- categorías (decisión del plan §4.2). Tarifas Alta=Baja donde el catálogo maestro no define
-- temporada alta (informe §6.2); las 15 de Auditoría llevan los rates de ETL 04. default_app_role
-- mapeado por nombre de categoría, cerrado por el operador 2026-08-23 (autoria/default_app_role.md)
-- — cero NULL; Supervisor = 'manager' en las 6 prácticas (ETL fase 1). default_role_key NO se asigna
-- aquí: authorization_roles todavía no existe como contenido; se completa al final de cero_13.
INSERT INTO public.categories (
  practica_id, category_name, display_order, can_approve_wo, can_approve_timesheets,
  rate_high_bob, rate_low_bob, rate_high_usd, rate_low_usd, default_app_role
)
SELECT p.practica_id, v.category_name, v.display_order, v.can_approve_wo, v.can_approve_timesheets,
       v.rate_high_bob, v.rate_low_bob, v.rate_high_usd, v.rate_low_usd,
       v.default_app_role::public.app_role
FROM (VALUES
  -- Auditoría (15) — rates de ETL 04 (RatesAuditoria, departamento Audit): BOB = USD x 12; temporada BAJA propia desde el 11/11/2026 (D31; antes Alta=Baja).
  -- Supervisor sugiere 'manager' (ETL fase 1, F1-CA03); las 3 categorías de especialista usan "ITA"
  -- (no "IT"), el nombre vigente en la app, role_key ita_* y plantillas de correo.
  ('AUD', 'Socio',                          1,  true,  true,  2400, 1620, 200,  135,  'partner'),
  ('AUD', 'SQR',                            2,  true,  false, 2160, 1512, 180,  126,  'sqr'),
  ('AUD', 'Director',                       3,  true,  true,  960,  696,  80,   58,   'director'),
  ('AUD', 'Gerente',                        4,  true,  true,  960,  696,  80,   58,   'manager'),
  ('AUD', 'Supervisor',                     5,  false, false, 360,  288,  30,   24,   'manager'),
  ('AUD', 'Senior',                         6,  false, false, 360,  288,  30,   24,   'senior'),
  ('AUD', 'Semi-Senior',                    7,  false, false, 216,  168,  18,   14,   'semisenior'),
  ('AUD', 'Asistente',                      8,  false, false, 120,  96,   10,   8,    'staff'),
  ('AUD', 'Pasante',                        9,  false, false, 120,  96,   10,   8,    'staff'),
  ('AUD', 'Gerente - Especialista ITA',     10, false, false, 960,  696,  80,   58,   'specialist_it'),
  ('AUD', 'Senior - Especialista ITA',      11, false, false, 960,  696,  80,   58,   'senior'),
  ('AUD', 'Asistente - Especialista ITA',   12, false, false, 216,  168,  18,   14,   'staff'),
  ('AUD', 'Gerente - Especialista Tax',     13, false, false, 960,  696,  80,   58,   'specialist_tax'),
  ('AUD', 'Senior - Especialista Tax',      14, false, false, 960,  696,  80,   58,   'senior'),
  ('AUD', 'Asistente - Especialista Tax',   15, false, false, 216,  168,  18,   14,   'staff'),
  -- Compliance (8)
  ('COM', 'Socio',                          1,  true,  true,  280,  280,  28,   28,   'partner'),
  ('COM', 'Director',                       2,  true,  true,  250,  250,  25,   25,   'director'),
  ('COM', 'Gerente',                        3,  false, true,  180,  180,  18,   18,   'manager'),
  ('COM', 'Supervisor',                     4,  false, false, 120,  120,  12,   12, 'manager'),
  ('COM', 'Senior',                         5,  false, false, 80,   80,   8,    8,    'senior'),
  ('COM', 'Semi Senior',                    6,  false, false, 50,   50,   5,    5,    'semisenior'),
  ('COM', 'Asistente',                      7,  false, false, 25,   25,   2.5,  2.5,  'staff'),
  ('COM', 'Pasante',                        8,  false, false, 0,    0,    0,    0,    'staff'),
  -- Tax & Advisory (8)
  ('TAX', 'Socio',                          1,  true,  true,  308,  308,  30.8, 30.8, 'partner'),
  ('TAX', 'Director',                       2,  true,  true,  275,  275,  27.5, 27.5, 'director'),
  ('TAX', 'Gerente',                        3,  false, true,  198,  198,  19.8, 19.8, 'manager'),
  ('TAX', 'Supervisor',                     4,  false, false, 132,  132,  13.2, 13.2, 'manager'),
  ('TAX', 'Senior',                         5,  false, false, 88,   88,   8.8,  8.8,  'senior'),
  ('TAX', 'Semi Senior',                    6,  false, false, 55,   55,   5.5,  5.5,  'semisenior'),
  ('TAX', 'Asistente',                      7,  false, false, 27.5, 27.5, 2.75, 2.75, 'staff'),
  ('TAX', 'Pasante',                        8,  false, false, 0,    0,    0,    0,    'staff'),
  -- Precios de Transferencias (8)
  ('PTR', 'Socio',                          1,  true,  true,  308,  308,  30.8, 30.8, 'partner'),
  ('PTR', 'Director',                       2,  true,  true,  275,  275,  27.5, 27.5, 'director'),
  ('PTR', 'Gerente',                        3,  false, true,  198,  198,  19.8, 19.8, 'manager'),
  ('PTR', 'Supervisor',                     4,  false, false, 132,  132,  13.2, 13.2, 'manager'),
  ('PTR', 'Senior',                         5,  false, false, 88,   88,   8.8,  8.8,  'senior'),
  ('PTR', 'Semi Senior',                    6,  false, false, 55,   55,   5.5,  5.5,  'semisenior'),
  ('PTR', 'Asistente',                      7,  false, false, 27.5, 27.5, 2.75, 2.75, 'staff'),
  ('PTR', 'Pasante',                        8,  false, false, 0,    0,    0,    0,    'staff'),
  -- M&A (8)
  ('MYA', 'Socio',                          1,  true,  true,  308,  308,  30.8, 30.8, 'partner'),
  ('MYA', 'Director',                       2,  true,  true,  275,  275,  27.5, 27.5, 'director'),
  ('MYA', 'Gerente',                        3,  false, true,  198,  198,  19.8, 19.8, 'manager'),
  ('MYA', 'Supervisor',                     4,  false, false, 132,  132,  13.2, 13.2, 'manager'),
  ('MYA', 'Senior',                         5,  false, false, 88,   88,   8.8,  8.8,  'senior'),
  ('MYA', 'Semi Senior',                    6,  false, false, 55,   55,   5.5,  5.5,  'semisenior'),
  ('MYA', 'Asistente',                      7,  false, false, 27.5, 27.5, 2.75, 2.75, 'staff'),
  ('MYA', 'Pasante',                        8,  false, false, 0,    0,    0,    0,    'staff'),
  -- Legal (6)
  ('LEG', 'Socio',                          1,  true,  true,  308,  308,  30.8, 30.8, 'partner'),
  ('LEG', 'Director',                       2,  true,  true,  275,  275,  27.5, 27.5, 'director'),
  ('LEG', 'Gerente/Asociado Senior',        3,  false, true,  198,  198,  19.8, 19.8, 'manager'),
  ('LEG', 'Asociado',                       4,  false, false, 88,   88,   8.8,  8.8,  'senior'),
  ('LEG', 'Asociado Junior',                5,  false, false, 55,   55,   5.5,  5.5,  'semisenior'),
  ('LEG', 'Abogado practicante',            6,  false, false, 27.5, 27.5, 2.75, 2.75, 'staff'),
  -- Growth & Strategy (8)
  ('GYS', 'Socio',                          1,  true,  true,  308,  308,  30.8, 30.8, 'partner'),
  ('GYS', 'Director',                       2,  true,  true,  275,  275,  27.5, 27.5, 'director'),
  ('GYS', 'Gerente',                        3,  false, true,  198,  198,  19.8, 19.8, 'manager'),
  ('GYS', 'Supervisor',                     4,  false, false, 132,  132,  13.2, 13.2, 'manager'),
  ('GYS', 'Senior',                         5,  false, false, 88,   88,   8.8,  8.8,  'senior'),
  ('GYS', 'Semi Senior',                    6,  false, false, 55,   55,   5.5,  5.5,  'semisenior'),
  ('GYS', 'Asistente',                      7,  false, false, 27.5, 27.5, 2.75, 2.75, 'staff'),
  ('GYS', 'Pasante',                        8,  false, false, 0,    0,    0,    0,    'staff')
) AS v(abbrev, category_name, display_order, can_approve_wo, can_approve_timesheets,
       rate_high_bob, rate_low_bob, rate_high_usd, rate_low_usd, default_app_role)
JOIN public.practicas p ON p.abbreviation = v.abbrev
ON CONFLICT (practica_id, category_name) DO NOTHING;

-- 3. Activity codes (24 + ADM) — esquema ordinal {ABREV}-A{n}. Cero códigos de las
-- poblaciones legacy A/B (informe §5.0): ninguno de PLN/FLD/REV/DOC/MTG/TRV/TRN se recrea.
INSERT INTO public.activity_codes (activity_code, description, practica_id)
SELECT v.code, v.description, p.practica_id
FROM (VALUES
  ('AUD-A1', 'Actividades Previas',        'AUD'),
  ('AUD-A2', 'Planificación',               'AUD'),
  ('AUD-A3', 'Ejecución',                   'AUD'),
  ('AUD-A4', 'Informes',                    'AUD'),
  ('AUD-A5', 'Actividades IT Audit',        'AUD'),
  ('AUD-A6', 'Actividades Tax',             'AUD'),
  ('COM-A1', 'Planificación',               'COM'),
  ('COM-A2', 'Ejecución',                   'COM'),
  ('COM-A3', 'Informes y discusiones',      'COM'),
  ('TAX-A1', 'Planificación',               'TAX'),
  ('TAX-A2', 'Ejecución',                   'TAX'),
  ('TAX-A3', 'Informes y discusiones',      'TAX'),
  ('PTR-A1', 'Planificación',               'PTR'),
  ('PTR-A2', 'Ejecución',                   'PTR'),
  ('PTR-A3', 'Informes y discusiones',      'PTR'),
  ('MYA-A1', 'Planificación',               'MYA'),
  ('MYA-A2', 'Ejecución',                   'MYA'),
  ('MYA-A3', 'Informes y discusiones',      'MYA'),
  ('LEG-A1', 'Planificación',               'LEG'),
  ('LEG-A2', 'Ejecución',                   'LEG'),
  ('LEG-A3', 'Informes y discusiones',      'LEG'),
  ('GYS-A1', 'Planificación',               'GYS'),
  ('GYS-A2', 'Ejecución',                   'GYS'),
  ('GYS-A3', 'Informes y discusiones',      'GYS')
) AS v(code, description, abbrev)
JOIN public.practicas p ON p.abbreviation = v.abbrev
ON CONFLICT (activity_code) WHERE (is_active = true) DO NOTHING;

-- 1113-235: actividades de especialidad de Auditoría. IT Audit solo para ita_*, Tax solo para tax_*; las
-- demás quedan generales (specialty NULL). La marca va en la fila (activity_id), no en el código.
UPDATE public.activity_codes ac
   SET specialty = v.specialty
  FROM (VALUES ('AUD-A5', 'ita'), ('AUD-A6', 'tax')) AS v(code, specialty),
       public.practicas p
 WHERE p.abbreviation = 'AUD'
   AND ac.practica_id = p.practica_id
   AND ac.activity_code = v.code
   AND ac.specialty IS DISTINCT FROM v.specialty;

-- La fila ADM: actividad de sistema, no cuelga de ninguna práctica (diseño is_system, informe
-- §5, plan §2.2.1). Descripción 'Administrative' — estado final real antes del incidente de
-- purga (20260217233439 la actualizó de 'Administration' a 'Administrative').
INSERT INTO public.activity_codes (activity_code, description, is_system, practica_id)
VALUES ('ADM', 'Administrative', true, NULL)
ON CONFLICT (activity_code) WHERE (is_active = true) DO NOTHING;
