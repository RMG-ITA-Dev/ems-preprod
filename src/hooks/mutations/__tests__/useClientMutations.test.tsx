import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import {
  useCreateClient,
  useUpdateClient,
  useDeleteClient,
  useSaveClientWithContacts,
  useSetClientActive,
  useRejectClient,
} from "../useClientMutations";

function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false },
      mutations: { retry: false },
    },
  });
  return ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
}

describe("useClientMutations", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("useCreateClient", () => {
    it("should create a client with required fields", async () => {
      const mockInsert = vi.fn().mockResolvedValue({ error: null });
      vi.mocked(supabase.from).mockReturnValue({ insert: mockInsert } as any);

      const { result } = renderHook(() => useCreateClient(), {
        wrapper: createWrapper(),
      });

      result.current.mutate({
        client_legal_name: "Acme Corp",
        tax_id: "123456789",
      });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));

      expect(supabase.from).toHaveBeenCalledWith("clients");
      // Se envía el payload sin RETURNING: insert() se resuelve solo.
      expect(mockInsert).toHaveBeenCalledWith({
        client_legal_name: "Acme Corp",
        tax_id: "123456789",
      });
      expect(toast.success).toHaveBeenCalled();
    });

    it("should create a client with optional fields", async () => {
      const mockInsert = vi.fn().mockResolvedValue({ error: null });
      vi.mocked(supabase.from).mockReturnValue({ insert: mockInsert } as any);

      const { result } = renderHook(() => useCreateClient(), {
        wrapper: createWrapper(),
      });

      // Cobranzas Fase 5: el contacto salió de la ficha (ahora vive en client_contacts y se
      // guarda con save_client_contacts). El alta en cambio ACEPTA client_id, porque no puede
      // devolver la fila creada y quien la llama necesita el id para los contactos.
      result.current.mutate({
        client_id: "11111111-1111-4111-8111-111111111111",
        client_legal_name: "Acme Corp",
        tax_id: "123456789",
        address: "Av. Siempre Viva 742",
      });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));

      expect(supabase.from).toHaveBeenCalledWith("clients");
    });
  });

  describe("useUpdateClient", () => {
    it("should update client fields", async () => {
      const mockData = { client_id: "1", client_legal_name: "Updated Corp" };
      const mockSingle = vi.fn().mockResolvedValue({ data: mockData, error: null });
      const mockSelect = vi.fn().mockReturnValue({ single: mockSingle });
      const mockEq = vi.fn().mockReturnValue({ select: mockSelect });
      const mockUpdate = vi.fn().mockReturnValue({ eq: mockEq });
      vi.mocked(supabase.from).mockReturnValue({ update: mockUpdate } as any);

      const { result } = renderHook(() => useUpdateClient(), {
        wrapper: createWrapper(),
      });

      result.current.mutate({ id: "1", data: { client_legal_name: "Updated Corp" } });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));

      expect(supabase.from).toHaveBeenCalledWith("clients");
      expect(mockEq).toHaveBeenCalledWith("client_id", "1");
      expect(toast.success).toHaveBeenCalled();
    });
  });

  // Eliminar clientes: por la RPC delete_client, no por un DELETE directo.
  describe("useDeleteClient", () => {
    it("llama a delete_client y da éxito solo si devuelve el mismo id", async () => {
      vi.mocked(supabase.rpc).mockResolvedValue({ data: "client-123", error: null } as any);
      const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
      const invalidate = vi.spyOn(qc, "invalidateQueries");
      const { result } = renderHook(() => useDeleteClient(), {
        wrapper: ({ children }: { children: React.ReactNode }) => (
          <QueryClientProvider client={qc}>{children}</QueryClientProvider>
        ),
      });

      result.current.mutate({ clientId: "client-123", expectedEngagementIds: ["eng-1"], reason: "duplicado" });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));

      expect(supabase.rpc).toHaveBeenCalledWith("delete_client", {
        p_client_id: "client-123",
        p_expected_engagement_ids: ["eng-1"],
        p_reason: "duplicado",
      });
      expect(supabase.from).not.toHaveBeenCalled();
      const keys = invalidate.mock.calls.map(([arg]) => JSON.stringify((arg as any).queryKey));
      for (const key of ["clients", "clients_full", "client_deletion_preview", "notifications", "engagements", "work_orders", "time-entries", "worksheets", "engagementAssignments", "work_order", "worksheet-by-engagement", "risk_work_orders", "dashboard", "encargo-engagements", "schedulerL1", "running_timer", "timer_entries_running"]) {
        expect(keys).toContain(JSON.stringify([key]));
      }
      expect(toast.success).toHaveBeenCalledTimes(1);
    });

    it("sin el id de vuelta no hay éxito", async () => {
      vi.mocked(supabase.rpc).mockResolvedValue({ data: null, error: null } as any);
      const { result } = renderHook(() => useDeleteClient(), { wrapper: createWrapper() });

      result.current.mutate({ clientId: "client-123", expectedEngagementIds: ["eng-1"] });
      await waitFor(() => expect(result.current.isError).toBe(true));

      expect(result.current.error?.message).toMatch(/^CLIENT_DELETE_UNCONFIRMED/);
      expect(toast.success).not.toHaveBeenCalled();
    });

    it("un rechazo con código no va a un toast (lo muestra la confirmación)", async () => {
      vi.mocked(supabase.rpc).mockResolvedValue({
        data: null,
        error: { message: "CLIENT_HAS_CHILDREN: otro cliente lo tiene como padre", code: "P0001" },
      } as any);
      const { result } = renderHook(() => useDeleteClient(), { wrapper: createWrapper() });

      result.current.mutate({ clientId: "client-123", expectedEngagementIds: ["eng-1"] });
      await waitFor(() => expect(result.current.isError).toBe(true));

      expect(toast.success).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("cualquier otro error va al manejador genérico", async () => {
      vi.mocked(supabase.rpc).mockResolvedValue({
        data: null,
        error: { message: "network error", code: "08006" },
      } as any);
      const { result } = renderHook(() => useDeleteClient(), { wrapper: createWrapper() });

      result.current.mutate({ clientId: "client-123", expectedEngagementIds: ["eng-1"] });
      await waitFor(() => expect(result.current.isError).toBe(true));

      expect(toast.success).not.toHaveBeenCalled();
      expect(toast.error).toHaveBeenCalled();
    });
  });

  // 1028-211: NIT y razón social ya no son únicos (ETL retiró las dos constraints), así que no
  // hay toasts de duplicado: todo error de cliente va al manejador genérico.
  describe("errores de cliente: manejador genérico", () => {
    it("un 23505 (de cualquier constraint) cae en el manejador genérico", async () => {
      const error = {
        code: "23505",
        message: "duplicate key value violates unique constraint",
        constraint: "some_other_constraint",
      };
      const mockInsert = vi.fn().mockResolvedValue({ error });
      vi.mocked(supabase.from).mockReturnValue({ insert: mockInsert } as any);

      const { result } = renderHook(() => useCreateClient(), {
        wrapper: createWrapper(),
      });

      result.current.mutate({
        client_legal_name: "Test",
        tax_id: "123",
      });

      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(toast.error).toHaveBeenCalledWith("Error creating client", expect.anything());
    });

    it("un error que no es 23505 también cae en el manejador genérico", async () => {
      const error = {
        code: "42501",
        message: "permission denied",
      };
      const mockInsert = vi.fn().mockResolvedValue({ error });
      vi.mocked(supabase.from).mockReturnValue({ insert: mockInsert } as any);

      const { result } = renderHook(() => useCreateClient(), {
        wrapper: createWrapper(),
      });

      result.current.mutate({
        client_legal_name: "Test",
        tax_id: "123",
      });

      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(toast.error).toHaveBeenCalledWith("Error creating client", expect.anything());
    });
  });

  // 1028-211 Fase 2: activar o desactivar pasa por la RPC set_client_active, no por client.update.
  describe("useSetClientActive", () => {
    it("llama a set_client_active con el cliente y el estado", async () => {
      vi.mocked(supabase.rpc).mockResolvedValue({ data: null, error: null } as any);
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
      const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
      const { result } = renderHook(() => useSetClientActive(), {
        wrapper: ({ children }: { children: React.ReactNode }) => (
          <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
        ),
      });

      result.current.mutate({ clientId: "c-1", active: true });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      expect(supabase.rpc).toHaveBeenCalledWith("set_client_active", { p_client_id: "c-1", p_active: true });
      // La ficha lee ['clients_full']: tiene que refrescarse junto con la lista.
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["clients"] });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["clients_full"] });
      expect(toast.success).toHaveBeenCalledWith("client.activatedSuccess");
    });

    it("un rechazo del servidor va al manejador de errores", async () => {
      vi.mocked(supabase.rpc).mockResolvedValue({
        data: null,
        error: { code: "42501", message: "CLIENT_ACTIVATION_FORBIDDEN: solo Cobranzas..." },
      } as any);
      const { result } = renderHook(() => useSetClientActive(), { wrapper: createWrapper() });

      result.current.mutate({ clientId: "c-1", active: true });

      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(toast.error).toHaveBeenCalled();
    });
  });

  // 1028-211: en save_client_with_contacts, una clave AUSENTE conserva el valor guardado y `null`
  // lo limpia. El hook tiene que reenviar el payload tal cual, sin rellenar ni quitar claves.
  describe("useSaveClientWithContacts — industry_id", () => {
    const contacts = [
      { contact_type: "general" as const, full_name: "Ana", email: "ana@x.com" },
      { contact_type: "cobranza" as const, full_name: "Luis", email: "luis@x.com" },
    ];

    it("reenvía industry_id = null a la RPC", async () => {
      vi.mocked(supabase.rpc).mockResolvedValue({ data: null, error: null } as any);
      const { result } = renderHook(() => useSaveClientWithContacts(), { wrapper: createWrapper() });

      result.current.mutate({
        clientId: "c-1",
        isNew: false,
        client: { client_legal_name: "Acme", tax_id: "99001", industry_id: null },
        contacts,
      });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      const [fn, args] = vi.mocked(supabase.rpc).mock.calls[0] as [string, Record<string, any>];
      expect(fn).toBe("save_client_with_contacts");
      expect(args.p_client).toHaveProperty("industry_id", null);
    });

    it("no agrega industry_id cuando no viene", async () => {
      vi.mocked(supabase.rpc).mockResolvedValue({ data: null, error: null } as any);
      const { result } = renderHook(() => useSaveClientWithContacts(), { wrapper: createWrapper() });

      result.current.mutate({
        clientId: "c-1",
        isNew: false,
        client: { client_legal_name: "Acme", tax_id: "99001" },
        contacts,
      });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      const [, args] = vi.mocked(supabase.rpc).mock.calls[0] as [string, Record<string, any>];
      expect(args.p_client).not.toHaveProperty("industry_id");
    });
  });

  // 1116-237: el cliente relacionado sigue la misma regla (ausente conserva, null quita), los contactos viajan
  // completos con su contact_id, y un guardado refresca la ficha, el plan de pagos y la cartera de Cobranzas.
  describe("useSaveClientWithContacts — relación y contactos (1116-237)", () => {
    const contacts = [
      { contact_id: "g", contact_type: "general" as const, full_name: "Ana", email: "ana@x.com", phone: "" },
      { contact_id: "k", contact_type: "cobranza" as const, full_name: "Luis", email: "luis@x.com", phone: "" },
      { contact_type: "cobranza" as const, full_name: "Nueva", email: "nueva@x.com", phone: "77712345" },
    ];
    const save = async (client: Record<string, unknown>) => {
      vi.mocked(supabase.rpc).mockResolvedValue({ data: null, error: null } as any);
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
      const invalidateSpy = vi.spyOn(queryClient, "invalidateQueries");
      const { result } = renderHook(() => useSaveClientWithContacts(), {
        wrapper: ({ children }: { children: React.ReactNode }) => (
          <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
        ),
      });
      result.current.mutate({
        clientId: "c-1",
        isNew: false,
        client: { client_legal_name: "Acme", tax_id: "99001", ...client },
        contacts,
      });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      const [, args] = vi.mocked(supabase.rpc).mock.calls[0] as [string, Record<string, any>];
      return { args, invalidateSpy };
    };

    it("reenvía el par tal cual cuando viene", async () => {
      const { args } = await save({ parent_client_id: "c-padre", parent_relationship: "sucursal_de" });
      expect(args.p_client).toMatchObject({ parent_client_id: "c-padre", parent_relationship: "sucursal_de" });
    });

    it("reenvía null para quitar la relación", async () => {
      const { args } = await save({ parent_client_id: null, parent_relationship: null });
      expect(args.p_client).toHaveProperty("parent_client_id", null);
      expect(args.p_client).toHaveProperty("parent_relationship", null);
    });

    it("sin las claves no las agrega", async () => {
      const { args } = await save({});
      expect(args.p_client).not.toHaveProperty("parent_client_id");
      expect(args.p_client).not.toHaveProperty("parent_relationship");
    });

    it("manda todos los contactos, con y sin id", async () => {
      const { args } = await save({});
      expect(args.p_contacts).toEqual(contacts);
    });

    it("refresca la ficha, los contactos del plan y la cartera", async () => {
      const { invalidateSpy } = await save({});
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["clients_full"] });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["client_contacts", "c-1"] });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["wo_client_contacts"] });
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ["collections"] });
    });

    it.each([
      ["CLIENT_RELATION_CYCLE: la relacion formaria un ciclo", "client.relation.errors.cycle"],
      ["CLIENT_RELATION_SELF: un cliente no puede", "client.relation.errors.self"],
      ["CLIENT_RELATION_INVALID: el cliente relacionado y el tipo", "client.relation.errors.invalid"],
    ])("traduce el rechazo %s", async (message, key) => {
      vi.mocked(supabase.rpc).mockResolvedValue({ data: null, error: { code: "23514", message } } as any);
      const { result } = renderHook(() => useSaveClientWithContacts(), { wrapper: createWrapper() });
      result.current.mutate({
        clientId: "c-1",
        isNew: false,
        client: { client_legal_name: "Acme", tax_id: "99001", parent_client_id: "c-2", parent_relationship: "proyecto_de" },
        contacts,
      });
      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(toast.error).toHaveBeenCalledWith(key);
    });
  });

  // Rechazo de clientes (docs/plan-rechazo-cliente-consolidado.md §9.4).
  describe("useRejectClient", () => {
    it("llama a reject_client, refresca y avisa una vez", async () => {
      vi.mocked(supabase.rpc).mockResolvedValue({ data: null, error: null } as any);
      const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
      const invalidate = vi.spyOn(qc, "invalidateQueries");
      const { result } = renderHook(() => useRejectClient(), {
        wrapper: ({ children }: { children: React.ReactNode }) => (
          <QueryClientProvider client={qc}>{children}</QueryClientProvider>
        ),
      });
      result.current.mutate({ clientId: "c-1", reason: "Falta el NIT" });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));

      expect(supabase.rpc).toHaveBeenCalledWith("reject_client", { p_client_id: "c-1", p_reason: "Falta el NIT" });
      const keys = invalidate.mock.calls.map(([arg]) => JSON.stringify((arg as any).queryKey));
      for (const key of ["clients", "clients_full", "notifications", "client_deletion_preview"]) {
        expect(keys).toContain(JSON.stringify([key]));
      }
      expect(toast.success).toHaveBeenCalledTimes(1);
    });

    it("un rechazo con código no va a un toast (lo muestra el diálogo)", async () => {
      vi.mocked(supabase.rpc).mockResolvedValue({
        data: null,
        error: { message: "CLIENT_NOT_PENDING: solo se puede rechazar un cliente pendiente", code: "P0001" },
      } as any);
      const { result } = renderHook(() => useRejectClient(), { wrapper: createWrapper() });
      result.current.mutate({ clientId: "c-1", reason: "x" });
      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(toast.error).not.toHaveBeenCalled();
      expect(toast.success).not.toHaveBeenCalled();
    });

    it("cualquier otro error va al manejador genérico", async () => {
      vi.mocked(supabase.rpc).mockResolvedValue({ data: null, error: { message: "network error", code: "08006" } } as any);
      const { result } = renderHook(() => useRejectClient(), { wrapper: createWrapper() });
      result.current.mutate({ clientId: "c-1", reason: "x" });
      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(toast.error).toHaveBeenCalled();
    });
  });

  describe("useSaveClientWithContacts — reenvío del creador", () => {
    const contacts = [
      { contact_type: "general" as const, full_name: "Gen", email: "g@x.com" },
      { contact_type: "cobranza" as const, full_name: "Cob", email: "c@x.com" },
    ];

    it("manda expected_rejected_at, refresca avisos y muestra solo el éxito del reenvío", async () => {
      vi.mocked(supabase.rpc).mockResolvedValue({ data: null, error: null } as any);
      const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
      const invalidate = vi.spyOn(qc, "invalidateQueries");
      const { result } = renderHook(() => useSaveClientWithContacts(), {
        wrapper: ({ children }: { children: React.ReactNode }) => (
          <QueryClientProvider client={qc}>{children}</QueryClientProvider>
        ),
      });
      result.current.mutate({
        clientId: "c-1",
        isNew: false,
        client: { client_legal_name: "Acme", tax_id: "99001", expected_rejected_at: "2026-12-02T15:00:00.123456+00:00" },
        contacts,
        resubmit: true,
      });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));

      expect(supabase.rpc).toHaveBeenCalledWith(
        "save_client_with_contacts",
        expect.objectContaining({
          p_client: expect.objectContaining({ expected_rejected_at: "2026-12-02T15:00:00.123456+00:00" }),
        }),
      );
      const keys = invalidate.mock.calls.map(([arg]) => JSON.stringify((arg as any).queryKey));
      expect(keys).toContain(JSON.stringify(["notifications"]));
      expect(keys).toContain(JSON.stringify(["client_deletion_preview"]));
      expect(toast.success).toHaveBeenCalledTimes(1);
      expect(toast.success).toHaveBeenCalledWith("client.reject.resubmitSuccess");
    });

    it("CLIENT_REJECTION_CHANGED: mensaje propio y refresca la ficha", async () => {
      vi.mocked(supabase.rpc).mockResolvedValue({
        data: null,
        error: { message: "CLIENT_REJECTION_CHANGED: el rechazo del cliente cambio", code: "P0001" },
      } as any);
      const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
      const invalidate = vi.spyOn(qc, "invalidateQueries");
      const { result } = renderHook(() => useSaveClientWithContacts(), {
        wrapper: ({ children }: { children: React.ReactNode }) => (
          <QueryClientProvider client={qc}>{children}</QueryClientProvider>
        ),
      });
      result.current.mutate({ clientId: "c-1", isNew: false, client: { client_legal_name: "Acme", tax_id: "1" }, contacts, resubmit: true });
      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(toast.error).toHaveBeenCalledWith("client.reject.errors.CLIENT_REJECTION_CHANGED");
      const keys = invalidate.mock.calls.map(([arg]) => JSON.stringify((arg as any).queryKey));
      expect(keys).toContain(JSON.stringify(["clients_full"]));
    });
  });
});
