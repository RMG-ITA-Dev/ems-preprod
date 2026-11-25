-- Riesgos del EMS por OT (SOLO LECTURA: un SELECT, no escribe nada).
-- Cómo usarla: pegar en el SQL Editor de Supabase del ambiente a comparar y ejecutar.
-- Devuelve UNA fila con un JSON en la columna `datos` (el editor corta los resultados en 100 filas; con una sola celda no se pierde nada).
-- Copiar el valor de esa celda y guardarlo como riesgos_ems.json; luego:
--   node scripts/etl/reportes/generar-libro.mjs --dir <CSV v3> --perfil riesgos --ems riesgos_ems.json --out <archivo.xlsx>
--
-- La clave de correspondencia con el Legacy es el COT, que el ETL deja al final del nombre del encargo (" - 2026.11.087").
-- Se traen todos los encargos con COT al final (también los administrativos); el generador se queda con las OT de cliente del Legacy.
-- Un encargo puede tener más de una OT de trabajo (work_orders): sale una fila por cada una.
SELECT json_build_object(
  'generado', to_char(now() AT TIME ZONE 'America/La_Paz', 'YYYY-MM-DD"T"HH24:MI:SS'),
  'filas', COALESCE(json_agg(json_build_object(
    'cot', substring(e.engagement_name from '([0-9]{4}\.[0-9]{2}\.[0-9]{3})\s*$'),
    'engagement_code', e.engagement_code,
    'engagement_name', e.engagement_name,
    'engagement_status', e.status,
    'funcion', e.funcion,
    'society', so.name,
    'wo_id', w.wo_id,
    'approval_status', w.approval_status,
    'risk_level', w.risk_level,
    'risk_status', w.risk_status,
    'ceac_number', w.ceac_number,
    'ceac_completed_at', w.ceac_completed_at,
    'san_approval_id', w.san_approval_id,
    'san_completed_at', w.san_completed_at
  ) ORDER BY substring(e.engagement_name from '([0-9]{4}\.[0-9]{2}\.[0-9]{3})\s*$'), w.wo_id), '[]'::json)
)::text AS datos
FROM public.engagements e
LEFT JOIN public.work_orders w ON w.engagement_id = e.engagement_id
LEFT JOIN public.society so ON so.society_id = e.society_id
WHERE e.engagement_name ~ ' - [0-9]{4}\.[0-9]{2}\.[0-9]{3}\s*$';
