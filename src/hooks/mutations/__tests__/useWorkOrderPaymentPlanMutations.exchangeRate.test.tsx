import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import {
  useUpsertPaymentPlan,
  useBatchUpsertInstallments,
  useUpdateInstallmentStatus,
  useUpdateInstallmentExchangeRate,
  useRescheduleInstallment,
  useRecordInstallmentConfirmation,
  useUpdateCollectionDate,
  useCreateExpenseReimbursementRow,
} from "../useWorkOrderPaymentPlanMutations";

// 0722-156b (Fase 2): upsert incluye exchange_rate_mode; el batch de cuotas incluye los 2
// TCs nuevos; la transicion de estado incluye el snapshot de TC correspondiente en el MISMO
// update (atomico); el error EXCHANGE_RATE_LOCKED del trigger de freeze dispara un toast
// especifico en vez del generico de createMutationErrorHandler.

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

describe("useWorkOrderPaymentPlanMutations — exchange rate (0722-156b Fase 2)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("useUpsertPaymentPlan", () => {
    it("PEX1: upsert payload includes exchange_rate_mode", async () => {
      const mockData = {
        plan_id: "plan-1",
        wo_id: "wo-1",
        exchange_rate: 6.96,
        payment_days: 30,
        exchange_rate_mode: "variable",
      };
      const mockSingle = vi.fn().mockResolvedValue({ data: mockData, error: null });
      const mockSelect = vi.fn().mockReturnValue({ single: mockSingle });
      const mockUpsert = vi.fn().mockReturnValue({ select: mockSelect });
      vi.mocked(supabase.from).mockReturnValue({ upsert: mockUpsert } as any);

      const { result } = renderHook(() => useUpsertPaymentPlan(), { wrapper: createWrapper() });
      result.current.mutate({
        wo_id: "wo-1",
        exchange_rate: 6.96,
        payment_days: 30,
        exchange_rate_mode: "variable",
      });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      expect(mockUpsert).toHaveBeenCalledWith(
        expect.objectContaining({ exchange_rate_mode: "variable" }),
        { onConflict: "wo_id" },
      );
    });

    it("PEX2: EXCHANGE_RATE_LOCKED error shows the specific translated toast, not the generic handler", async () => {
      const mockSingle = vi.fn().mockResolvedValue({
        data: null,
        error: { message: "EXCHANGE_RATE_LOCKED: el tipo de cambio del plan de pagos no puede modificarse" },
      });
      const mockSelect = vi.fn().mockReturnValue({ single: mockSingle });
      const mockUpsert = vi.fn().mockReturnValue({ select: mockSelect });
      vi.mocked(supabase.from).mockReturnValue({ upsert: mockUpsert } as any);

      const { result } = renderHook(() => useUpsertPaymentPlan(), { wrapper: createWrapper() });
      result.current.mutate({ wo_id: "wo-1", exchange_rate: 7.0, payment_days: 30, exchange_rate_mode: "fijo" });

      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(toast.error).toHaveBeenCalledWith("workOrders.paymentPlan.errorExchangeRateLocked");
    });

    // Decision del operador 2026-09-10: wo_payment_plan_guard_exchange_rate (migracion
    // 20260908150000) rechaza con este token si quien escribe no es el gerente del
    // encargo ni admin -- distinto de EXCHANGE_RATE_LOCKED (momento/estado), este es
    // sobre el rol de quien hace la llamada.
    it("PEX2b: EXCHANGE_RATE_FORBIDDEN error shows the specific translated toast, not the generic handler", async () => {
      const mockSingle = vi.fn().mockResolvedValue({
        data: null,
        error: { message: "EXCHANGE_RATE_FORBIDDEN: solo el gerente del encargo (o un administrador) puede modificar el tipo de cambio inicial del plan de pagos" },
      });
      const mockSelect = vi.fn().mockReturnValue({ single: mockSingle });
      const mockUpsert = vi.fn().mockReturnValue({ select: mockSelect });
      vi.mocked(supabase.from).mockReturnValue({ upsert: mockUpsert } as any);

      const { result } = renderHook(() => useUpsertPaymentPlan(), { wrapper: createWrapper() });
      result.current.mutate({ wo_id: "wo-1", exchange_rate: 7.0, payment_days: 30, exchange_rate_mode: "fijo" });

      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(toast.error).toHaveBeenCalledWith("workOrders.paymentPlan.errorExchangeRateForbidden");
    });

    // dash_socio: wo_payment_plan.exchange_rate pasa a NOT NULL DEFAULT
    // latest_exchange_rate(); un `null` explícito debe omitirse del payload (no
    // enviarse como `null`) para que PostgREST aplique el DEFAULT en vez de fallar
    // con 23502.
    it("PEX11: exchange_rate null is omitted from the upsert payload (undefined, not null)", async () => {
      const mockData = {
        plan_id: "plan-1",
        wo_id: "wo-1",
        exchange_rate: 10.99,
        payment_days: 30,
        exchange_rate_mode: "fijo",
      };
      const mockSingle = vi.fn().mockResolvedValue({ data: mockData, error: null });
      const mockSelect = vi.fn().mockReturnValue({ single: mockSingle });
      const mockUpsert = vi.fn().mockReturnValue({ select: mockSelect });
      vi.mocked(supabase.from).mockReturnValue({ upsert: mockUpsert } as any);

      const { result } = renderHook(() => useUpsertPaymentPlan(), { wrapper: createWrapper() });
      result.current.mutate({
        wo_id: "wo-1",
        exchange_rate: null,
        payment_days: 30,
        exchange_rate_mode: "fijo",
      });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      const payload = mockUpsert.mock.calls[0][0];
      // El objeto JS conserva la clave con valor `undefined` (in-operator sigue
      // siendo true), pero JSON.stringify -- lo que realmente viaja a PostgREST --
      // la omite, que es lo que hace que el DEFAULT de la columna se aplique.
      expect(payload.exchange_rate).toBeUndefined();
      // JSON.parse(JSON.stringify(...)) reproduce lo que PostgREST recibe: la clave
      // con valor undefined desaparece por completo (a diferencia de una comprobación
      // directa con "in"/toHaveProperty sobre el objeto JS original).
      expect(JSON.parse(JSON.stringify(payload))).not.toHaveProperty("exchange_rate");
    });

    it("PEX12: 23502 NOT NULL violation on exchange_rate shows the unavailable-rate toast", async () => {
      const mockSingle = vi.fn().mockResolvedValue({
        data: null,
        error: { code: "23502", message: 'null value in column "exchange_rate" of relation "wo_payment_plan" violates not-null constraint' },
      });
      const mockSelect = vi.fn().mockReturnValue({ single: mockSingle });
      const mockUpsert = vi.fn().mockReturnValue({ select: mockSelect });
      vi.mocked(supabase.from).mockReturnValue({ upsert: mockUpsert } as any);

      const { result } = renderHook(() => useUpsertPaymentPlan(), { wrapper: createWrapper() });
      result.current.mutate({ wo_id: "wo-1", exchange_rate: null, payment_days: 30, exchange_rate_mode: "fijo" });

      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(toast.error).toHaveBeenCalledWith("workOrders.paymentPlan.errorExchangeRateUnavailable");
    });
  });

  describe("useBatchUpsertInstallments", () => {
    // MUST FIX 0722-156b review iteracion 4 #4: el delete de huerfanos + el upsert
    // corrian en 2 llamadas HTTP separadas (2 transacciones distintas) -- un error en
    // la segunda dejaba la primera committeada igual. Ahora es 1 sola llamada a
    // sync_wo_payment_installments (1 sola transaccion en el server).
    it("PEX3: sends the installment rows (incl. invoice/payment_exchange_rate) in a single RPC call", async () => {
      const mockRpc = vi.fn().mockResolvedValue({ data: [], error: null });
      vi.mocked(supabase.rpc).mockImplementation(mockRpc);

      const { result } = renderHook(() => useBatchUpsertInstallments(), { wrapper: createWrapper() });
      result.current.mutate({
        planId: "plan-1",
        woId: "wo-1",
        installments: [
          {
            installment_id: "inst-1",
            plan_id: "plan-1",
            wo_id: "wo-1",
            installment_number: 1,
            agreed_invoice_date: null,
            agreed_payment_date: null,
            collection_invoice_date: null,
            collection_payment_date: null,
            payment_date_actual: null,
            percentage: 100,
            amount: 1000,
            status: "Pending",
            invoice_exchange_rate: 6.96,
            payment_exchange_rate: 6.96,
          },
        ],
      });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      expect(mockRpc).toHaveBeenCalledTimes(1);
      expect(mockRpc).toHaveBeenCalledWith(
        "sync_wo_payment_installments",
        expect.objectContaining({
          p_plan_id: "plan-1",
          p_wo_id: "wo-1",
          p_installments: [expect.objectContaining({ invoice_exchange_rate: 6.96, payment_exchange_rate: 6.96 })],
        }),
      );
    });

    it("PEX3b: INSTALLMENT_LOCKED error from the RPC shows the specific translated toast", async () => {
      vi.mocked(supabase.rpc).mockResolvedValue({
        data: null,
        error: { message: "INSTALLMENT_LOCKED: esta cuota ya fue facturada y no puede modificarse (porcentaje/monto/numero)" },
      } as any);

      const { result } = renderHook(() => useBatchUpsertInstallments(), { wrapper: createWrapper() });
      result.current.mutate({
        planId: "plan-1",
        woId: "wo-1",
        installments: [
          {
            installment_id: "inst-1",
            plan_id: "plan-1",
            wo_id: "wo-1",
            installment_number: 1,
            agreed_invoice_date: null,
            agreed_payment_date: null,
            collection_invoice_date: null,
            collection_payment_date: null,
            payment_date_actual: null,
            percentage: 100,
            amount: 1000,
            status: "Invoiced",
            invoice_exchange_rate: 6.96,
            payment_exchange_rate: 6.96,
          },
        ],
      });

      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(toast.error).toHaveBeenCalledWith("workOrders.paymentPlan.errorInstallmentLocked");
    });
  });

  describe("useUpdateInstallmentStatus", () => {
    // Cobranzas Fase 1 (issue #352): la transicion dejo de ser un UPDATE armado en el
    // cliente y pasa por la RPC invoice_installment, que ademas verifica rol, OT aprobada y
    // estado esperado en el servidor. El TC sigue viajando en la MISMA llamada: el guard de
    // freeze mira OLD.status, asi que una vez facturada la cuota ya no se puede escribir.
    it("PEX4: facturar llama a invoice_installment con el TC en la misma llamada", async () => {
      const mockRpc = vi.fn().mockResolvedValue({ error: null });
      vi.mocked(supabase.rpc).mockImplementation(mockRpc as never);

      const { result } = renderHook(() => useUpdateInstallmentStatus(), { wrapper: createWrapper() });
      result.current.mutate({
        installmentId: "inst-1",
        newStatus: "Invoiced",
        prevStatus: "Pending",
        woId: "wo-1",
        paymentDays: 30,
        invoiceExchangeRate: 6.97,
      });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      expect(mockRpc).toHaveBeenCalledTimes(1);
      expect(mockRpc).toHaveBeenCalledWith(
        "invoice_installment",
        expect.objectContaining({
          p_installment_id: "inst-1",
          // El estado esperado es el control de concurrencia: si otra persona ya facturo,
          // la RPC responde INSTALLMENT_STALE en vez de pisar el cambio.
          p_expected_status: "Pending",
          p_invoice_exchange_rate: 6.97,
        }),
      );
      // Y el vencimiento viaja ya calculado en el cliente (dias de pago en CALENDARIO, E-07).
      expect(mockRpc.mock.calls[0][1].p_payment_due_date).toMatch(/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/);
    });

    it("PEX5: cobrar llama a collect_installment con el TC de pago en la misma llamada", async () => {
      const mockRpc = vi.fn().mockResolvedValue({ error: null });
      vi.mocked(supabase.rpc).mockImplementation(mockRpc as never);

      const { result } = renderHook(() => useUpdateInstallmentStatus(), { wrapper: createWrapper() });
      result.current.mutate({
        installmentId: "inst-1",
        newStatus: "Completed",
        prevStatus: "Invoiced",
        woId: "wo-1",
        paymentExchangeRate: 7.01,
        paymentExchangeRateDate: "2026-10-09",
      });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      expect(mockRpc).toHaveBeenCalledTimes(1);
      expect(mockRpc).toHaveBeenCalledWith(
        "collect_installment",
        expect.objectContaining({
          p_installment_id: "inst-1",
          p_expected_status: "Invoiced",
          p_payment_exchange_rate: 7.01,
          // 1028-214: de qué cotización salió el TC de pago.
          p_payment_exchange_rate_date: "2026-10-09",
        }),
      );
    });

    it("PEX6: la mora manual no toca ningun tipo de cambio (siguen congelados)", async () => {
      const mockRpc = vi.fn().mockResolvedValue({ error: null });
      vi.mocked(supabase.rpc).mockImplementation(mockRpc as never);

      const { result } = renderHook(() => useUpdateInstallmentStatus(), { wrapper: createWrapper() });
      result.current.mutate({
        installmentId: "inst-1",
        newStatus: "Overdue",
        prevStatus: "Invoiced",
        woId: "wo-1",
      });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      expect(mockRpc).toHaveBeenCalledWith(
        "set_installment_overdue",
        expect.objectContaining({ p_expected_status: "Invoiced", p_overdue: true }),
      );
      const args = mockRpc.mock.calls[0][1];
      expect(args).not.toHaveProperty("p_invoice_exchange_rate");
      expect(args).not.toHaveProperty("p_payment_exchange_rate");
    });

    it("PEX7: EXCHANGE_RATE_LOCKED error on a status update shows the specific translated toast", async () => {
      const mockRpc = vi.fn().mockResolvedValue({
        error: { message: "EXCHANGE_RATE_LOCKED: el tipo de cambio de facturacion de esta cuota ya esta congelado" },
      });
      vi.mocked(supabase.rpc).mockImplementation(mockRpc as never);

      const { result } = renderHook(() => useUpdateInstallmentStatus(), { wrapper: createWrapper() });
      result.current.mutate({
        installmentId: "inst-1",
        newStatus: "Invoiced",
        prevStatus: "Pending",
        woId: "wo-1",
        invoiceExchangeRate: 6.97,
      });

      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(toast.error).toHaveBeenCalledWith("workOrders.paymentPlan.errorExchangeRateLocked");
    });
  });

  // Ajuste contractual de Pelaez, E-07 (diseño B): el vencimiento = facturación + días de pago
  // en CALENDARIO, sin saltar fines de semana ni feriados. Con el reloj fijado se comprueba el
  // valor EXACTO que viaja en cada consumidor (ya no basta con "tiene forma de fecha").
  // 2026-09-18 es viernes; +30 cae en domingo (con días hábiles habría caído más tarde).
  describe("plazo en días de calendario (E-07)", () => {
    beforeEach(() => {
      // Solo se falsea Date: waitFor() de RTL necesita los temporizadores reales.
      vi.useFakeTimers({ toFake: ["Date"] });
      // 11:00 en La Paz del 18/09/2026.
      vi.setSystemTime(new Date("2026-09-18T15:00:00Z"));
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it("PCAL1: facturar manda p_payment_due_date = hoy + plazo corrido (30 → 18/10/2026, 240 → 16/05/2027)", async () => {
      const mockRpc = vi.fn().mockResolvedValue({ error: null });
      vi.mocked(supabase.rpc).mockImplementation(mockRpc as never);

      const { result } = renderHook(() => useUpdateInstallmentStatus(), { wrapper: createWrapper() });
      result.current.mutate({ installmentId: "inst-1", newStatus: "Invoiced", prevStatus: "Pending", woId: "wo-1", paymentDays: 30 });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      expect(mockRpc.mock.calls[0][1].p_invoice_date).toBe("2026-09-18");
      expect(mockRpc.mock.calls[0][1].p_payment_due_date).toBe("2026-10-18");

      mockRpc.mockClear();
      result.current.mutate({ installmentId: "inst-2", newStatus: "Invoiced", prevStatus: "Pending", woId: "wo-1", paymentDays: 240 });
      await waitFor(() => expect(mockRpc).toHaveBeenCalledTimes(1));
      expect(mockRpc.mock.calls[0][1].p_payment_due_date).toBe("2027-05-16");
    });

    it("PCAL2: facturar sin paymentDays usa 30 días corridos por defecto", async () => {
      const mockRpc = vi.fn().mockResolvedValue({ error: null });
      vi.mocked(supabase.rpc).mockImplementation(mockRpc as never);

      const { result } = renderHook(() => useUpdateInstallmentStatus(), { wrapper: createWrapper() });
      result.current.mutate({ installmentId: "inst-1", newStatus: "Invoiced", prevStatus: "Pending", woId: "wo-1" });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      expect(mockRpc.mock.calls[0][1].p_payment_due_date).toBe("2026-10-18");
    });

    it("PFP1: facturar con una fecha elegida la manda como p_invoice_date y calcula el vencimiento desde ella (01/09 + 30 = 01/10)", async () => {
      const mockRpc = vi.fn().mockResolvedValue({ error: null });
      vi.mocked(supabase.rpc).mockImplementation(mockRpc as never);

      const { result } = renderHook(() => useUpdateInstallmentStatus(), { wrapper: createWrapper() });
      result.current.mutate({
        installmentId: "inst-1",
        newStatus: "Invoiced",
        prevStatus: "Pending",
        woId: "wo-1",
        invoiceDate: "2026-09-01",
        paymentDays: 30,
      });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      expect(mockRpc.mock.calls[0][1].p_invoice_date).toBe("2026-09-01");
      expect(mockRpc.mock.calls[0][1].p_payment_due_date).toBe("2026-10-01");
    });

    it("PFP2: cobrar con una fecha elegida la manda como p_payment_date (no la de hoy)", async () => {
      const mockRpc = vi.fn().mockResolvedValue({ error: null });
      vi.mocked(supabase.rpc).mockImplementation(mockRpc as never);

      const { result } = renderHook(() => useUpdateInstallmentStatus(), { wrapper: createWrapper() });
      result.current.mutate({
        installmentId: "inst-1",
        newStatus: "Completed",
        prevStatus: "Invoiced",
        woId: "wo-1",
        paymentDate: "2026-09-10",
      });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      expect(mockRpc.mock.calls[0][1].p_payment_date).toBe("2026-09-10");
    });

    it("PFP3: fecha futura y pago anterior a la factura tienen cada uno su mensaje traducido", async () => {
      const mockRpc = vi
        .fn()
        .mockResolvedValueOnce({ error: { message: "INSTALLMENT_DATE_FUTURE: la fecha no puede ser futura" } })
        .mockResolvedValueOnce({ error: { message: "INSTALLMENT_DATE_BEFORE_INVOICE: el pago no puede ser anterior a la factura" } });
      vi.mocked(supabase.rpc).mockImplementation(mockRpc as never);

      const { result } = renderHook(() => useUpdateInstallmentStatus(), { wrapper: createWrapper() });
      result.current.mutate({ installmentId: "inst-1", newStatus: "Invoiced", prevStatus: "Pending", woId: "wo-1" });
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith("workOrders.paymentPlan.errorInstallmentDateFuture"));

      result.current.mutate({ installmentId: "inst-1", newStatus: "Completed", prevStatus: "Invoiced", woId: "wo-1" });
      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith("workOrders.paymentPlan.errorInstallmentDateBeforeInvoice"),
      );
    });

    it("PCAL3: reprogramar manda p_new_payment_due_date = nueva facturación + plazo (vie 30/10 + 15 = sáb 14/11)", async () => {
      const mockRpc = vi.fn().mockResolvedValue({ error: null });
      vi.mocked(supabase.rpc).mockImplementation(mockRpc as never);

      const { result } = renderHook(() => useRescheduleInstallment(), { wrapper: createWrapper() });
      result.current.mutate({
        installmentId: "inst-1",
        newInvoiceDate: "2026-10-30",
        reason: "según proyección de Contabilidad",
        expectedInvoiceDate: "2026-10-15",
        paymentDays: 15,
        woId: "wo-1",
      });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      expect(mockRpc).toHaveBeenCalledWith(
        "reschedule_installment",
        expect.objectContaining({ p_new_invoice_date: "2026-10-30", p_new_payment_due_date: "2026-11-14" }),
      );
    });

    it("PCAL4: registrar confirmación negativa con fecha nueva calcula el vencimiento en calendario (30/12/2026 + 3 = 02/01/2027)", async () => {
      const mockRpc = vi.fn().mockResolvedValue({ error: null });
      vi.mocked(supabase.rpc).mockImplementation(mockRpc as never);

      const { result } = renderHook(() => useRecordInstallmentConfirmation(), { wrapper: createWrapper() });
      result.current.mutate({
        installmentId: "inst-1",
        confirmed: false,
        expectedInvoiceDate: "2026-12-01",
        note: "el cliente pidió moverla",
        newInvoiceDate: "2026-12-30",
        paymentDays: 3,
        woId: "wo-1",
      });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      expect(mockRpc).toHaveBeenCalledWith(
        "record_installment_confirmation",
        expect.objectContaining({ p_new_invoice_date: "2026-12-30", p_new_payment_due_date: "2027-01-02" }),
      );
    });

    it("PCAL5: confirmar sin fecha nueva no manda vencimiento", async () => {
      const mockRpc = vi.fn().mockResolvedValue({ error: null });
      vi.mocked(supabase.rpc).mockImplementation(mockRpc as never);

      const { result } = renderHook(() => useRecordInstallmentConfirmation(), { wrapper: createWrapper() });
      result.current.mutate({ installmentId: "inst-1", confirmed: true, expectedInvoiceDate: "2026-12-01", paymentDays: 30, woId: "wo-1" });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      expect(mockRpc.mock.calls[0][1].p_new_payment_due_date).toBeNull();
    });

    it("PCAL6: editar la fecha de facturación real recalcula collection_payment_date en calendario", async () => {
      const mockEq = vi.fn().mockResolvedValue({ error: null });
      const mockUpdate = vi.fn().mockReturnValue({ eq: mockEq });
      vi.mocked(supabase.from).mockReturnValue({ update: mockUpdate } as any);

      const { result } = renderHook(() => useUpdateCollectionDate(), { wrapper: createWrapper() });
      result.current.mutate({ installmentId: "inst-1", collectionInvoiceDate: "2026-09-18", paymentDays: 7, woId: "wo-1" });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      expect(mockUpdate).toHaveBeenCalledWith({ collection_invoice_date: "2026-09-18", collection_payment_date: "2026-09-25" });
    });

    it("PCAL7: la fila de reembolso de gastos usa hoy + plazo corrido", async () => {
      const mockRpc = vi.fn().mockResolvedValue({ error: null });
      vi.mocked(supabase.rpc).mockImplementation(mockRpc as never);

      const { result } = renderHook(() => useCreateExpenseReimbursementRow(), { wrapper: createWrapper() });
      result.current.mutate({ woId: "wo-1", paymentDays: 15 });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      expect(mockRpc).toHaveBeenCalledWith(
        "create_expense_reimbursement_row",
        { p_wo_id: "wo-1", p_payment_due_date: "2026-10-03" },
      );
    });
  });

  // Amendment 2026-09-07: TC Facturación/Pago solo se habilitan con la OT Aprobada,
  // momento en el que ya no hay boton "Guardar" de pagina — se persisten de inmediato
  // (mismo patron que useUpdateCollectionDate) para no quedar atrapados en memoria.
  describe("useUpdateInstallmentExchangeRate", () => {
    it("PEX8: persiste invoice_exchange_rate directo, sin pasar por otra columna", async () => {
      const mockEq = vi.fn().mockResolvedValue({ error: null });
      const mockUpdate = vi.fn().mockReturnValue({ eq: mockEq });
      vi.mocked(supabase.from).mockReturnValue({ update: mockUpdate } as any);

      const { result } = renderHook(() => useUpdateInstallmentExchangeRate(), { wrapper: createWrapper() });
      result.current.mutate({ installmentId: "inst-1", field: "invoice_exchange_rate", value: 6.97, woId: "wo-1" });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      expect(mockUpdate).toHaveBeenCalledWith({ invoice_exchange_rate: 6.97 });
      expect(mockEq).toHaveBeenCalledWith("installment_id", "inst-1");
    });

    it("PEX9: persiste payment_exchange_rate directo", async () => {
      const mockEq = vi.fn().mockResolvedValue({ error: null });
      const mockUpdate = vi.fn().mockReturnValue({ eq: mockEq });
      vi.mocked(supabase.from).mockReturnValue({ update: mockUpdate } as any);

      const { result } = renderHook(() => useUpdateInstallmentExchangeRate(), { wrapper: createWrapper() });
      result.current.mutate({ installmentId: "inst-1", field: "payment_exchange_rate", value: 7.01, woId: "wo-1" });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      expect(mockUpdate).toHaveBeenCalledWith({ payment_exchange_rate: 7.01 });
    });

    // 1028-214: el TC traído de una fecha guarda también su cotización; uno tecleado la limpia.
    it("PEX13: con rateDate escribe el TC y su fecha en el mismo update", async () => {
      const mockEq = vi.fn().mockResolvedValue({ error: null });
      const mockUpdate = vi.fn().mockReturnValue({ eq: mockEq });
      vi.mocked(supabase.from).mockReturnValue({ update: mockUpdate } as any);

      const { result } = renderHook(() => useUpdateInstallmentExchangeRate(), { wrapper: createWrapper() });
      result.current.mutate({
        installmentId: "inst-1", field: "invoice_exchange_rate", value: 6.9, rateDate: "2026-10-09", woId: "wo-1",
      });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      expect(mockUpdate).toHaveBeenCalledWith({ invoice_exchange_rate: 6.9, invoice_exchange_rate_date: "2026-10-09" });
    });

    it("PEX14: rateDate null limpia la fecha (TC tecleado a mano)", async () => {
      const mockEq = vi.fn().mockResolvedValue({ error: null });
      const mockUpdate = vi.fn().mockReturnValue({ eq: mockEq });
      vi.mocked(supabase.from).mockReturnValue({ update: mockUpdate } as any);

      const { result } = renderHook(() => useUpdateInstallmentExchangeRate(), { wrapper: createWrapper() });
      result.current.mutate({
        installmentId: "inst-1", field: "payment_exchange_rate", value: 7.2, rateDate: null, woId: "wo-1",
      });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      expect(mockUpdate).toHaveBeenCalledWith({ payment_exchange_rate: 7.2, payment_exchange_rate_date: null });
    });

    it("PEX10: EXCHANGE_RATE_LOCKED (ej. la cuota se congelo en otra pestaña) muestra el toast especifico", async () => {
      const mockEq = vi.fn().mockResolvedValue({
        error: { message: "EXCHANGE_RATE_LOCKED: el tipo de cambio de facturacion de esta cuota ya esta congelado" },
      });
      const mockUpdate = vi.fn().mockReturnValue({ eq: mockEq });
      vi.mocked(supabase.from).mockReturnValue({ update: mockUpdate } as any);

      const { result } = renderHook(() => useUpdateInstallmentExchangeRate(), { wrapper: createWrapper() });
      result.current.mutate({ installmentId: "inst-1", field: "invoice_exchange_rate", value: 6.97, woId: "wo-1" });

      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(toast.error).toHaveBeenCalledWith("workOrders.paymentPlan.errorExchangeRateLocked");
    });
  });
});
