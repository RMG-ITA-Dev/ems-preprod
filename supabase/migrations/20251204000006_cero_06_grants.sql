SET check_function_bodies = false;
SET row_security = off;

-- Migración cero — set consolidado (bugs/migracion_cero/plan_v2.md Fase 2).
-- 06: grants de tabla, de columna (incluye el hardening PII de staff) y de rutina.
-- Fuente de autoría: bugs/migracion_cero/autoria/dump_full_baseline.sql (pg_dump --schema-only,
-- baseline de 184 migraciones + preseed). Extraído por bloque -- Name:/Type:/Schema: de pg_dump,
-- preservando el orden relativo original (orden topológico real de pg_dump, no reordenado a mano).
-- Ver docs/migraciones/DIFF-INTENCIONAL-consolidacion.md para los cambios deliberados vs baseline.

--
-- Name: FUNCTION admin_set_user_role(p_target_user_id uuid, p_new_role public.app_role, p_reason text); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.admin_set_user_role(p_target_user_id uuid, p_new_role public.app_role, p_reason text) TO anon;
GRANT ALL ON FUNCTION public.admin_set_user_role(p_target_user_id uuid, p_new_role public.app_role, p_reason text) TO authenticated;
GRANT ALL ON FUNCTION public.admin_set_user_role(p_target_user_id uuid, p_new_role public.app_role, p_reason text) TO service_role;


--
--
-- Name: FUNCTION admin_set_user_role_key(p_target_user_id uuid, p_new_role_key text, p_reason text); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.admin_set_user_role_key(p_target_user_id uuid, p_new_role_key text, p_reason text) TO anon;
GRANT ALL ON FUNCTION public.admin_set_user_role_key(p_target_user_id uuid, p_new_role_key text, p_reason text) TO authenticated;
GRANT ALL ON FUNCTION public.admin_set_user_role_key(p_target_user_id uuid, p_new_role_key text, p_reason text) TO service_role;


--
--
-- Name: FUNCTION admin_unblock_account(p_staff_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.admin_unblock_account(p_staff_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.admin_unblock_account(p_staff_id uuid) TO service_role;


--
--
-- Name: FUNCTION assign_user_role_atomic(p_user_id uuid); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.assign_user_role_atomic(p_user_id uuid) TO anon;
GRANT ALL ON FUNCTION public.assign_user_role_atomic(p_user_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.assign_user_role_atomic(p_user_id uuid) TO service_role;


--
--
-- Name: FUNCTION authorize_engagement_state_override(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.authorize_engagement_state_override() TO anon;
GRANT ALL ON FUNCTION public.authorize_engagement_state_override() TO authenticated;
GRANT ALL ON FUNCTION public.authorize_engagement_state_override() TO service_role;


--
--
-- Name: FUNCTION batch_upsert_worksheet_cells(p_worksheet_id uuid, p_cells jsonb); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.batch_upsert_worksheet_cells(p_worksheet_id uuid, p_cells jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.batch_upsert_worksheet_cells(p_worksheet_id uuid, p_cells jsonb) TO anon;
GRANT ALL ON FUNCTION public.batch_upsert_worksheet_cells(p_worksheet_id uuid, p_cells jsonb) TO authenticated;
GRANT ALL ON FUNCTION public.batch_upsert_worksheet_cells(p_worksheet_id uuid, p_cells jsonb) TO service_role;


--
--
-- Name: FUNCTION can_approve_timesheet(p_approver_auth_id uuid, p_period_id uuid); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.can_approve_timesheet(p_approver_auth_id uuid, p_period_id uuid) TO anon;
GRANT ALL ON FUNCTION public.can_approve_timesheet(p_approver_auth_id uuid, p_period_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.can_approve_timesheet(p_approver_auth_id uuid, p_period_id uuid) TO service_role;


--
--
-- Name: FUNCTION can_approve_timesheet_line(p_approver_auth_id uuid, p_period_id uuid, p_engagement_id uuid); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.can_approve_timesheet_line(p_approver_auth_id uuid, p_period_id uuid, p_engagement_id uuid) TO anon;
GRANT ALL ON FUNCTION public.can_approve_timesheet_line(p_approver_auth_id uuid, p_period_id uuid, p_engagement_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.can_approve_timesheet_line(p_approver_auth_id uuid, p_period_id uuid, p_engagement_id uuid) TO service_role;


--
--
-- Name: FUNCTION can_approve_wo_risk(p_engagement_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.can_approve_wo_risk(p_engagement_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.can_approve_wo_risk(p_engagement_id uuid) TO anon;
GRANT ALL ON FUNCTION public.can_approve_wo_risk(p_engagement_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.can_approve_wo_risk(p_engagement_id uuid) TO service_role;


--
--
-- Name: FUNCTION can_read_engagement_assignments(p_engagement_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.can_read_engagement_assignments(p_engagement_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.can_read_engagement_assignments(p_engagement_id uuid) TO authenticated;


--
--
-- Name: FUNCTION cascade_practice_abbreviation_rename(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.cascade_practice_abbreviation_rename() TO anon;
GRANT ALL ON FUNCTION public.cascade_practice_abbreviation_rename() TO authenticated;
GRANT ALL ON FUNCTION public.cascade_practice_abbreviation_rename() TO service_role;


--
--
-- Name: FUNCTION check_login_allowed(p_email text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.check_login_allowed(p_email text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.check_login_allowed(p_email text) TO service_role;


--
--
-- Name: FUNCTION check_pending_hours_before_termination(p_staff_id uuid, p_termination_date date); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.check_pending_hours_before_termination(p_staff_id uuid, p_termination_date date) TO anon;
GRANT ALL ON FUNCTION public.check_pending_hours_before_termination(p_staff_id uuid, p_termination_date date) TO authenticated;
GRANT ALL ON FUNCTION public.check_pending_hours_before_termination(p_staff_id uuid, p_termination_date date) TO service_role;


--
--
-- Name: FUNCTION check_time_entry_engagement_dates(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.check_time_entry_engagement_dates() TO anon;
GRANT ALL ON FUNCTION public.check_time_entry_engagement_dates() TO authenticated;
GRANT ALL ON FUNCTION public.check_time_entry_engagement_dates() TO service_role;


--
--
-- Name: FUNCTION check_wo_approved(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.check_wo_approved() TO anon;
GRANT ALL ON FUNCTION public.check_wo_approved() TO authenticated;
GRANT ALL ON FUNCTION public.check_wo_approved() TO service_role;


--
--
-- Name: FUNCTION copy_categories_between_practices(p_source_practice_id uuid, p_target_practice_id uuid, p_replace boolean); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.copy_categories_between_practices(p_source_practice_id uuid, p_target_practice_id uuid, p_replace boolean) FROM PUBLIC;
GRANT ALL ON FUNCTION public.copy_categories_between_practices(p_source_practice_id uuid, p_target_practice_id uuid, p_replace boolean) TO anon;
GRANT ALL ON FUNCTION public.copy_categories_between_practices(p_source_practice_id uuid, p_target_practice_id uuid, p_replace boolean) TO authenticated;
GRANT ALL ON FUNCTION public.copy_categories_between_practices(p_source_practice_id uuid, p_target_practice_id uuid, p_replace boolean) TO service_role;


--
--
-- Name: TABLE categories; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.categories TO anon;
GRANT ALL ON TABLE public.categories TO authenticated;
GRANT ALL ON TABLE public.categories TO service_role;


--
--
-- Name: FUNCTION create_category_for_practice(p_practice_id uuid, p_category_name text, p_display_order integer, p_rate_high_bob numeric, p_rate_low_bob numeric, p_rate_high_usd numeric, p_rate_low_usd numeric, p_can_approve_wo boolean, p_can_approve_timesheets boolean, p_default_app_role public.app_role); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.create_category_for_practice(p_practice_id uuid, p_category_name text, p_display_order integer, p_rate_high_bob numeric, p_rate_low_bob numeric, p_rate_high_usd numeric, p_rate_low_usd numeric, p_can_approve_wo boolean, p_can_approve_timesheets boolean, p_default_app_role public.app_role) FROM PUBLIC;
GRANT ALL ON FUNCTION public.create_category_for_practice(p_practice_id uuid, p_category_name text, p_display_order integer, p_rate_high_bob numeric, p_rate_low_bob numeric, p_rate_high_usd numeric, p_rate_low_usd numeric, p_can_approve_wo boolean, p_can_approve_timesheets boolean, p_default_app_role public.app_role) TO anon;
GRANT ALL ON FUNCTION public.create_category_for_practice(p_practice_id uuid, p_category_name text, p_display_order integer, p_rate_high_bob numeric, p_rate_low_bob numeric, p_rate_high_usd numeric, p_rate_low_usd numeric, p_can_approve_wo boolean, p_can_approve_timesheets boolean, p_default_app_role public.app_role) TO authenticated;
GRANT ALL ON FUNCTION public.create_category_for_practice(p_practice_id uuid, p_category_name text, p_display_order integer, p_rate_high_bob numeric, p_rate_low_bob numeric, p_rate_high_usd numeric, p_rate_low_usd numeric, p_can_approve_wo boolean, p_can_approve_timesheets boolean, p_default_app_role public.app_role) TO service_role;


--
--
-- Name: TABLE engagements; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.engagements TO anon;
GRANT ALL ON TABLE public.engagements TO authenticated;
GRANT ALL ON TABLE public.engagements TO service_role;


--
--
-- Name: FUNCTION create_engagement_with_code(p_engagement_name text, p_client_id uuid, p_partner_id uuid, p_manager_id uuid, p_start_date date, p_end_date date, p_status text, p_oficina smallint, p_practica smallint, p_funcion smallint, p_anio_fiscal integer, p_work_order_required boolean, p_activity_required boolean, p_is_internal boolean, p_approval_required boolean, p_fecha_cierre date, p_anio_fiscal_override boolean, p_society_id uuid, p_sqr_id uuid, p_encargado_id uuid, p_specialist_it_id uuid, p_specialist_tax_id uuid, p_contract_file_path text, p_taxonomy_id uuid, p_contract_date date); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.create_engagement_with_code(p_engagement_name text, p_client_id uuid, p_partner_id uuid, p_manager_id uuid, p_start_date date, p_end_date date, p_status text, p_oficina smallint, p_practica smallint, p_funcion smallint, p_anio_fiscal integer, p_work_order_required boolean, p_activity_required boolean, p_is_internal boolean, p_approval_required boolean, p_fecha_cierre date, p_anio_fiscal_override boolean, p_society_id uuid, p_sqr_id uuid, p_encargado_id uuid, p_specialist_it_id uuid, p_specialist_tax_id uuid, p_contract_file_path text, p_taxonomy_id uuid, p_contract_date date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.create_engagement_with_code(p_engagement_name text, p_client_id uuid, p_partner_id uuid, p_manager_id uuid, p_start_date date, p_end_date date, p_status text, p_oficina smallint, p_practica smallint, p_funcion smallint, p_anio_fiscal integer, p_work_order_required boolean, p_activity_required boolean, p_is_internal boolean, p_approval_required boolean, p_fecha_cierre date, p_anio_fiscal_override boolean, p_society_id uuid, p_sqr_id uuid, p_encargado_id uuid, p_specialist_it_id uuid, p_specialist_tax_id uuid, p_contract_file_path text, p_taxonomy_id uuid, p_contract_date date) TO anon;
GRANT ALL ON FUNCTION public.create_engagement_with_code(p_engagement_name text, p_client_id uuid, p_partner_id uuid, p_manager_id uuid, p_start_date date, p_end_date date, p_status text, p_oficina smallint, p_practica smallint, p_funcion smallint, p_anio_fiscal integer, p_work_order_required boolean, p_activity_required boolean, p_is_internal boolean, p_approval_required boolean, p_fecha_cierre date, p_anio_fiscal_override boolean, p_society_id uuid, p_sqr_id uuid, p_encargado_id uuid, p_specialist_it_id uuid, p_specialist_tax_id uuid, p_contract_file_path text, p_taxonomy_id uuid, p_contract_date date) TO authenticated;
GRANT ALL ON FUNCTION public.create_engagement_with_code(p_engagement_name text, p_client_id uuid, p_partner_id uuid, p_manager_id uuid, p_start_date date, p_end_date date, p_status text, p_oficina smallint, p_practica smallint, p_funcion smallint, p_anio_fiscal integer, p_work_order_required boolean, p_activity_required boolean, p_is_internal boolean, p_approval_required boolean, p_fecha_cierre date, p_anio_fiscal_override boolean, p_society_id uuid, p_sqr_id uuid, p_encargado_id uuid, p_specialist_it_id uuid, p_specialist_tax_id uuid, p_contract_file_path text, p_taxonomy_id uuid, p_contract_date date) TO service_role;


--
--
-- Name: TABLE activity_codes; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.activity_codes TO anon;
GRANT ALL ON TABLE public.activity_codes TO authenticated;
GRANT ALL ON TABLE public.activity_codes TO service_role;


--
--
-- Name: FUNCTION create_practice_activity(p_practice_id uuid, p_description text, p_entity_type text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.create_practice_activity(p_practice_id uuid, p_description text, p_entity_type text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.create_practice_activity(p_practice_id uuid, p_description text, p_entity_type text) TO anon;
GRANT ALL ON FUNCTION public.create_practice_activity(p_practice_id uuid, p_description text, p_entity_type text) TO authenticated;
GRANT ALL ON FUNCTION public.create_practice_activity(p_practice_id uuid, p_description text, p_entity_type text) TO service_role;


--
--
-- Name: FUNCTION current_role_key(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.current_role_key() FROM PUBLIC;
GRANT ALL ON FUNCTION public.current_role_key() TO anon;
GRANT ALL ON FUNCTION public.current_role_key() TO authenticated;
GRANT ALL ON FUNCTION public.current_role_key() TO service_role;


--
--
-- Name: FUNCTION deactivate_practice_activity(p_activity_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.deactivate_practice_activity(p_activity_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.deactivate_practice_activity(p_activity_id uuid) TO anon;
GRANT ALL ON FUNCTION public.deactivate_practice_activity(p_activity_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.deactivate_practice_activity(p_activity_id uuid) TO service_role;


--
--
-- Name: FUNCTION delete_category_for_practice(p_category_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.delete_category_for_practice(p_category_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.delete_category_for_practice(p_category_id uuid) TO anon;
GRANT ALL ON FUNCTION public.delete_category_for_practice(p_category_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.delete_category_for_practice(p_category_id uuid) TO service_role;


--
--
-- Name: FUNCTION enforce_activity_default(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.enforce_activity_default() TO anon;
GRANT ALL ON FUNCTION public.enforce_activity_default() TO authenticated;
GRANT ALL ON FUNCTION public.enforce_activity_default() TO service_role;


--
--
-- Name: FUNCTION enforce_assignment_practice_scope(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.enforce_assignment_practice_scope() TO anon;
GRANT ALL ON FUNCTION public.enforce_assignment_practice_scope() TO authenticated;
GRANT ALL ON FUNCTION public.enforce_assignment_practice_scope() TO service_role;


--
--
-- Name: FUNCTION enforce_engagement_creator_team(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.enforce_engagement_creator_team() TO anon;
GRANT ALL ON FUNCTION public.enforce_engagement_creator_team() TO authenticated;
GRANT ALL ON FUNCTION public.enforce_engagement_creator_team() TO service_role;


--
--
-- Name: FUNCTION enforce_engagement_fiscal_year_invariant(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.enforce_engagement_fiscal_year_invariant() TO anon;
GRANT ALL ON FUNCTION public.enforce_engagement_fiscal_year_invariant() TO authenticated;
GRANT ALL ON FUNCTION public.enforce_engagement_fiscal_year_invariant() TO service_role;


--
--
-- Name: FUNCTION enforce_holiday_blocking(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.enforce_holiday_blocking() TO anon;
GRANT ALL ON FUNCTION public.enforce_holiday_blocking() TO authenticated;
GRANT ALL ON FUNCTION public.enforce_holiday_blocking() TO service_role;


--
--
-- Name: FUNCTION enforce_termination_date(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.enforce_termination_date() TO anon;
GRANT ALL ON FUNCTION public.enforce_termination_date() TO authenticated;
GRANT ALL ON FUNCTION public.enforce_termination_date() TO service_role;


--
--
-- Name: FUNCTION enforce_wo_staffing_practice_scope(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.enforce_wo_staffing_practice_scope() TO anon;
GRANT ALL ON FUNCTION public.enforce_wo_staffing_practice_scope() TO authenticated;
GRANT ALL ON FUNCTION public.enforce_wo_staffing_practice_scope() TO service_role;


--
--
-- Name: FUNCTION enforce_worksheet_cell_practice_scope(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.enforce_worksheet_cell_practice_scope() TO anon;
GRANT ALL ON FUNCTION public.enforce_worksheet_cell_practice_scope() TO authenticated;
GRANT ALL ON FUNCTION public.enforce_worksheet_cell_practice_scope() TO service_role;


--
--
-- Name: FUNCTION engagement_accepts_assignment_writes(p_engagement_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.engagement_accepts_assignment_writes(p_engagement_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.engagement_accepts_assignment_writes(p_engagement_id uuid) TO authenticated;


--
--
-- Name: FUNCTION engagement_allows_hours_or_requests(p_engagement_id uuid); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.engagement_allows_hours_or_requests(p_engagement_id uuid) TO anon;
GRANT ALL ON FUNCTION public.engagement_allows_hours_or_requests(p_engagement_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.engagement_allows_hours_or_requests(p_engagement_id uuid) TO service_role;


--
--
-- Name: FUNCTION engagement_in_my_fund_request(p_engagement_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.engagement_in_my_fund_request(p_engagement_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.engagement_in_my_fund_request(p_engagement_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.engagement_in_my_fund_request(p_engagement_id uuid) TO service_role;


--
--
-- Name: FUNCTION engagement_is_approved_state(p_engagement_id uuid, p_override smallint, p_wo_required boolean); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.engagement_is_approved_state(p_engagement_id uuid, p_override smallint, p_wo_required boolean) TO anon;
GRANT ALL ON FUNCTION public.engagement_is_approved_state(p_engagement_id uuid, p_override smallint, p_wo_required boolean) TO authenticated;
GRANT ALL ON FUNCTION public.engagement_is_approved_state(p_engagement_id uuid, p_override smallint, p_wo_required boolean) TO service_role;


--
--
-- Name: FUNCTION finalize_all_stale_timers(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.finalize_all_stale_timers() FROM PUBLIC;
GRANT ALL ON FUNCTION public.finalize_all_stale_timers() TO service_role;


--
--
-- Name: FUNCTION finalize_due_engagements(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.finalize_due_engagements() TO anon;
GRANT ALL ON FUNCTION public.finalize_due_engagements() TO authenticated;
GRANT ALL ON FUNCTION public.finalize_due_engagements() TO service_role;


--
--
-- Name: FUNCTION finalize_my_stale_timers(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.finalize_my_stale_timers() TO anon;
GRANT ALL ON FUNCTION public.finalize_my_stale_timers() TO authenticated;
GRANT ALL ON FUNCTION public.finalize_my_stale_timers() TO service_role;


--
--
-- Name: FUNCTION fr_guard_accounting_cols(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.fr_guard_accounting_cols() TO anon;
GRANT ALL ON FUNCTION public.fr_guard_accounting_cols() TO authenticated;
GRANT ALL ON FUNCTION public.fr_guard_accounting_cols() TO service_role;


--
--
-- Name: FUNCTION fr_is_ot_manager(p_fr_id uuid); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.fr_is_ot_manager(p_fr_id uuid) TO anon;
GRANT ALL ON FUNCTION public.fr_is_ot_manager(p_fr_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.fr_is_ot_manager(p_fr_id uuid) TO service_role;


--
--
-- Name: FUNCTION fr_is_requester(p_fr_id uuid); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.fr_is_requester(p_fr_id uuid) TO anon;
GRANT ALL ON FUNCTION public.fr_is_requester(p_fr_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.fr_is_requester(p_fr_id uuid) TO service_role;


--
--
-- Name: FUNCTION fr_is_submitted(p_fr_id uuid); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.fr_is_submitted(p_fr_id uuid) TO anon;
GRANT ALL ON FUNCTION public.fr_is_submitted(p_fr_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.fr_is_submitted(p_fr_id uuid) TO service_role;


--
--
-- Name: FUNCTION fr_wo_guard_approval_cols(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.fr_wo_guard_approval_cols() TO anon;
GRANT ALL ON FUNCTION public.fr_wo_guard_approval_cols() TO authenticated;
GRANT ALL ON FUNCTION public.fr_wo_guard_approval_cols() TO service_role;


--
--
-- Name: FUNCTION fr_wo_rollup_status(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.fr_wo_rollup_status() TO anon;
GRANT ALL ON FUNCTION public.fr_wo_rollup_status() TO authenticated;
GRANT ALL ON FUNCTION public.fr_wo_rollup_status() TO service_role;


--
--
-- Name: FUNCTION fr_wo_set_manager(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.fr_wo_set_manager() TO anon;
GRANT ALL ON FUNCTION public.fr_wo_set_manager() TO authenticated;
GRANT ALL ON FUNCTION public.fr_wo_set_manager() TO service_role;


--
--
-- Name: FUNCTION fr_wo_validate_approved(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.fr_wo_validate_approved() TO anon;
GRANT ALL ON FUNCTION public.fr_wo_validate_approved() TO authenticated;
GRANT ALL ON FUNCTION public.fr_wo_validate_approved() TO service_role;


--
--
-- Name: FUNCTION fre_validate_transition(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.fre_validate_transition() TO anon;
GRANT ALL ON FUNCTION public.fre_validate_transition() TO authenticated;
GRANT ALL ON FUNCTION public.fre_validate_transition() TO service_role;


--
--
-- Name: FUNCTION fre_validate_wo_in_request(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.fre_validate_wo_in_request() TO anon;
GRANT ALL ON FUNCTION public.fre_validate_wo_in_request() TO authenticated;
GRANT ALL ON FUNCTION public.fre_validate_wo_in_request() TO service_role;


--
--
-- Name: FUNCTION fund_request_expenses_touch_updated_at(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.fund_request_expenses_touch_updated_at() TO anon;
GRANT ALL ON FUNCTION public.fund_request_expenses_touch_updated_at() TO authenticated;
GRANT ALL ON FUNCTION public.fund_request_expenses_touch_updated_at() TO service_role;


--
--
-- Name: FUNCTION fund_request_save_edit(p_fund_request_id uuid, p_fields jsonb, p_allocations jsonb); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.fund_request_save_edit(p_fund_request_id uuid, p_fields jsonb, p_allocations jsonb) TO anon;
GRANT ALL ON FUNCTION public.fund_request_save_edit(p_fund_request_id uuid, p_fields jsonb, p_allocations jsonb) TO authenticated;
GRANT ALL ON FUNCTION public.fund_request_save_edit(p_fund_request_id uuid, p_fields jsonb, p_allocations jsonb) TO service_role;


--
--
-- Name: FUNCTION fund_request_submit(p_fund_request_id uuid); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.fund_request_submit(p_fund_request_id uuid) TO anon;
GRANT ALL ON FUNCTION public.fund_request_submit(p_fund_request_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.fund_request_submit(p_fund_request_id uuid) TO service_role;


--
--
-- Name: FUNCTION fund_work_order_expense_summary(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.fund_work_order_expense_summary() FROM PUBLIC;
GRANT ALL ON FUNCTION public.fund_work_order_expense_summary() TO authenticated;
GRANT ALL ON FUNCTION public.fund_work_order_expense_summary() TO service_role;


--
--
-- Name: FUNCTION fund_work_order_expense_detail(p_wo_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.fund_work_order_expense_detail(p_wo_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.fund_work_order_expense_detail(p_wo_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.fund_work_order_expense_detail(p_wo_id uuid) TO service_role;


--
--
-- Name: FUNCTION fund_request_run_deadlines(p_today date); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.fund_request_run_deadlines(p_today date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.fund_request_run_deadlines(p_today date) TO service_role;


--
--
-- Name: FUNCTION fund_request_cancel(p_fund_request_id uuid, p_reason text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.fund_request_cancel(p_fund_request_id uuid, p_reason text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.fund_request_cancel(p_fund_request_id uuid, p_reason text) TO authenticated;
GRANT ALL ON FUNCTION public.fund_request_cancel(p_fund_request_id uuid, p_reason text) TO service_role;


--
--
-- Name: FUNCTION fund_request_confirm_settlement(p_fund_request_id uuid, p_reference text, p_notes text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.fund_request_confirm_settlement(p_fund_request_id uuid, p_reference text, p_notes text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.fund_request_confirm_settlement(p_fund_request_id uuid, p_reference text, p_notes text) TO authenticated;
GRANT ALL ON FUNCTION public.fund_request_confirm_settlement(p_fund_request_id uuid, p_reference text, p_notes text) TO service_role;


--
--
-- Name: FUNCTION fund_request_disburse(p_fund_request_id uuid, p_amount numeric, p_notes text, p_new_month date); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.fund_request_disburse(p_fund_request_id uuid, p_amount numeric, p_notes text, p_new_month date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.fund_request_disburse(p_fund_request_id uuid, p_amount numeric, p_notes text, p_new_month date) TO authenticated;
GRANT ALL ON FUNCTION public.fund_request_disburse(p_fund_request_id uuid, p_amount numeric, p_notes text, p_new_month date) TO service_role;


--
--
-- Name: FUNCTION fund_request_expense_review(p_fre_id uuid, p_decision text, p_notes text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.fund_request_expense_review(p_fre_id uuid, p_decision text, p_notes text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.fund_request_expense_review(p_fre_id uuid, p_decision text, p_notes text) TO authenticated;
GRANT ALL ON FUNCTION public.fund_request_expense_review(p_fre_id uuid, p_decision text, p_notes text) TO service_role;


--
--
-- Name: FUNCTION fund_request_settle(p_fund_request_id uuid, p_resolution text, p_amount numeric, p_notes text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.fund_request_settle(p_fund_request_id uuid, p_resolution text, p_amount numeric, p_notes text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.fund_request_settle(p_fund_request_id uuid, p_resolution text, p_amount numeric, p_notes text) TO authenticated;
GRANT ALL ON FUNCTION public.fund_request_settle(p_fund_request_id uuid, p_resolution text, p_amount numeric, p_notes text) TO service_role;


--
--
-- Name: FUNCTION fund_requests_enforce_bob(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.fund_requests_enforce_bob() TO anon;
GRANT ALL ON FUNCTION public.fund_requests_enforce_bob() TO authenticated;
GRANT ALL ON FUNCTION public.fund_requests_enforce_bob() TO service_role;


--
--
-- Name: FUNCTION fund_requests_touch_updated_at(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.fund_requests_touch_updated_at() TO anon;
GRANT ALL ON FUNCTION public.fund_requests_touch_updated_at() TO authenticated;
GRANT ALL ON FUNCTION public.fund_requests_touch_updated_at() TO service_role;


--
--
-- Name: FUNCTION get_all_user_roles(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.get_all_user_roles() TO anon;
GRANT ALL ON FUNCTION public.get_all_user_roles() TO authenticated;
GRANT ALL ON FUNCTION public.get_all_user_roles() TO service_role;


--
--
-- Name: FUNCTION get_approvable_pairs(p_period_ids uuid[], p_engagement_ids uuid[]); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.get_approvable_pairs(p_period_ids uuid[], p_engagement_ids uuid[]) TO anon;
GRANT ALL ON FUNCTION public.get_approvable_pairs(p_period_ids uuid[], p_engagement_ids uuid[]) TO authenticated;
GRANT ALL ON FUNCTION public.get_approvable_pairs(p_period_ids uuid[], p_engagement_ids uuid[]) TO service_role;


--
--
-- Name: FUNCTION get_engagement_team_candidates(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_engagement_team_candidates() FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_engagement_team_candidates() TO authenticated;
GRANT ALL ON FUNCTION public.get_engagement_team_candidates() TO service_role;


--
--
-- Name: FUNCTION get_line_approver(p_staff_id uuid, p_engagement_id uuid); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.get_line_approver(p_staff_id uuid, p_engagement_id uuid) TO anon;
GRANT ALL ON FUNCTION public.get_line_approver(p_staff_id uuid, p_engagement_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.get_line_approver(p_staff_id uuid, p_engagement_id uuid) TO service_role;


--
--
-- Name: FUNCTION get_my_authorization_context(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_my_authorization_context() FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_my_authorization_context() TO anon;
GRANT ALL ON FUNCTION public.get_my_authorization_context() TO authenticated;
GRANT ALL ON FUNCTION public.get_my_authorization_context() TO service_role;


--
--
-- Name: FUNCTION get_my_pending_hours(p_staff_id uuid); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.get_my_pending_hours(p_staff_id uuid) TO anon;
GRANT ALL ON FUNCTION public.get_my_pending_hours(p_staff_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.get_my_pending_hours(p_staff_id uuid) TO service_role;


--
--
-- Name: FUNCTION get_my_staff_id(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.get_my_staff_id() TO anon;
GRANT ALL ON FUNCTION public.get_my_staff_id() TO authenticated;
GRANT ALL ON FUNCTION public.get_my_staff_id() TO service_role;


--
--
-- Name: FUNCTION get_staff_assignment_segments(p_staff_id uuid, p_week_start date, p_week_end date); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_staff_assignment_segments(p_staff_id uuid, p_week_start date, p_week_end date) FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_staff_assignment_segments(p_staff_id uuid, p_week_start date, p_week_end date) TO authenticated;


--
--
-- Name: FUNCTION get_staff_full(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.get_staff_full() FROM PUBLIC;
GRANT ALL ON FUNCTION public.get_staff_full() TO authenticated;
GRANT ALL ON FUNCTION public.get_staff_full() TO service_role;


--
--
-- Name: FUNCTION get_timesheet_approvers(p_staff_id uuid, p_week_start date); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.get_timesheet_approvers(p_staff_id uuid, p_week_start date) TO anon;
GRANT ALL ON FUNCTION public.get_timesheet_approvers(p_staff_id uuid, p_week_start date) TO authenticated;
GRANT ALL ON FUNCTION public.get_timesheet_approvers(p_staff_id uuid, p_week_start date) TO service_role;


--
--
-- Name: FUNCTION get_week_statuses(p_staff_id uuid, p_start_date date, p_end_date date); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.get_week_statuses(p_staff_id uuid, p_start_date date, p_end_date date) TO anon;
GRANT ALL ON FUNCTION public.get_week_statuses(p_staff_id uuid, p_start_date date, p_end_date date) TO authenticated;
GRANT ALL ON FUNCTION public.get_week_statuses(p_staff_id uuid, p_start_date date, p_end_date date) TO service_role;


--
--
-- Name: FUNCTION guard_auth_lockout_settings(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.guard_auth_lockout_settings() TO anon;
GRANT ALL ON FUNCTION public.guard_auth_lockout_settings() TO authenticated;
GRANT ALL ON FUNCTION public.guard_auth_lockout_settings() TO service_role;


--
--
-- Name: FUNCTION handle_new_user(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.handle_new_user() TO anon;
GRANT ALL ON FUNCTION public.handle_new_user() TO authenticated;
GRANT ALL ON FUNCTION public.handle_new_user() TO service_role;


--
--
-- Name: FUNCTION has_assignment_on_engagement(p_engagement_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.has_assignment_on_engagement(p_engagement_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.has_assignment_on_engagement(p_engagement_id uuid) TO authenticated;


--
--
-- Name: FUNCTION has_firmwide_assignment_visibility(); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.has_firmwide_assignment_visibility() FROM PUBLIC;
GRANT ALL ON FUNCTION public.has_firmwide_assignment_visibility() TO authenticated;


--
--
-- Name: FUNCTION has_permission(p_permission_key text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.has_permission(p_permission_key text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.has_permission(p_permission_key text) TO anon;
GRANT ALL ON FUNCTION public.has_permission(p_permission_key text) TO authenticated;
GRANT ALL ON FUNCTION public.has_permission(p_permission_key text) TO service_role;


--
--
-- Name: FUNCTION has_role(_user_id uuid, _role public.app_role); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.has_role(_user_id uuid, _role public.app_role) TO anon;
GRANT ALL ON FUNCTION public.has_role(_user_id uuid, _role public.app_role) TO authenticated;
GRANT ALL ON FUNCTION public.has_role(_user_id uuid, _role public.app_role) TO service_role;


--
--
-- Name: FUNCTION is_admin(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.is_admin() TO anon;
GRANT ALL ON FUNCTION public.is_admin() TO authenticated;
GRANT ALL ON FUNCTION public.is_admin() TO service_role;


--
--
-- Name: FUNCTION is_assigned_to_client(p_client_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.is_assigned_to_client(p_client_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_assigned_to_client(p_client_id uuid) TO anon;
GRANT ALL ON FUNCTION public.is_assigned_to_client(p_client_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.is_assigned_to_client(p_client_id uuid) TO service_role;


--
--
-- Name: FUNCTION is_assigned_to_engagement(p_engagement_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.is_assigned_to_engagement(p_engagement_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_assigned_to_engagement(p_engagement_id uuid) TO anon;
GRANT ALL ON FUNCTION public.is_assigned_to_engagement(p_engagement_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.is_assigned_to_engagement(p_engagement_id uuid) TO service_role;


--
--
-- Name: FUNCTION is_auto_approved_category(p_staff_id uuid); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.is_auto_approved_category(p_staff_id uuid) TO anon;
GRANT ALL ON FUNCTION public.is_auto_approved_category(p_staff_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.is_auto_approved_category(p_staff_id uuid) TO service_role;


--
--
-- Name: FUNCTION is_engagement_responsible(p_engagement_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.is_engagement_responsible(p_engagement_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.is_engagement_responsible(p_engagement_id uuid) TO authenticated;


--
--
-- Name: FUNCTION is_engagement_team_member(p_engagement_id uuid); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.is_engagement_team_member(p_engagement_id uuid) TO anon;
GRANT ALL ON FUNCTION public.is_engagement_team_member(p_engagement_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.is_engagement_team_member(p_engagement_id uuid) TO service_role;


--
--
-- Name: FUNCTION link_auth_user_to_staff(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.link_auth_user_to_staff() TO anon;
GRANT ALL ON FUNCTION public.link_auth_user_to_staff() TO authenticated;
GRANT ALL ON FUNCTION public.link_auth_user_to_staff() TO service_role;


--
--
-- Name: FUNCTION link_staff_to_auth_user(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.link_staff_to_auth_user() TO anon;
GRANT ALL ON FUNCTION public.link_staff_to_auth_user() TO authenticated;
GRANT ALL ON FUNCTION public.link_staff_to_auth_user() TO service_role;


--
--
-- Name: FUNCTION move_category(p_category_id uuid, p_new_position integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.move_category(p_category_id uuid, p_new_position integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.move_category(p_category_id uuid, p_new_position integer) TO anon;
GRANT ALL ON FUNCTION public.move_category(p_category_id uuid, p_new_position integer) TO authenticated;
GRANT ALL ON FUNCTION public.move_category(p_category_id uuid, p_new_position integer) TO service_role;


--
--
-- Name: FUNCTION permission_scope(p_permission_key text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.permission_scope(p_permission_key text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.permission_scope(p_permission_key text) TO anon;
GRANT ALL ON FUNCTION public.permission_scope(p_permission_key text) TO authenticated;
GRANT ALL ON FUNCTION public.permission_scope(p_permission_key text) TO service_role;


--
--
-- Name: FUNCTION prevent_imported_timer_delete(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.prevent_imported_timer_delete() TO anon;
GRANT ALL ON FUNCTION public.prevent_imported_timer_delete() TO authenticated;
GRANT ALL ON FUNCTION public.prevent_imported_timer_delete() TO service_role;


--
--
-- Name: FUNCTION prevent_self_blocked_change(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.prevent_self_blocked_change() TO anon;
GRANT ALL ON FUNCTION public.prevent_self_blocked_change() TO authenticated;
GRANT ALL ON FUNCTION public.prevent_self_blocked_change() TO service_role;


--
--
-- Name: FUNCTION prevent_staff_reactivation(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.prevent_staff_reactivation() TO anon;
GRANT ALL ON FUNCTION public.prevent_staff_reactivation() TO authenticated;
GRANT ALL ON FUNCTION public.prevent_staff_reactivation() TO service_role;


--
--
-- Name: FUNCTION protect_approved_time_entries(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.protect_approved_time_entries() TO anon;
GRANT ALL ON FUNCTION public.protect_approved_time_entries() TO authenticated;
GRANT ALL ON FUNCTION public.protect_approved_time_entries() TO service_role;


--
--
-- Name: FUNCTION reactivate_practice_activity(p_activity_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.reactivate_practice_activity(p_activity_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.reactivate_practice_activity(p_activity_id uuid) TO anon;
GRANT ALL ON FUNCTION public.reactivate_practice_activity(p_activity_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.reactivate_practice_activity(p_activity_id uuid) TO service_role;


--
--
-- Name: FUNCTION recompute_engagement_finalization(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.recompute_engagement_finalization() TO anon;
GRANT ALL ON FUNCTION public.recompute_engagement_finalization() TO authenticated;
GRANT ALL ON FUNCTION public.recompute_engagement_finalization() TO service_role;


--
--
-- Name: FUNCTION record_failed_login(p_email text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.record_failed_login(p_email text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.record_failed_login(p_email text) TO service_role;


--
--
-- Name: FUNCTION reorder_practice_activity(p_activity_id uuid, p_new_position integer); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.reorder_practice_activity(p_activity_id uuid, p_new_position integer) FROM PUBLIC;
GRANT ALL ON FUNCTION public.reorder_practice_activity(p_activity_id uuid, p_new_position integer) TO anon;
GRANT ALL ON FUNCTION public.reorder_practice_activity(p_activity_id uuid, p_new_position integer) TO authenticated;
GRANT ALL ON FUNCTION public.reorder_practice_activity(p_activity_id uuid, p_new_position integer) TO service_role;


--
--
-- Name: FUNCTION reset_login_attempts(p_email text); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.reset_login_attempts(p_email text) FROM PUBLIC;
GRANT ALL ON FUNCTION public.reset_login_attempts(p_email text) TO authenticated;
GRANT ALL ON FUNCTION public.reset_login_attempts(p_email text) TO service_role;


--
--
-- Name: FUNCTION reset_timer_import_on_unlink(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.reset_timer_import_on_unlink() TO anon;
GRANT ALL ON FUNCTION public.reset_timer_import_on_unlink() TO authenticated;
GRANT ALL ON FUNCTION public.reset_timer_import_on_unlink() TO service_role;


--
--
-- Name: FUNCTION resolve_wo_engagement_id(p_wo_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.resolve_wo_engagement_id(p_wo_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.resolve_wo_engagement_id(p_wo_id uuid) TO authenticated;


--
--
-- Name: FUNCTION resolve_wo_req_skill_engagement_id(p_requirement_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.resolve_wo_req_skill_engagement_id(p_requirement_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.resolve_wo_req_skill_engagement_id(p_requirement_id uuid) TO authenticated;


--
--
-- Name: FUNCTION save_engagement_assignments(p_engagement_id uuid, p_upserts jsonb, p_deleted_ids uuid[]); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.save_engagement_assignments(p_engagement_id uuid, p_upserts jsonb, p_deleted_ids uuid[]) FROM PUBLIC;
GRANT ALL ON FUNCTION public.save_engagement_assignments(p_engagement_id uuid, p_upserts jsonb, p_deleted_ids uuid[]) TO authenticated;


--
--
-- Name: FUNCTION save_wo_staffing(p_wo_id uuid, p_requirements jsonb); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.save_wo_staffing(p_wo_id uuid, p_requirements jsonb) FROM PUBLIC;
GRANT ALL ON FUNCTION public.save_wo_staffing(p_wo_id uuid, p_requirements jsonb) TO authenticated;


--
--
-- Name: FUNCTION set_authz_updated_at(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.set_authz_updated_at() TO anon;
GRANT ALL ON FUNCTION public.set_authz_updated_at() TO authenticated;
GRANT ALL ON FUNCTION public.set_authz_updated_at() TO service_role;


--
--
-- Name: FUNCTION set_client_created_by(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.set_client_created_by() TO anon;
GRANT ALL ON FUNCTION public.set_client_created_by() TO authenticated;
GRANT ALL ON FUNCTION public.set_client_created_by() TO service_role;


--
--
-- Name: FUNCTION set_engagement_created_by(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.set_engagement_created_by() TO anon;
GRANT ALL ON FUNCTION public.set_engagement_created_by() TO authenticated;
GRANT ALL ON FUNCTION public.set_engagement_created_by() TO service_role;


--
--
-- Name: FUNCTION set_fund_request_number(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.set_fund_request_number() TO anon;
GRANT ALL ON FUNCTION public.set_fund_request_number() TO authenticated;
GRANT ALL ON FUNCTION public.set_fund_request_number() TO service_role;


--
--
-- Name: FUNCTION staff_id_number_conflict(p_id_number text, p_exclude_staff_id uuid); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.staff_id_number_conflict(p_id_number text, p_exclude_staff_id uuid) FROM PUBLIC;
GRANT ALL ON FUNCTION public.staff_id_number_conflict(p_id_number text, p_exclude_staff_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.staff_id_number_conflict(p_id_number text, p_exclude_staff_id uuid) TO service_role;


--
--
-- Name: FUNCTION start_timer_entry(p_engagement_id uuid, p_activity_id uuid, p_description text); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.start_timer_entry(p_engagement_id uuid, p_activity_id uuid, p_description text) TO anon;
GRANT ALL ON FUNCTION public.start_timer_entry(p_engagement_id uuid, p_activity_id uuid, p_description text) TO authenticated;
GRANT ALL ON FUNCTION public.start_timer_entry(p_engagement_id uuid, p_activity_id uuid, p_description text) TO service_role;


--
--
-- Name: FUNCTION stop_timer_entry(p_timer_id uuid, p_ended_at timestamp with time zone); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.stop_timer_entry(p_timer_id uuid, p_ended_at timestamp with time zone) TO anon;
GRANT ALL ON FUNCTION public.stop_timer_entry(p_timer_id uuid, p_ended_at timestamp with time zone) TO authenticated;
GRANT ALL ON FUNCTION public.stop_timer_entry(p_timer_id uuid, p_ended_at timestamp with time zone) TO service_role;


--
--
-- Name: FUNCTION submit_timesheet_safe(p_period_id uuid, p_staff_id uuid, p_engagement_ids uuid[], p_activity_ids uuid[], p_is_auto_approved boolean); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.submit_timesheet_safe(p_period_id uuid, p_staff_id uuid, p_engagement_ids uuid[], p_activity_ids uuid[], p_is_auto_approved boolean) TO anon;
GRANT ALL ON FUNCTION public.submit_timesheet_safe(p_period_id uuid, p_staff_id uuid, p_engagement_ids uuid[], p_activity_ids uuid[], p_is_auto_approved boolean) TO authenticated;
GRANT ALL ON FUNCTION public.submit_timesheet_safe(p_period_id uuid, p_staff_id uuid, p_engagement_ids uuid[], p_activity_ids uuid[], p_is_auto_approved boolean) TO service_role;


--
--
-- Name: FUNCTION sync_worksheet_to_wo_budget(p_worksheet_id uuid, p_wo_id uuid); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.sync_worksheet_to_wo_budget(p_worksheet_id uuid, p_wo_id uuid) TO anon;
GRANT ALL ON FUNCTION public.sync_worksheet_to_wo_budget(p_worksheet_id uuid, p_wo_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.sync_worksheet_to_wo_budget(p_worksheet_id uuid, p_wo_id uuid) TO service_role;


--
--
-- Name: FUNCTION unsubmit_timesheet_safe(p_period_id uuid); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.unsubmit_timesheet_safe(p_period_id uuid) TO anon;
GRANT ALL ON FUNCTION public.unsubmit_timesheet_safe(p_period_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.unsubmit_timesheet_safe(p_period_id uuid) TO service_role;


--
--
-- Name: FUNCTION update_category_for_practice(p_category_id uuid, p_category_name text, p_display_order integer, p_rate_high_bob numeric, p_rate_low_bob numeric, p_rate_high_usd numeric, p_rate_low_usd numeric, p_can_approve_wo boolean, p_can_approve_timesheets boolean, p_default_app_role public.app_role); Type: ACL; Schema: public; Owner: -
--

REVOKE ALL ON FUNCTION public.update_category_for_practice(p_category_id uuid, p_category_name text, p_display_order integer, p_rate_high_bob numeric, p_rate_low_bob numeric, p_rate_high_usd numeric, p_rate_low_usd numeric, p_can_approve_wo boolean, p_can_approve_timesheets boolean, p_default_app_role public.app_role) FROM PUBLIC;
GRANT ALL ON FUNCTION public.update_category_for_practice(p_category_id uuid, p_category_name text, p_display_order integer, p_rate_high_bob numeric, p_rate_low_bob numeric, p_rate_high_usd numeric, p_rate_low_usd numeric, p_can_approve_wo boolean, p_can_approve_timesheets boolean, p_default_app_role public.app_role) TO anon;
GRANT ALL ON FUNCTION public.update_category_for_practice(p_category_id uuid, p_category_name text, p_display_order integer, p_rate_high_bob numeric, p_rate_low_bob numeric, p_rate_high_usd numeric, p_rate_low_usd numeric, p_can_approve_wo boolean, p_can_approve_timesheets boolean, p_default_app_role public.app_role) TO authenticated;
GRANT ALL ON FUNCTION public.update_category_for_practice(p_category_id uuid, p_category_name text, p_display_order integer, p_rate_high_bob numeric, p_rate_low_bob numeric, p_rate_high_usd numeric, p_rate_low_usd numeric, p_can_approve_wo boolean, p_can_approve_timesheets boolean, p_default_app_role public.app_role) TO service_role;


--
--
-- Name: FUNCTION update_timesheet_minmax_settings(p_daily_min numeric, p_daily_max numeric, p_weekly_min numeric, p_weekly_max numeric, p_work_days integer); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.update_timesheet_minmax_settings(p_daily_min numeric, p_daily_max numeric, p_weekly_min numeric, p_weekly_max numeric, p_work_days integer) TO anon;
GRANT ALL ON FUNCTION public.update_timesheet_minmax_settings(p_daily_min numeric, p_daily_max numeric, p_weekly_min numeric, p_weekly_max numeric, p_work_days integer) TO authenticated;
GRANT ALL ON FUNCTION public.update_timesheet_minmax_settings(p_daily_min numeric, p_daily_max numeric, p_weekly_min numeric, p_weekly_max numeric, p_work_days integer) TO service_role;


--
--
-- Name: FUNCTION update_updated_at_column(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.update_updated_at_column() TO anon;
GRANT ALL ON FUNCTION public.update_updated_at_column() TO authenticated;
GRANT ALL ON FUNCTION public.update_updated_at_column() TO service_role;


--
--
-- Name: FUNCTION tla_mark_corrected_on_entry_delete(); Type: ACL; Schema: public; Owner: -
--

-- Función de disparador (SECURITY DEFINER): nadie la llama directo.
REVOKE ALL ON FUNCTION public.tla_mark_corrected_on_entry_delete() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.tla_mark_corrected_on_entry_delete() FROM anon;
REVOKE ALL ON FUNCTION public.tla_mark_corrected_on_entry_delete() FROM authenticated;
GRANT ALL ON FUNCTION public.tla_mark_corrected_on_entry_delete() TO service_role;


--
--
-- Name: FUNCTION tla_clear_is_reverted(); Type: ACL; Schema: public; Owner: -
--

-- Función de disparador: nadie la llama directo. Supabase concede EXECUTE a anon y
-- authenticated en cada función nueva; se quita explícito.
REVOKE ALL ON FUNCTION public.tla_clear_is_reverted() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.tla_clear_is_reverted() FROM anon;
REVOKE ALL ON FUNCTION public.tla_clear_is_reverted() FROM authenticated;
GRANT ALL ON FUNCTION public.tla_clear_is_reverted() TO service_role;


--
--
-- Name: FUNCTION validate_email_domain(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.validate_email_domain() TO anon;
GRANT ALL ON FUNCTION public.validate_email_domain() TO authenticated;
GRANT ALL ON FUNCTION public.validate_email_domain() TO service_role;


--
--
-- Name: FUNCTION validate_submission_has_entries(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.validate_submission_has_entries() TO anon;
GRANT ALL ON FUNCTION public.validate_submission_has_entries() TO authenticated;
GRANT ALL ON FUNCTION public.validate_submission_has_entries() TO service_role;


--
--
-- Name: FUNCTION validate_timer_entry_duration(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.validate_timer_entry_duration() TO anon;
GRANT ALL ON FUNCTION public.validate_timer_entry_duration() TO authenticated;
GRANT ALL ON FUNCTION public.validate_timer_entry_duration() TO service_role;


--
--
-- Name: FUNCTION wo_guard_risk_approval(); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.wo_guard_risk_approval() TO anon;
GRANT ALL ON FUNCTION public.wo_guard_risk_approval() TO authenticated;
GRANT ALL ON FUNCTION public.wo_guard_risk_approval() TO service_role;


--
--
-- Name: FUNCTION wo_in_my_fund_request(p_wo_id uuid); Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON FUNCTION public.wo_in_my_fund_request(p_wo_id uuid) TO anon;
GRANT ALL ON FUNCTION public.wo_in_my_fund_request(p_wo_id uuid) TO authenticated;
GRANT ALL ON FUNCTION public.wo_in_my_fund_request(p_wo_id uuid) TO service_role;


--
--
-- Name: TABLE activity_worksheet_cells; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.activity_worksheet_cells TO anon;
GRANT ALL ON TABLE public.activity_worksheet_cells TO authenticated;
GRANT ALL ON TABLE public.activity_worksheet_cells TO service_role;


--
--
-- Name: TABLE activity_worksheets; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.activity_worksheets TO anon;
GRANT ALL ON TABLE public.activity_worksheets TO authenticated;
GRANT ALL ON TABLE public.activity_worksheets TO service_role;


--
--
-- Name: TABLE auth_login_attempts; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.auth_login_attempts TO service_role;


--
--
-- Name: TABLE authorization_permissions; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.authorization_permissions TO anon;
GRANT ALL ON TABLE public.authorization_permissions TO authenticated;
GRANT ALL ON TABLE public.authorization_permissions TO service_role;


--
--
-- Name: TABLE authorization_role_permissions; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.authorization_role_permissions TO anon;
GRANT ALL ON TABLE public.authorization_role_permissions TO authenticated;
GRANT ALL ON TABLE public.authorization_role_permissions TO service_role;


--
--
-- Name: TABLE authorization_roles; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.authorization_roles TO anon;
GRANT ALL ON TABLE public.authorization_roles TO authenticated;
GRANT ALL ON TABLE public.authorization_roles TO service_role;


--
--
-- Name: TABLE clients; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.clients TO anon;
GRANT ALL ON TABLE public.clients TO authenticated;
GRANT ALL ON TABLE public.clients TO service_role;


--
--
-- Name: TABLE clients_directory; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.clients_directory TO anon;
GRANT ALL ON TABLE public.clients_directory TO authenticated;
GRANT ALL ON TABLE public.clients_directory TO service_role;


--
--
-- Name: TABLE engagement_assignments; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.engagement_assignments TO authenticated;
GRANT ALL ON TABLE public.engagement_assignments TO service_role;


--
--
-- Name: TABLE work_orders; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.work_orders TO anon;
GRANT ALL ON TABLE public.work_orders TO authenticated;
GRANT ALL ON TABLE public.work_orders TO service_role;


--
--
-- Name: TABLE engagement_wo_state; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.engagement_wo_state TO anon;
GRANT ALL ON TABLE public.engagement_wo_state TO authenticated;
GRANT ALL ON TABLE public.engagement_wo_state TO service_role;


--
--
-- Name: TABLE expense_types; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.expense_types TO anon;
GRANT ALL ON TABLE public.expense_types TO authenticated;
GRANT ALL ON TABLE public.expense_types TO service_role;


--
--
-- Name: TABLE fund_request_events; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT ON TABLE public.fund_request_events TO authenticated;
GRANT ALL ON TABLE public.fund_request_events TO service_role;


--
--
-- Name: TABLE fund_request_expenses; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.fund_request_expenses TO anon;
GRANT ALL ON TABLE public.fund_request_expenses TO authenticated;
GRANT ALL ON TABLE public.fund_request_expenses TO service_role;


--
--
-- Name: SEQUENCE fund_request_number_seq; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON SEQUENCE public.fund_request_number_seq TO anon;
GRANT ALL ON SEQUENCE public.fund_request_number_seq TO authenticated;
GRANT ALL ON SEQUENCE public.fund_request_number_seq TO service_role;


--
--
-- Name: TABLE staff; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.staff TO anon;
GRANT INSERT,REFERENCES,DELETE,TRIGGER,TRUNCATE,MAINTAIN,UPDATE ON TABLE public.staff TO authenticated;
GRANT ALL ON TABLE public.staff TO service_role;

-- Corrección deliberada de consolidación (ver nota más abajo, hunk de verificación Fase 2.6):
-- el bootstrap de plataforma concede SELECT de tabla a `authenticated` por defecto al crear la
-- tabla; el GRANT explícito de arriba (verbatim del historial) nunca incluyó SELECT porque el
-- diseño es acceso por columna (grants de abajo). Debe ir ANTES de esos grants por columna:
-- REVOKE a nivel de tabla también revoca cualquier SELECT(columna) ya otorgado al mismo rol.
REVOKE SELECT ON TABLE public.staff FROM authenticated;


--
--
-- Name: COLUMN staff.staff_id; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(staff_id) ON TABLE public.staff TO authenticated;


--
--
-- Name: COLUMN staff.auth_user_id; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(auth_user_id) ON TABLE public.staff TO authenticated;


--
--
-- Name: COLUMN staff.first_name; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(first_name) ON TABLE public.staff TO authenticated;


--
--
-- Name: COLUMN staff.last_name; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(last_name) ON TABLE public.staff TO authenticated;


--
--
-- Name: COLUMN staff.email; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(email) ON TABLE public.staff TO authenticated;


--
--
-- Name: COLUMN staff.category_id; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(category_id) ON TABLE public.staff TO authenticated;


--
--
-- Name: COLUMN staff.is_active; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(is_active) ON TABLE public.staff TO authenticated;


--
--
-- Name: COLUMN staff.created_at; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(created_at) ON TABLE public.staff TO authenticated;


--
--
-- Name: COLUMN staff.updated_at; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(updated_at) ON TABLE public.staff TO authenticated;


--
--
-- Name: COLUMN staff.city; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(city) ON TABLE public.staff TO authenticated;


--
--
-- Name: COLUMN staff.short_name; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(short_name) ON TABLE public.staff TO authenticated;


--
--
-- Name: COLUMN staff.initials; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(initials) ON TABLE public.staff TO authenticated;


--
--
-- Name: COLUMN staff.deleted_at; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(deleted_at) ON TABLE public.staff TO authenticated;


--
--
-- Name: COLUMN staff.hire_date; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(hire_date) ON TABLE public.staff TO authenticated;


--
--
-- Name: COLUMN staff.weekly_capacity_hours; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(weekly_capacity_hours) ON TABLE public.staff TO authenticated;


--
--
-- Name: COLUMN staff.termination_date; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(termination_date) ON TABLE public.staff TO authenticated;


--
--
-- Name: COLUMN staff.is_blocked; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(is_blocked) ON TABLE public.staff TO authenticated;


--
--
-- Name: COLUMN staff.is_schedulable; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(is_schedulable) ON TABLE public.staff TO authenticated;


--
--
-- Name: COLUMN staff.society_id; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(society_id) ON TABLE public.staff TO authenticated;


--
--
-- Name: COLUMN staff.practica_id; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT(practica_id) ON TABLE public.staff TO authenticated;


--
--
-- Name: TABLE fund_request_selectable_work_orders; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.fund_request_selectable_work_orders TO anon;
GRANT ALL ON TABLE public.fund_request_selectable_work_orders TO authenticated;
GRANT ALL ON TABLE public.fund_request_selectable_work_orders TO service_role;


--
--
-- Name: TABLE fund_request_work_orders; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.fund_request_work_orders TO anon;
GRANT ALL ON TABLE public.fund_request_work_orders TO authenticated;
GRANT ALL ON TABLE public.fund_request_work_orders TO service_role;


--
--
-- Name: TABLE fund_requests; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.fund_requests TO anon;
GRANT ALL ON TABLE public.fund_requests TO authenticated;
GRANT ALL ON TABLE public.fund_requests TO service_role;


--
--
-- Name: TABLE global_settings; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.global_settings TO anon;
GRANT ALL ON TABLE public.global_settings TO authenticated;
GRANT ALL ON TABLE public.global_settings TO service_role;


--
--
-- Name: TABLE holidays; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.holidays TO anon;
GRANT ALL ON TABLE public.holidays TO authenticated;
GRANT ALL ON TABLE public.holidays TO service_role;


--
--
-- Name: TABLE industries; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.industries TO anon;
GRANT ALL ON TABLE public.industries TO authenticated;
GRANT ALL ON TABLE public.industries TO service_role;


--
--
-- Name: TABLE migration_run_log; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.migration_run_log TO anon;
GRANT ALL ON TABLE public.migration_run_log TO authenticated;
GRANT ALL ON TABLE public.migration_run_log TO service_role;


--
--
-- Name: TABLE parametro; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.parametro TO anon;
GRANT ALL ON TABLE public.parametro TO authenticated;
GRANT ALL ON TABLE public.parametro TO service_role;


--
--
-- Name: TABLE practicas; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.practicas TO anon;
GRANT ALL ON TABLE public.practicas TO authenticated;
GRANT ALL ON TABLE public.practicas TO service_role;


--
--
-- Name: TABLE skills; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.skills TO anon;
GRANT ALL ON TABLE public.skills TO authenticated;
GRANT ALL ON TABLE public.skills TO service_role;


--
--
-- Name: TABLE society; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.society TO anon;
GRANT ALL ON TABLE public.society TO authenticated;
GRANT ALL ON TABLE public.society TO service_role;


--
--
-- Name: TABLE staff_alert_seen; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.staff_alert_seen TO anon;
GRANT ALL ON TABLE public.staff_alert_seen TO authenticated;
GRANT ALL ON TABLE public.staff_alert_seen TO service_role;


--
--
-- Name: TABLE staff_directory; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.staff_directory TO anon;
GRANT ALL ON TABLE public.staff_directory TO authenticated;
GRANT ALL ON TABLE public.staff_directory TO service_role;


--
--
-- Name: TABLE staff_skills; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.staff_skills TO anon;
GRANT ALL ON TABLE public.staff_skills TO authenticated;
GRANT ALL ON TABLE public.staff_skills TO service_role;


--
--
-- Name: TABLE servicios; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.servicios TO anon;
GRANT ALL ON TABLE public.servicios TO authenticated;
GRANT ALL ON TABLE public.servicios TO service_role;


--
--
-- Name: TABLE time_entries; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.time_entries TO anon;
GRANT ALL ON TABLE public.time_entries TO authenticated;
GRANT ALL ON TABLE public.time_entries TO service_role;


--
--
-- Name: TABLE timer_entries; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.timer_entries TO anon;
GRANT ALL ON TABLE public.timer_entries TO authenticated;
GRANT ALL ON TABLE public.timer_entries TO service_role;


--
--
-- Name: TABLE timesheet_line_approvals; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.timesheet_line_approvals TO anon;
GRANT ALL ON TABLE public.timesheet_line_approvals TO authenticated;
GRANT ALL ON TABLE public.timesheet_line_approvals TO service_role;


--
--
-- Name: TABLE timesheet_periods; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.timesheet_periods TO anon;
GRANT ALL ON TABLE public.timesheet_periods TO authenticated;
GRANT ALL ON TABLE public.timesheet_periods TO service_role;


--
--
-- Name: TABLE user_lifecycle_audit_log; Type: ACL; Schema: public; Owner: -
--

GRANT SELECT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.user_lifecycle_audit_log TO anon;
GRANT SELECT,REFERENCES,TRIGGER,TRUNCATE,MAINTAIN ON TABLE public.user_lifecycle_audit_log TO authenticated;
GRANT ALL ON TABLE public.user_lifecycle_audit_log TO service_role;


--
--
-- Name: TABLE user_roles; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.user_roles TO anon;
GRANT ALL ON TABLE public.user_roles TO authenticated;
GRANT ALL ON TABLE public.user_roles TO service_role;


--
--
-- Name: TABLE user_roles_backup_0220_56_20260224; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.user_roles_backup_0220_56_20260224 TO anon;
GRANT ALL ON TABLE public.user_roles_backup_0220_56_20260224 TO authenticated;
GRANT ALL ON TABLE public.user_roles_backup_0220_56_20260224 TO service_role;


--
--
-- Name: TABLE vw_actual_hours_by_category_activity; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.vw_actual_hours_by_category_activity TO authenticated;
GRANT ALL ON TABLE public.vw_actual_hours_by_category_activity TO service_role;


--
--
-- Name: TABLE vw_wo_budget_hours_by_category_activity; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.vw_wo_budget_hours_by_category_activity TO authenticated;
GRANT ALL ON TABLE public.vw_wo_budget_hours_by_category_activity TO service_role;


--
--
-- Name: TABLE vw_budget_vs_actual_hours_by_category_activity; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.vw_budget_vs_actual_hours_by_category_activity TO authenticated;
GRANT ALL ON TABLE public.vw_budget_vs_actual_hours_by_category_activity TO service_role;


--
--
-- Name: TABLE vw_staffing_alerts; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.vw_staffing_alerts TO service_role;
GRANT SELECT ON TABLE public.vw_staffing_alerts TO authenticated;


--
--
-- Name: TABLE vw_wo_budget_hours_by_category; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.vw_wo_budget_hours_by_category TO authenticated;
GRANT ALL ON TABLE public.vw_wo_budget_hours_by_category TO service_role;


--
--
-- Name: TABLE wo_budget_lines; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.wo_budget_lines TO anon;
GRANT ALL ON TABLE public.wo_budget_lines TO authenticated;
GRANT ALL ON TABLE public.wo_budget_lines TO service_role;


--
--
-- Name: TABLE wo_expense_budget; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.wo_expense_budget TO anon;
GRANT ALL ON TABLE public.wo_expense_budget TO authenticated;
GRANT ALL ON TABLE public.wo_expense_budget TO service_role;


--
--
-- Name: TABLE wo_payment_installments; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.wo_payment_installments TO anon;
GRANT ALL ON TABLE public.wo_payment_installments TO authenticated;
GRANT ALL ON TABLE public.wo_payment_installments TO service_role;


--
--
-- Name: TABLE wo_payment_plan; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.wo_payment_plan TO anon;
GRANT ALL ON TABLE public.wo_payment_plan TO authenticated;
GRANT ALL ON TABLE public.wo_payment_plan TO service_role;


--
--
-- Name: TABLE wo_staffing_requirement_skills; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.wo_staffing_requirement_skills TO authenticated;
GRANT ALL ON TABLE public.wo_staffing_requirement_skills TO service_role;


--
--
-- Name: TABLE wo_staffing_requirements; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.wo_staffing_requirements TO authenticated;
GRANT ALL ON TABLE public.wo_staffing_requirements TO service_role;


--
--
-- Name: TABLE work_order_summary; Type: ACL; Schema: public; Owner: -
--

GRANT ALL ON TABLE public.work_order_summary TO anon;
GRANT ALL ON TABLE public.work_order_summary TO authenticated;
GRANT ALL ON TABLE public.work_order_summary TO service_role;

--
-- Corrección deliberada de consolidación (hallazgo de verificación, Fase 2.6): el bootstrap de
-- plataforma de Supabase (roles.sql, corre antes de cualquier migración) fija
-- ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated,
-- service_role, postgres — toda tabla/vista nueva hereda ALL para anon/authenticated al
-- crearse. El historial original de 184 migraciones revocaba esto explícitamente tabla por
-- tabla según se iban hardenizando. pg_dump no puede reproducir ese REVOKE histórico como texto
-- reejecutable cuando todas las tablas se crean en una sola sesión nueva (su lógica de
-- init-privileges asume que el default en el momento de creación ya era el angosto, cosa que en
-- un `CREATE TABLE` de una sola vez no es cierto). Fingerprint de referencia:
-- baseline_184_catalog_grants.txt no tiene ninguna de estas filas. El caso de `staff` (hardening
-- de columnas PII, 20260730080000/20260806000000) se corrigió más arriba, junto al GRANT de
-- tabla que reemplaza — el orden importa: un REVOKE a nivel de tabla también revoca cualquier
-- SELECT(columna) ya otorgado al mismo rol, así que debía ir ANTES de los grants por columna.
--

REVOKE DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.auth_login_attempts FROM anon;
REVOKE DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.auth_login_attempts FROM authenticated;
REVOKE DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.engagement_assignments FROM anon;
REVOKE DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.vw_actual_hours_by_category_activity FROM anon;
REVOKE DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.vw_budget_vs_actual_hours_by_category_activity FROM anon;
REVOKE DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.vw_staffing_alerts FROM anon;
REVOKE DELETE, INSERT, REFERENCES, TRIGGER, TRUNCATE, UPDATE ON TABLE public.vw_staffing_alerts FROM authenticated;
REVOKE DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.vw_wo_budget_hours_by_category FROM anon;
REVOKE DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.vw_wo_budget_hours_by_category_activity FROM anon;
REVOKE DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.wo_staffing_requirement_skills FROM anon;
REVOKE DELETE, INSERT, REFERENCES, SELECT, TRIGGER, TRUNCATE, UPDATE ON TABLE public.wo_staffing_requirements FROM anon;
REVOKE DELETE, INSERT, UPDATE ON TABLE public.user_lifecycle_audit_log FROM anon;
REVOKE DELETE, INSERT, UPDATE ON TABLE public.user_lifecycle_audit_log FROM authenticated;

-- Mismo mecanismo, para funciones: el default de plataforma también concede EXECUTE a
-- anon/authenticated/service_role en toda función nueva; el `REVOKE ... FROM PUBLIC` que
-- escriben las funciones de abajo (verbatim del historial) solo revoca lo heredado por
-- membresía PUBLIC — nunca un GRANT directo a un rol nombrado como el que fija este default.
REVOKE EXECUTE ON FUNCTION public.admin_unblock_account(p_staff_id uuid) FROM anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.can_read_engagement_assignments(p_engagement_id uuid) FROM anon, service_role;
REVOKE EXECUTE ON FUNCTION public.check_login_allowed(p_email text) FROM anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.engagement_accepts_assignment_writes(p_engagement_id uuid) FROM anon, service_role;
REVOKE EXECUTE ON FUNCTION public.engagement_in_my_fund_request(p_engagement_id uuid) FROM anon;
REVOKE EXECUTE ON FUNCTION public.finalize_all_stale_timers() FROM anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.get_engagement_team_candidates() FROM anon;
REVOKE EXECUTE ON FUNCTION public.get_staff_assignment_segments(p_staff_id uuid, p_week_start date, p_week_end date) FROM anon, service_role;
REVOKE EXECUTE ON FUNCTION public.get_staff_full() FROM anon;
REVOKE EXECUTE ON FUNCTION public.has_assignment_on_engagement(p_engagement_id uuid) FROM anon, service_role;
REVOKE EXECUTE ON FUNCTION public.has_firmwide_assignment_visibility() FROM anon, service_role;
REVOKE EXECUTE ON FUNCTION public.is_engagement_responsible(p_engagement_id uuid) FROM anon, service_role;
REVOKE EXECUTE ON FUNCTION public.record_failed_login(p_email text) FROM anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.reset_login_attempts(p_email text) FROM anon;
REVOKE EXECUTE ON FUNCTION public.resolve_wo_engagement_id(p_wo_id uuid) FROM anon, service_role;
REVOKE EXECUTE ON FUNCTION public.resolve_wo_req_skill_engagement_id(p_requirement_id uuid) FROM anon, service_role;
REVOKE EXECUTE ON FUNCTION public.save_engagement_assignments(p_engagement_id uuid, p_upserts jsonb, p_deleted_ids uuid[]) FROM anon, service_role;
REVOKE EXECUTE ON FUNCTION public.save_wo_staffing(p_wo_id uuid, p_requirements jsonb) FROM anon, service_role;
REVOKE EXECUTE ON FUNCTION public.staff_id_number_conflict(p_id_number text, p_exclude_staff_id uuid) FROM anon;

--
-- Carril A — contención del incidente RLS del 2026-09-28 (bugs/seguridad/barrido_plan.md §5;
-- hallazgos BAR-001, BAR-004 y BAR-007 de bugs/seguridad/barrido_report.md). Mismo mecanismo que
-- los dos bloques de arriba: los GRANT ALL de más arriba quedan verbatim del dump y el estado final
-- se corrige con REVOKE explícitos, que además limpian el GRANT directo que el default de
-- plataforma da a anon/authenticated al crear el objeto. service_role no se toca.
--
-- A.1 user_roles: has_role() resuelve privilegios leyendo esta tabla y no tiene RLS, así que la
--     escritura directa por la Data API permitía a cualquier sesión cambiar su propio rol sin pasar
--     por admin_set_user_role (ni por su escritura en user_lifecycle_audit_log). Toda escritura
--     legítima entra por funciones SECURITY DEFINER (admin_set_user_role[_key], handle_new_user,
--     assign_user_role_atomic, rollback_unconfirmed_signup, prepare_account_deletion,
--     clear_account_deletion_mark) o por service_role. El SELECT de authenticated se conserva: lo usan
--     useAuth, useUserRole y StaffForm. El de anon lo retira A.5a, más abajo.
REVOKE DELETE, INSERT, REFERENCES, TRIGGER, TRUNCATE, UPDATE ON TABLE public.user_roles FROM anon;
REVOKE DELETE, INSERT, REFERENCES, TRIGGER, TRUNCATE, UPDATE ON TABLE public.user_roles FROM authenticated;

-- A.2 user_roles_backup_0220_56_20260224: copia histórica sin consumidores (ni código, ni funciones,
--     ni seeds); nace vacía en un reset. Se retira todo acceso de los roles de API y se deja la
--     tabla en su lugar (no DROP, no cambio de esquema).
REVOKE ALL ON TABLE public.user_roles_backup_0220_56_20260224 FROM anon;
REVOKE ALL ON TABLE public.user_roles_backup_0220_56_20260224 FROM authenticated;

-- BAR-007 assign_user_role_atomic: no valida al llamador y con user_roles vacío asigna 'admin' al
--     identificador recibido. Su único consumidor es la Edge Function assign-user-role, que la llama
--     con service_role. PUBLIC se incluye porque una función nace ejecutable por PUBLIC.
REVOKE EXECUTE ON FUNCTION public.assign_user_role_atomic(p_user_id uuid) FROM PUBLIC, anon, authenticated;

-- A.4 escritura anónima sobre las 16 tablas de §4.3 que siguen sin RLS (BAR-002) y sobre las 5 vistas
--     con grant a anon (BAR-010). Es el vector que demostró el informe del 2026-09-28 (PATCH anónimo
--     a engagements -> 204). RLS y políticas de estas tablas son del Carril B; esto solo retira la
--     ESCRITURA de anon. SELECT se conserva: la pantalla de login lee global_settings sin sesión, y
--     el resto de la lectura anónima se cierra con RLS en el Carril B.
--     Verificado sin consumidores: ningún flujo del frontend ni de las Edge Functions escribe estas
--     tablas como anon (todo corre tras el login con el JWT del usuario, o con service_role), y las
--     funciones SECURITY INVOKER ejecutables por anon no hacen DML sobre ellas.
REVOKE DELETE, INSERT, REFERENCES, TRIGGER, TRUNCATE, UPDATE ON TABLE public.activity_codes FROM anon;
REVOKE DELETE, INSERT, REFERENCES, TRIGGER, TRUNCATE, UPDATE ON TABLE public.activity_worksheet_cells FROM anon;
REVOKE DELETE, INSERT, REFERENCES, TRIGGER, TRUNCATE, UPDATE ON TABLE public.categories FROM anon;
REVOKE DELETE, INSERT, REFERENCES, TRIGGER, TRUNCATE, UPDATE ON TABLE public.clients FROM anon;
REVOKE DELETE, INSERT, REFERENCES, TRIGGER, TRUNCATE, UPDATE ON TABLE public.engagements FROM anon;
REVOKE DELETE, INSERT, REFERENCES, TRIGGER, TRUNCATE, UPDATE ON TABLE public.expense_types FROM anon;
REVOKE DELETE, INSERT, REFERENCES, TRIGGER, TRUNCATE, UPDATE ON TABLE public.global_settings FROM anon;
REVOKE DELETE, INSERT, REFERENCES, TRIGGER, TRUNCATE, UPDATE ON TABLE public.industries FROM anon;
REVOKE DELETE, INSERT, REFERENCES, TRIGGER, TRUNCATE, UPDATE ON TABLE public.migration_run_log FROM anon;
REVOKE DELETE, INSERT, REFERENCES, TRIGGER, TRUNCATE, UPDATE ON TABLE public.staff FROM anon;
REVOKE DELETE, INSERT, REFERENCES, TRIGGER, TRUNCATE, UPDATE ON TABLE public.time_entries FROM anon;
REVOKE DELETE, INSERT, REFERENCES, TRIGGER, TRUNCATE, UPDATE ON TABLE public.timer_entries FROM anon;
REVOKE DELETE, INSERT, REFERENCES, TRIGGER, TRUNCATE, UPDATE ON TABLE public.timesheet_line_approvals FROM anon;
REVOKE DELETE, INSERT, REFERENCES, TRIGGER, TRUNCATE, UPDATE ON TABLE public.timesheet_periods FROM anon;
REVOKE DELETE, INSERT, REFERENCES, TRIGGER, TRUNCATE, UPDATE ON TABLE public.wo_budget_lines FROM anon;
REVOKE DELETE, INSERT, REFERENCES, TRIGGER, TRUNCATE, UPDATE ON TABLE public.wo_expense_budget FROM anon;

--     Vistas: revocar solo la tabla base NO basta. clients_directory, staff_directory y
--     engagement_wo_state son vistas simples (auto-actualizables) propiedad de postgres y sin
--     security_invoker, así que Postgres comprueba el permiso de escritura contra el DUEÑO de la
--     vista y no contra anon: un UPDATE a la vista pasa aunque la tabla ya esté revocada
--     (reproducido en local). Mismas revocaciones sobre las cinco vistas con grant a anon.
REVOKE DELETE, INSERT, REFERENCES, TRIGGER, TRUNCATE, UPDATE ON TABLE public.clients_directory FROM anon;
REVOKE DELETE, INSERT, REFERENCES, TRIGGER, TRUNCATE, UPDATE ON TABLE public.engagement_wo_state FROM anon;
REVOKE DELETE, INSERT, REFERENCES, TRIGGER, TRUNCATE, UPDATE ON TABLE public.fund_request_selectable_work_orders FROM anon;
REVOKE DELETE, INSERT, REFERENCES, TRIGGER, TRUNCATE, UPDATE ON TABLE public.staff_directory FROM anon;
REVOKE DELETE, INSERT, REFERENCES, TRIGGER, TRUNCATE, UPDATE ON TABLE public.work_order_summary FROM anon;

-- A.5a lectura anónima: un visitante sin cuenta no lee datos de la firma. Cierra la mitad de LECTURA
--     de BAR-001, BAR-002, BAR-003 y BAR-010, que A.4 dejó abierta a propósito (un GET anónimo a
--     engagements seguía devolviendo 200). Son las mismas 16 tablas de arriba, salvo global_settings
--     —la pantalla de login la lee sin sesión; se trata con RLS + política en cero_05, no con REVOKE—
--     más user_roles, cuyo SELECT anónimo entrega el mapa completo de quién es administrador.
--     Verificado sin consumidores anónimos: la única consulta a la Data API antes del login es
--     global_settings, desde LanguageSync y Auth.tsx. useCurrentStaff y useUserRole están cerrados con
--     `enabled: !!user?.id`; las lecturas de staff y user_roles de useAuth ocurren después de
--     setSession(), o sea con JWT; ResetPassword, Bootstrap y ForgotPasswordDialog no consultan tablas.
--     Ninguna Edge Function lee estas tablas como anon: las que usan la clave anon adjuntan siempre el
--     JWT del llamador, y las lecturas del lado servidor van con service_role (que tiene BYPASSRLS).
--     Tampoco queda ruta lateral: ninguna vista lee global_settings, las otras cinco vistas (vw_*) ya
--     revocan SELECT a anon más arriba y son security_invoker=on, y las definidoras que devuelven el
--     mapa de roles (get_all_user_roles, get_my_authorization_context, has_permission,
--     permission_scope) resuelven todas por auth.uid(), que es NULL sin sesión.
--     CUIDADO al extender esto a `authenticated` en el Carril B: un REVOKE de SELECT a nivel de tabla
--     borra también los GRANT SELECT(columna) del mismo rol (ver §3 de DIFF-INTENCIONAL-consolidacion.md),
--     así que un `REVOKE SELECT ON staff FROM authenticated` agregado aquí destruiría el hardening de
--     PII de las líneas 1305-1361. A anon no lo afecta: no tiene grants por columna en ninguna tabla.
REVOKE SELECT ON TABLE public.activity_codes FROM anon;
REVOKE SELECT ON TABLE public.activity_worksheet_cells FROM anon;
REVOKE SELECT ON TABLE public.categories FROM anon;
REVOKE SELECT ON TABLE public.clients FROM anon;
REVOKE SELECT ON TABLE public.engagements FROM anon;
REVOKE SELECT ON TABLE public.expense_types FROM anon;
REVOKE SELECT ON TABLE public.industries FROM anon;
REVOKE SELECT ON TABLE public.migration_run_log FROM anon;
REVOKE SELECT ON TABLE public.staff FROM anon;
REVOKE SELECT ON TABLE public.time_entries FROM anon;
REVOKE SELECT ON TABLE public.timer_entries FROM anon;
REVOKE SELECT ON TABLE public.timesheet_line_approvals FROM anon;
REVOKE SELECT ON TABLE public.timesheet_periods FROM anon;
REVOKE SELECT ON TABLE public.user_roles FROM anon;
REVOKE SELECT ON TABLE public.wo_budget_lines FROM anon;
REVOKE SELECT ON TABLE public.wo_expense_budget FROM anon;

--     Las mismas cinco vistas: con security_invoker=false Postgres resuelve la lectura contra el DUEÑO,
--     así que revocar solo la tabla base dejaría la lectura viva por la vista (el mismo mecanismo que
--     A.4 cerró para la escritura).
REVOKE SELECT ON TABLE public.clients_directory FROM anon;
REVOKE SELECT ON TABLE public.engagement_wo_state FROM anon;
REVOKE SELECT ON TABLE public.fund_request_selectable_work_orders FROM anon;
REVOKE SELECT ON TABLE public.staff_directory FROM anon;
REVOKE SELECT ON TABLE public.work_order_summary FROM anon;

-- A.5a escritura anónima por RPC: A.4 revisó tablas, vistas y las funciones SECURITY INVOKER, pero no
--     las DEFINIDORAS. Una SECURITY DEFINER corre como su dueño (postgres), así que ni los REVOKE de
--     arriba ni la RLS del Carril B la alcanzan. Del inventario de definidoras ejecutables por anon,
--     cuatro escriben sin validar al llamador; el resto que marca el triage son funciones de trigger,
--     que PostgREST no expone y que no se pueden invocar fuera de un trigger.
--     Las tres primeras conservan EXECUTE para authenticated porque tienen consumidor con sesión
--     (Settings.tsx, useTimesheetMutations.ts, useWorksheetMutations.ts); que un empleado cualquiera
--     pueda llamarlas sin control es BAR-009/BAR-013 y se corrige con validación interna en el Carril B.
--     PUBLIC se incluye porque una función nace ejecutable por PUBLIC.
REVOKE EXECUTE ON FUNCTION public.update_timesheet_minmax_settings(p_daily_min numeric, p_daily_max numeric, p_weekly_min numeric, p_weekly_max numeric, p_work_days integer) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.submit_timesheet_safe(p_period_id uuid, p_staff_id uuid, p_engagement_ids uuid[], p_activity_ids uuid[], p_is_auto_approved boolean) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.sync_worksheet_to_wo_budget(p_worksheet_id uuid, p_wo_id uuid) FROM PUBLIC, anon;

--     finalize_due_engagements sí pierde también authenticated: no tiene ningún consumidor en el
--     frontend ni en las Edge Functions, y el job diario que la ejecuta corre como postgres, que es su
--     dueño. Esto cierra BAR-008 por completo.
REVOKE EXECUTE ON FUNCTION public.finalize_due_engagements() FROM PUBLIC, anon, authenticated;

-- Plan de contabilidad de gastos (docs/plan-contabilidad-gastos.md, Fases 1-5): objetos nuevos que
-- nacieron después del Carril A. Mismo mecanismo: la plataforma les concede privilegios a anon y
-- authenticated al crearlos, y una función nace ejecutable por PUBLIC, así que el estado final se
-- fija con REVOKE explícitos. Los verifica el check 17 de schema-convergence-assertions.sql.
--
-- Bitácora: solo la escriben triggers SECURITY DEFINER; authenticated solo lee (RLS fr_events_select).
REVOKE ALL ON TABLE public.fund_request_events FROM anon;
REVOKE DELETE, INSERT, REFERENCES, TRIGGER, TRUNCATE, UPDATE ON TABLE public.fund_request_events FROM authenticated;
-- RPC contables y de gastos por OT: validan has_permission() adentro; sin sesión fallan igual, pero
-- anon no debe poder ejecutarlas.
REVOKE EXECUTE ON FUNCTION public.fund_request_cancel(p_fund_request_id uuid, p_reason text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.fund_request_confirm_settlement(p_fund_request_id uuid, p_reference text, p_notes text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.fund_request_disburse(p_fund_request_id uuid, p_amount numeric, p_notes text, p_new_month date) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.fund_request_expense_review(p_fre_id uuid, p_decision text, p_notes text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.fund_request_settle(p_fund_request_id uuid, p_resolution text, p_amount numeric, p_notes text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.fund_work_order_expense_summary() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.fund_work_order_expense_detail(p_wo_id uuid) FROM PUBLIC, anon;
-- Job de plazos: SECURITY DEFINER que aprueba y vence en lote. Ningún rol de API la ejecuta: corre
-- como postgres desde pg_cron (y service_role conserva su grant).
REVOKE EXECUTE ON FUNCTION public.fund_request_run_deadlines(p_today date) FROM PUBLIC, anon, authenticated;
-- Auxiliares de solo lectura. authenticated las necesita: las políticas RLS llaman a
-- fr_accounting_sees, y fr_validate_period_month (SECURITY INVOKER) llama a
-- fund_request_month_is_selectable y fund_today con los permisos de quien escribe.
REVOKE EXECUTE ON FUNCTION public.fr_accounting_sees(p_status public.fund_request_status, p_cancelled_from public.fund_request_status) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.fund_today() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.fund_request_deadline(p_month date) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.fund_request_review_deadline(p_month date) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.fund_request_month_is_selectable(p_month date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fr_accounting_sees(p_status public.fund_request_status, p_cancelled_from public.fund_request_status) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fund_today() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fund_request_deadline(p_month date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fund_request_review_deadline(p_month date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.fund_request_month_is_selectable(p_month date) TO authenticated, service_role;
-- Funciones de trigger: PostgREST no las expone y disparar un trigger no exige EXECUTE, pero nacen
-- ejecutables por PUBLIC y se cierran igual.
REVOKE EXECUTE ON FUNCTION public.fr_log_event() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.fr_wo_log_event() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.fre_log_event() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.fre_enforce_window() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.fr_validate_period_month() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.validate_expense_type_active() FROM PUBLIC, anon;

--
--
-- Cobranzas Fase 1 (issue #352 / 0923-206) — privilegios de la bitacora y de las RPC de cobranza.
--

-- Bitacora: solo lectura para quien pase la RLS, igual que fund_request_events. Se escribe
-- exclusivamente desde el trigger y las RPC SECURITY DEFINER, que corren como el dueño.
REVOKE ALL ON TABLE public.wo_installment_events FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.wo_installment_events TO authenticated;
GRANT ALL ON TABLE public.wo_installment_events TO service_role;

-- Desde el Carril B / etapa B5 (20261013160000_rls_carril_b5_privilegios.sql) los
-- privilegios por defecto ya no conceden EXECUTE a PUBLIC, pero esa migracion corre DESPUES
-- de este archivo: estas funciones nacen aqui ejecutables por PUBLIC y por anon, asi que se
-- cierran explicitamente. REVOKE a PUBLIC no alcanza — Supabase concede aparte a anon.
REVOKE EXECUTE ON FUNCTION public.is_collections_role() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.is_society_scoped_role() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.my_society_id() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.my_society_engagement_ids() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.my_society_wo_ids() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.my_society_client_ids() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.my_society_installment_ids() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.my_society_note_ids() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.my_foreign_fund_request_ids() FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.assert_wo_society_scope(p_wo_id uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.wo_in_my_society_scope(p_wo_id uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.is_society_scoped_role_key(p_role_key text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.staff_society_scope(p_staff_id uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.wo_society_id(p_wo_id uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fund_request_society_id(p_fund_request_id uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.assert_fund_request_society_scope(p_fund_request_id uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fund_request_assert_requester_society(p_fund_request_id uuid, p_wo_id uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fr_wo_enforce_requester_society() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fr_enforce_requester_society() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.engagements_guard_society_change() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.installment_calendar_state(p_status text, p_invoice_date date, p_payment_due_date date, p_today date, p_window_days integer) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.wo_installment_calendar_state(p_status text, p_agreed_invoice_date date, p_current_invoice_date date, p_agreed_payment_date date, p_collection_payment_date date, p_today date, p_window_days integer) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.invoice_installment(p_installment_id uuid, p_expected_status text, p_payment_due_date date, p_invoice_date date, p_invoice_exchange_rate numeric, p_invoice_exchange_rate_date date) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.invoice_installment_without_request(p_installment_id uuid, p_expected_status text, p_payment_due_date date, p_reason text, p_invoice_date date, p_invoice_exchange_rate numeric, p_invoice_exchange_rate_date date) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.collect_installment(p_installment_id uuid, p_expected_status text, p_payment_date date, p_payment_exchange_rate numeric, p_payment_exchange_rate_date date) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.set_installment_overdue(p_installment_id uuid, p_expected_status text, p_overdue boolean) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.is_collections_role() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_society_scoped_role() TO authenticated, service_role;
-- Administrativos por sociedad (2026-11-20): helper interno y trigger; nadie los llama por PostgREST.
REVOKE EXECUTE ON FUNCTION public.can_log_administrative_engagement(p_engagement_id uuid, p_staff_id uuid, p_role_key text) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.enforce_administrative_engagement_society() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.can_log_administrative_engagement(p_engagement_id uuid, p_staff_id uuid, p_role_key text) TO service_role;
GRANT EXECUTE ON FUNCTION public.enforce_administrative_engagement_society() TO service_role;
GRANT EXECUTE ON FUNCTION public.my_society_id() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.my_society_engagement_ids() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.my_society_wo_ids() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.my_society_client_ids() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.my_society_installment_ids() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.my_society_note_ids() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.my_foreign_fund_request_ids() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.assert_wo_society_scope(p_wo_id uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.wo_in_my_society_scope(p_wo_id uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.is_society_scoped_role_key(p_role_key text) TO service_role;
GRANT EXECUTE ON FUNCTION public.staff_society_scope(p_staff_id uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.wo_society_id(p_wo_id uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.fund_request_society_id(p_fund_request_id uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.assert_fund_request_society_scope(p_fund_request_id uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.fund_request_assert_requester_society(p_fund_request_id uuid, p_wo_id uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.fr_wo_enforce_requester_society() TO service_role;
GRANT EXECUTE ON FUNCTION public.fr_enforce_requester_society() TO service_role;
GRANT EXECUTE ON FUNCTION public.engagements_guard_society_change() TO service_role;

-- BUG 0923-202: elegibilidad para pedir fondos contra un encargo. El helper de dos argumentos juzga a un staff
-- arbitrario: solo lo usan objetos DEFINER. La vista fund_request_selectable_work_orders llama al envoltorio del
-- usuario actual, y PostgreSQL verifica ese EXECUTE contra quien consulta: se concede a authenticated.
REVOKE EXECUTE ON FUNCTION public.can_request_funds_for_engagement(p_staff_id uuid, p_engagement_id uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fund_request_assert_requester_engagement(p_fund_request_id uuid, p_wo_id uuid) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.fr_wo_enforce_requester_engagement() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.can_request_funds_for_current_staff(p_engagement_id uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_request_funds_for_engagement(p_staff_id uuid, p_engagement_id uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.fund_request_assert_requester_engagement(p_fund_request_id uuid, p_wo_id uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.fr_wo_enforce_requester_engagement() TO service_role;
GRANT EXECUTE ON FUNCTION public.can_request_funds_for_current_staff(p_engagement_id uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.installment_calendar_state(p_status text, p_invoice_date date, p_payment_due_date date, p_today date, p_window_days integer) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.wo_installment_calendar_state(p_status text, p_agreed_invoice_date date, p_current_invoice_date date, p_agreed_payment_date date, p_collection_payment_date date, p_today date, p_window_days integer) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.invoice_installment(p_installment_id uuid, p_expected_status text, p_payment_due_date date, p_invoice_date date, p_invoice_exchange_rate numeric, p_invoice_exchange_rate_date date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.invoice_installment_without_request(p_installment_id uuid, p_expected_status text, p_payment_due_date date, p_reason text, p_invoice_date date, p_invoice_exchange_rate numeric, p_invoice_exchange_rate_date date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.collect_installment(p_installment_id uuid, p_expected_status text, p_payment_date date, p_payment_exchange_rate numeric, p_payment_exchange_rate_date date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_installment_overdue(p_installment_id uuid, p_expected_status text, p_overdue boolean) TO authenticated, service_role;

-- wo_installment_assert_actionable es la guarda interna de las 3 RPC (rol, OT aprobada,
-- estado esperado). No la llama el cliente: no se concede a authenticated.
REVOKE EXECUTE ON FUNCTION public.wo_installment_assert_actionable(p_installment_id uuid, p_expected_status text) FROM PUBLIC, anon, authenticated;

-- Funcion de trigger: PostgREST no la expone y disparar un trigger no exige EXECUTE, pero
-- nace ejecutable por PUBLIC y se cierra igual.
REVOKE EXECUTE ON FUNCTION public.wo_installment_log_event() FROM PUBLIC, anon;

-- Cobranzas Fase 3: confirmacion con el cliente y reprogramacion (issue #352).
REVOKE EXECUTE ON FUNCTION public.reschedule_installment(p_installment_id uuid, p_new_invoice_date date, p_new_payment_due_date date, p_reason text, p_expected_invoice_date date) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.record_installment_confirmation(p_installment_id uuid, p_confirmed boolean, p_expected_invoice_date date, p_note text, p_new_invoice_date date, p_new_payment_due_date date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.reschedule_installment(p_installment_id uuid, p_new_invoice_date date, p_new_payment_due_date date, p_reason text, p_expected_invoice_date date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_installment_confirmation(p_installment_id uuid, p_confirmed boolean, p_expected_invoice_date date, p_note text, p_new_invoice_date date, p_new_payment_due_date date) TO authenticated, service_role;

-- Guarda interna de las dos anteriores (gerente del encargo o admin): no la llama el cliente.
REVOKE EXECUTE ON FUNCTION public.wo_installment_assert_manager(p_installment_id uuid) FROM PUBLIC, anon, authenticated;

-- Solicitud de Facturacion (docs/plan-solicitud-facturacion.md). La tabla es de solo lectura
-- para quien pase la RLS; la escriben las 3 RPC y el trigger, que corren como el dueño.
REVOKE ALL ON TABLE public.wo_installment_billing_requests FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.wo_installment_billing_requests TO authenticated;
GRANT ALL ON TABLE public.wo_installment_billing_requests TO service_role;
REVOKE EXECUTE ON FUNCTION public.submit_billing_request(p_installment_id uuid, p_expected_invoice_date date, p_glosa text, p_rate_date date, p_new_invoice_date date, p_new_payment_due_date date) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.withdraw_billing_request(p_request_id uuid, p_reason text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.return_billing_request(p_request_id uuid, p_reason text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_billing_request(p_installment_id uuid, p_expected_invoice_date date, p_glosa text, p_rate_date date, p_new_invoice_date date, p_new_payment_due_date date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.withdraw_billing_request(p_request_id uuid, p_reason text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.return_billing_request(p_request_id uuid, p_reason text) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.preview_billing_request(p_installment_id uuid, p_rate_date date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.preview_billing_request(p_installment_id uuid, p_rate_date date) TO authenticated, service_role;
-- Guarda interna, foto y funcion de trigger: no las llama el cliente.
REVOKE EXECUTE ON FUNCTION public.wo_installment_billing_request_assert(p_installment_id uuid, p_manager boolean) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.billing_request_snapshot(p_row public.wo_payment_installments, p_rate_date date) FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.wo_installment_close_billing_request() FROM PUBLIC, anon, authenticated;

-- Cobranzas Fase 4: notas entre gerente/socio y Contabilidad (issue #352).
-- Solo lectura para quien pase la RLS; se escriben por las 3 RPC, que corren como el dueño y
-- son las que verifican autoría y guardan la versión anterior.
REVOKE ALL ON TABLE public.wo_installment_notes FROM PUBLIC, anon;
REVOKE ALL ON TABLE public.wo_installment_note_versions FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.wo_installment_notes TO authenticated;
GRANT SELECT ON TABLE public.wo_installment_note_versions TO authenticated;
GRANT ALL ON TABLE public.wo_installment_notes TO service_role;
GRANT ALL ON TABLE public.wo_installment_note_versions TO service_role;

REVOKE EXECUTE ON FUNCTION public.wo_notes_participant(p_wo_id uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.add_installment_note(p_wo_id uuid, p_installment_id uuid, p_body text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.edit_installment_note(p_note_id uuid, p_body text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.delete_installment_note(p_note_id uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.wo_notes_participant(p_wo_id uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.add_installment_note(p_wo_id uuid, p_installment_id uuid, p_body text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.edit_installment_note(p_note_id uuid, p_body text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delete_installment_note(p_note_id uuid) TO authenticated, service_role;

-- Cobranzas Fase 5: contactos del cliente (issue #352).
-- Solo lectura para quien pase la RLS; se escriben por save_client_contacts(), que valida el
-- mínimo de un contacto activo por tipo.
REVOKE ALL ON TABLE public.client_contacts FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.client_contacts TO authenticated;
GRANT ALL ON TABLE public.client_contacts TO service_role;

REVOKE EXECUTE ON FUNCTION public.save_client_with_contacts(p_client_id uuid, p_is_new boolean, p_client jsonb, p_contacts jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_client_with_contacts(p_client_id uuid, p_is_new boolean, p_client jsonb, p_contacts jsonb) TO authenticated, service_role;

-- 1028-211: activacion de clientes. La RPC la llama la app; las dos funciones de trigger no se llaman directo.
REVOKE ALL ON FUNCTION public.set_client_active(p_client_id uuid, p_active boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_client_active(p_client_id uuid, p_active boolean) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.enforce_client_activation() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.enforce_engagement_client_active() FROM PUBLIC, anon, authenticated;
-- 1116-237: funcion de trigger del grafo de clientes relacionados; nadie la llama directo.
REVOKE ALL ON FUNCTION public.enforce_client_parent_graph() FROM PUBLIC, anon, authenticated;
-- NIT y razón social sin repetir: las dos las usa solo el trigger.
REVOKE ALL ON FUNCTION public.client_name_key(p_name text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.enforce_client_unique_identity() FROM PUBLIC, anon, authenticated;
-- 1113-235: actividades de Auditoria por rol. La regla pura la puede evaluar la app; la funcion de trigger no se
-- llama directo.
REVOKE ALL ON FUNCTION public.audit_activity_allowed_for_role(p_specialty text, p_role_key text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.audit_activity_allowed_for_role(p_specialty text, p_role_key text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.enforce_audit_activity_role() FROM PUBLIC, anon, authenticated;

REVOKE EXECUTE ON FUNCTION public.save_client_contacts(p_client_id uuid, p_contacts jsonb) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.client_has_required_contacts(p_client_id uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.get_wo_client_contacts(p_wo_id uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.save_client_contacts(p_client_id uuid, p_contacts jsonb) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.client_has_required_contacts(p_client_id uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_wo_client_contacts(p_wo_id uuid) TO authenticated, service_role;

-- Cobranzas Fase 6: TC de una fecha concreta, para el calendario del diálogo de facturar.
REVOKE EXECUTE ON FUNCTION public.exchange_rate_on(p_date date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.exchange_rate_on(p_date date) TO authenticated, service_role;
-- 1028-214: el mismo TC con la fecha de la cotizacion usada, para avisar en pantalla.
REVOKE EXECUTE ON FUNCTION public.exchange_rate_on_detail(p_date date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.exchange_rate_on_detail(p_date date) TO authenticated, service_role;

-- Cobranzas Fase 7: gastos ejecutados facturados al cliente (issue #352).
REVOKE ALL ON TABLE public.wo_installment_expenses FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.wo_installment_expenses TO authenticated;
GRANT ALL ON TABLE public.wo_installment_expenses TO service_role;

REVOKE EXECUTE ON FUNCTION public.wo_billable_expenses(p_wo_id uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.create_expense_reimbursement_row(p_wo_id uuid, p_payment_due_date date) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.set_expense_reimbursement_amount(p_installment_id uuid, p_amount numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.wo_billable_expenses(p_wo_id uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_expense_reimbursement_row(p_wo_id uuid, p_payment_due_date date) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_expense_reimbursement_amount(p_installment_id uuid, p_amount numeric) TO authenticated, service_role;

-- Cobranzas Fase 8: la vista de Cobranzas. La funcion verifica el rol por dentro
-- (is_admin() o is_collections_role()); el GRANT solo la hace alcanzable.
REVOKE EXECUTE ON FUNCTION public.list_collections_installments(p_tab text, p_society_id uuid, p_practica integer, p_manager_id uuid, p_client_id uuid, p_date_from date, p_date_to date, p_currency text, p_search text, p_include_expense_rows boolean, p_order text, p_limit integer, p_offset integer, p_billing_request text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_collections_installments(p_tab text, p_society_id uuid, p_practica integer, p_manager_id uuid, p_client_id uuid, p_date_from date, p_date_to date, p_currency text, p_search text, p_include_expense_rows boolean, p_order text, p_limit integer, p_offset integer, p_billing_request text) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.collections_report_rows(p_society_id uuid, p_practica integer, p_manager_id uuid, p_client_id uuid, p_date_from date, p_date_to date, p_currency text, p_search text, p_include_expense_rows boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.collections_report_rows(p_society_id uuid, p_practica integer, p_manager_id uuid, p_client_id uuid, p_date_from date, p_date_to date, p_currency text, p_search text, p_include_expense_rows boolean) TO authenticated, service_role;
REVOKE EXECUTE ON FUNCTION public.collections_filter_options() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.collections_filter_options() TO authenticated, service_role;

-- Cobranzas Fase 9: ajustes sobre una cuota. La tabla se LEE por RLS; escribir es solo por las
-- dos RPC, que verifican el rol por dentro.
REVOKE ALL ON TABLE public.wo_installment_adjustments FROM PUBLIC, anon;
GRANT SELECT ON TABLE public.wo_installment_adjustments TO authenticated;
GRANT ALL ON TABLE public.wo_installment_adjustments TO service_role;

REVOKE EXECUTE ON FUNCTION public.fund_expense_in_process(p_status text, p_period_month date) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.fund_expense_in_process(p_status text, p_period_month date) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.wo_note_wo_id(p_note_id uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.wo_note_wo_id(p_note_id uuid) TO authenticated, service_role;

REVOKE EXECUTE ON FUNCTION public.installment_adjustments_total(p_installment_id uuid, p_currency text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.suggest_exchange_difference(p_installment_id uuid) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.add_installment_adjustment(p_installment_id uuid, p_type text, p_amount numeric, p_reason text) FROM PUBLIC, anon;
REVOKE EXECUTE ON FUNCTION public.delete_installment_adjustment(p_adjustment_id uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.installment_adjustments_total(p_installment_id uuid, p_currency text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.suggest_exchange_difference(p_installment_id uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.add_installment_adjustment(p_installment_id uuid, p_type text, p_amount numeric, p_reason text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delete_installment_adjustment(p_adjustment_id uuid) TO authenticated, service_role;

-- 1028-216: función de trigger SECURITY DEFINER (sincroniza la Matriz de Trabajo con la OT). Nadie la llama
-- directo; se cierra a PUBLIC, anon y authenticated porque una función nace ejecutable por PUBLIC.
REVOKE ALL ON FUNCTION public.sync_worksheet_status_from_work_order() FROM PUBLIC, anon, authenticated;

-- 0923-198: función de trigger SECURITY DEFINER (piso de la fecha de inicio del encargo). Nadie la llama
-- directo; se cierra a PUBLIC, anon y authenticated porque una función nace ejecutable por PUBLIC.
REVOKE ALL ON FUNCTION public.engagements_guard_start_date_floor() FROM PUBLIC, anon, authenticated;

-- ETL fase 1 (F1-M07): seed_initial_holidays(uuid) escribe feriados a nombre de otra persona; solo el propietario de las
-- migraciones (conexión SQL del operador) la ejecuta. Se cierra a PUBLIC, anon, authenticated y service_role: no se expone por API.
REVOKE ALL ON FUNCTION public.seed_initial_holidays(uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.seed_initial_holidays(uuid) FROM anon;
REVOKE ALL ON FUNCTION public.seed_initial_holidays(uuid) FROM authenticated;
REVOKE ALL ON FUNCTION public.seed_initial_holidays(uuid) FROM service_role;

-- D41 Parte I (ETL F3): import_historic_timesheets(...) crea períodos cerrados, entradas y líneas aprobadas a nombre de otras personas; solo el propietario de las
-- migraciones (conexión SQL del operador) la ejecuta. Se cierra a PUBLIC, anon, authenticated y service_role: no se expone por API.
REVOKE ALL ON FUNCTION public.import_historic_timesheets(text, jsonb, jsonb, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.import_historic_timesheets(text, jsonb, jsonb, jsonb) FROM anon;
REVOKE ALL ON FUNCTION public.import_historic_timesheets(text, jsonb, jsonb, jsonb) FROM authenticated;
REVOKE ALL ON FUNCTION public.import_historic_timesheets(text, jsonb, jsonb, jsonb) FROM service_role;

-- 1110-220: helpers SECURITY DEFINER de las RESTRICTIVE de escritura administrativa (cero_05). Las políticas se
-- evalúan con los privilegios de quien consulta, así que authenticated necesita EXECUTE; PUBLIC y anon, nunca.
REVOKE ALL ON FUNCTION public.can_write_administrative_work(p_engagement_id uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.can_write_administrative_work(p_engagement_id uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.resolve_worksheet_engagement_id(p_worksheet_id uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resolve_worksheet_engagement_id(p_worksheet_id uuid) TO authenticated, service_role;

-- 1110-220 (plan_v5): candidatos a Aprobador de horas. Solo authenticated (el gate por rol va dentro); nunca anon.
REVOKE ALL ON FUNCTION public.get_hours_approver_candidates() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_hours_approver_candidates() TO authenticated, service_role;
-- 1110-220 (plan_v5): reglas del Aprobador de horas. is_eligible_hours_approver/is_hours_approver_of juzgan a un staff arbitrario:
-- solo las usan objetos SECURITY DEFINER (no se exponen ni a authenticated). La lista de roles es inocua.
REVOKE ALL ON FUNCTION public.is_eligible_hours_approver(p_staff_id uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.is_hours_approver_of(p_staff_id uuid, p_engagement_id uuid) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.hours_approver_role_keys() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.hours_approver_role_keys() TO authenticated, service_role;
-- 1110-220 (plan_v5): firma del Socio sin OT. Las RPC validan sesión y rol dentro; el trigger y el predicado no se exponen.
REVOKE ALL ON FUNCTION public.enforce_engagement_partner_approval() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.engagement_partner_signed(p_engagement_id uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.engagement_partner_signed(p_engagement_id uuid) TO authenticated, service_role;
-- 1110-220 (review de Codex): ¿horas pendientes de aprobación? Solo un booleano, solo sobre encargos visibles. Nunca anon.
REVOKE ALL ON FUNCTION public.engagement_has_pending_line_approvals(p_engagement_id uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.engagement_has_pending_line_approvals(p_engagement_id uuid) TO authenticated, service_role;
-- 1110-220 (review de Codex): corte por OT de la asignación de personal. La evalúan las políticas de engagement_assignments
-- como el usuario: necesita EXECUTE para authenticated. Nunca anon.
REVOKE ALL ON FUNCTION public.engagement_assignment_staffing_allowed(p_engagement_id uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.engagement_assignment_staffing_allowed(p_engagement_id uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.decide_engagement_partner_approval(p_engagement_id uuid, p_approve boolean, p_reason text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.decide_engagement_partner_approval(p_engagement_id uuid, p_approve boolean, p_reason text) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.resubmit_engagement_partner_approval(p_engagement_id uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.resubmit_engagement_partner_approval(p_engagement_id uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.notify_engagement_partner_approval_requested() FROM PUBLIC, anon, authenticated;

-- BUG 0817-178: candado de solo lectura de un encargo Finalizado. Las funciones de trigger no se exponen (el trigger
-- corre con el dueño); el predicado tampoco: solo lo llaman los triggers SECURITY DEFINER. Nunca PUBLIC ni anon.
REVOKE ALL ON FUNCTION public.engagement_is_finalized(p_engagement_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.engagement_is_finalized(p_engagement_id uuid) TO service_role;
REVOKE ALL ON FUNCTION public.block_writes_on_finalized_engagement() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.block_finalized_engagement_edit() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.block_finalized_payment_plan_structure() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.block_assignment_writes_on_terminal_engagement() FROM PUBLIC, anon, authenticated;

-- Eliminar clientes (docs/plan-eliminar-cliente-consolidado.md §4.7). delete_client y client_deletion_preview validan
-- la sesion dentro; client_deletion_check y client_deletion_engagements no tienen autorizacion propia y no se exponen.
-- La tabla client_deletions: solo lectura (la RLS deja solo al admin); nadie con rol de API escribe en ella.
REVOKE ALL ON FUNCTION public.client_deletion_engagements(p_client_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.client_deletion_engagements(p_client_id uuid) TO service_role;
REVOKE ALL ON FUNCTION public.client_deletion_check(p_client_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.client_deletion_check(p_client_id uuid) TO service_role;
REVOKE ALL ON FUNCTION public.client_deletion_preview(p_client_id uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.client_deletion_preview(p_client_id uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.delete_client(p_client_id uuid, p_expected_engagement_ids uuid[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delete_client(p_client_id uuid, p_expected_engagement_ids uuid[]) TO authenticated, service_role;
REVOKE ALL ON TABLE public.client_deletions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.client_deletions TO authenticated, service_role;

-- Eliminar OT (docs/plan-eliminar-ot-consolidado.md §4.7). delete_work_order y work_order_deletion_preview validan la
-- sesion dentro; check, content y revision no tienen autorizacion propia y no se exponen. work_order_deletions: solo
-- lectura (la RLS deja solo al admin). create_work_order_from_worksheet es INVOKER: la autorizan las politicas de alta
-- de work_orders y sync_worksheet_to_wo_budget; nunca PUBLIC ni anon.
REVOKE ALL ON FUNCTION public.work_order_deletion_check(p_wo_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.work_order_deletion_check(p_wo_id uuid) TO service_role;
REVOKE ALL ON FUNCTION public.work_order_deletion_content(p_wo_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.work_order_deletion_content(p_wo_id uuid) TO service_role;
REVOKE ALL ON FUNCTION public.work_order_deletion_revision(p_wo_id uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.work_order_deletion_revision(p_wo_id uuid) TO service_role;
REVOKE ALL ON FUNCTION public.work_order_deletion_preview(p_wo_id uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.work_order_deletion_preview(p_wo_id uuid) TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.delete_work_order(p_wo_id uuid, p_reason text, p_expected_revision text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delete_work_order(p_wo_id uuid, p_reason text, p_expected_revision text) TO authenticated, service_role;
REVOKE ALL ON TABLE public.work_order_deletions FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.work_order_deletions TO authenticated, service_role;
REVOKE ALL ON FUNCTION public.create_work_order_from_worksheet(p_worksheet_id uuid, p_currency text, p_season_mode text, p_tax_rate numeric) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_work_order_from_worksheet(p_worksheet_id uuid, p_currency text, p_season_mode text, p_tax_rate numeric) TO authenticated, service_role;

-- Rechazo de clientes (docs/plan-rechazo-cliente-consolidado.md §12). reject_client valida la sesion y client.activate
-- dentro; nunca PUBLIC ni anon.
REVOKE ALL ON FUNCTION public.reject_client(p_client_id uuid, p_reason text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reject_client(p_client_id uuid, p_reason text) TO authenticated, service_role;
