import React from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { AuthProvider, useAuth } from "../useAuth";
import { supabase } from "@/integrations/supabase/client";
import { rearmSessionRecovery } from "@/lib/sessionRecovery";
import { cacheMicrosoftPhoto, clearProfilePhotos } from "@/lib/profilePhoto";

// Fase 7 (plan v2 §A.3, "Tests to Update"): useAuth's only change this phase
// is re-arming session recovery inside the existing onAuthStateChange
// callback. Mocked so this file asserts the wiring, not sessionRecovery's own
// behavior (covered by src/lib/__tests__/sessionRecovery.test.tsx).
// Foto del avatar (Entrega 3 de Entra): se verifica el cableado en onAuthStateChange; la lógica
// de Graph y localStorage está en src/lib/__tests__/profilePhoto.test.ts.
vi.mock("@/lib/profilePhoto", () => ({
  cacheMicrosoftPhoto: vi.fn(),
  clearProfilePhotos: vi.fn(),
}));

vi.mock("@/lib/sessionRecovery", () => ({
  rearmSessionRecovery: vi.fn(),
}));

// Mock supabase
vi.mock("@/integrations/supabase/client", () => ({
  supabase: {
    auth: {
      getSession: vi.fn(),
      onAuthStateChange: vi.fn(),
      signInWithPassword: vi.fn(),
      signUp: vi.fn(),
      signOut: vi.fn(),
      updateUser: vi.fn(),
      resetPasswordForEmail: vi.fn(),
      setSession: vi.fn(),
      signInWithOAuth: vi.fn(),
    },
    functions: {
      invoke: vi.fn(),
    },
    rpc: vi.fn(),
    from: vi.fn((table: string) => {
      if (table === 'staff') {
        return {
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              maybeSingle: vi.fn().mockResolvedValue({
                data: { is_active: true },
                error: null,
              }),
            }),
          }),
        } as any;
      }
      if (table === 'user_roles') {
        return {
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              eq: vi.fn().mockReturnValue({
                maybeSingle: vi.fn().mockResolvedValue({
                  data: null,
                  error: null,
                }),
              }),
            }),
          }),
        } as any;
      }
      throw new Error(`Unexpected table in useAuth test: ${table}`);
    }),
  },
}));

function createWrapper() {
  return ({ children }: { children: React.ReactNode }) => (
    <AuthProvider>{children}</AuthProvider>
  );
}

// BUG 0514-115 (Codex P1 follow-up): signIn no longer calls the lockout RPCs
// from the client; it invokes the `secure-signin` edge function instead. The
// helper below routes mocked invoke calls per function name so each test can
// shape the secure-signin response without disturbing assign-user-role.
function mockInvoke(handlers: {
  "secure-signin"?: () => Promise<{ data: any; error: any }>;
  "assign-user-role"?: () => Promise<{ data: any; error: any }>;
}) {
  vi.mocked(supabase.functions.invoke).mockImplementation((name: string) => {
    const handler = handlers[name as keyof typeof handlers];
    if (handler) return handler() as any;
    return Promise.resolve({ data: null, error: null }) as any;
  });
}

function defaultSecureSigninSuccess() {
  return {
    data: {
      ok: true,
      session: {
        access_token: "token",
        refresh_token: "refresh",
        expires_in: 3600,
        token_type: "bearer",
        user: { id: "user-123" },
      },
    },
    error: null,
  };
}

describe("useAuth", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    // Default mock: no session
    vi.mocked(supabase.auth.getSession).mockResolvedValue({
      data: { session: null },
      error: null,
    });

    vi.mocked(supabase.auth.onAuthStateChange).mockReturnValue({
      data: {
        subscription: {
          id: "test",
          callback: vi.fn(),
          unsubscribe: vi.fn(),
        },
      },
    });

    // Default setSession: returns a valid session/user so signIn proceeds to
    // the staff/role checks unless a test overrides it.
    vi.mocked(supabase.auth.setSession).mockResolvedValue({
      data: {
        session: { access_token: "token", refresh_token: "refresh" } as any,
        user: { id: "user-123" } as any,
      },
      error: null,
    });

    // updatePassword still calls reset_login_attempts directly (post-recovery,
    // the user is authenticated and clears their own counter via the RPC's
    // jwt-email guard). Default to a no-op.
    vi.mocked(supabase.rpc).mockResolvedValue({ data: null, error: null } as any);
  });

  it("throws error when used outside AuthProvider", () => {
    // Suppress console.error for this test
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});

    expect(() => {
      renderHook(() => useAuth());
    }).toThrow("useAuth must be used within an AuthProvider");

    spy.mockRestore();
  });

  it("provides initial loading state", () => {
    const { result } = renderHook(() => useAuth(), {
      wrapper: createWrapper(),
    });

    // Initially loading
    expect(result.current.loading).toBe(true);
    expect(result.current.user).toBe(null);
    expect(result.current.session).toBe(null);
  });

  it("updates user state from session", async () => {
    const mockUser = { id: "user-123", email: "test@example.com" };
    const mockSession = {
      user: mockUser,
      access_token: "token",
      refresh_token: "refresh",
      expires_in: 3600,
      token_type: "bearer",
    };

    vi.mocked(supabase.auth.getSession).mockResolvedValue({
      data: { session: mockSession as any },
      error: null,
    });

    // Simulate onAuthStateChange callback
    vi.mocked(supabase.auth.onAuthStateChange).mockImplementation((callback) => {
      // Call immediately with session
      setTimeout(() => callback("SIGNED_IN", mockSession as any), 0);
      return {
        data: {
          subscription: {
            id: "test",
            callback,
            unsubscribe: vi.fn(),
          },
        },
      };
    });

    const { result } = renderHook(() => useAuth(), {
      wrapper: createWrapper(),
    });

    // Wait for session to load
    await vi.waitFor(() => {
      expect(result.current.loading).toBe(false);
    });

    expect(result.current.user?.id).toBe("user-123");
  });

  it("signIn invokes secure-signin and installs the session (no longer awaits assign-user-role)", async () => {
    mockInvoke({
      "secure-signin": async () => defaultSecureSigninSuccess(),
      "assign-user-role": async () => ({
        data: { role: "staff", isFirstUser: false },
        error: null,
      }),
    });

    const { result } = renderHook(() => useAuth(), {
      wrapper: createWrapper(),
    });

    // Pass a non-normalized email — the client forwards it verbatim to the
    // edge function, which is responsible for normalization server-side.
    await act(async () => {
      const response = await result.current.signIn(" Test@Example.COM ", "password123");
      expect(response.error).toBe(null);
    });

    expect(supabase.functions.invoke).toHaveBeenCalledWith("secure-signin", {
      body: { email: " Test@Example.COM ", password: "password123" },
    });

    // The session returned by the edge function is installed locally so
    // onAuthStateChange picks it up.
    expect(supabase.auth.setSession).toHaveBeenCalledWith({
      access_token: "token",
      refresh_token: "refresh",
    });

    // assign-user-role ya NO va en el camino del login (costaba ~0,9-1,5 s): el trigger on_auth_user_created
    // asigna el rol al crear la cuenta y useUserRole llama a la funcion solo si la fila falta.
    expect(supabase.functions.invoke).not.toHaveBeenCalledWith(
      "assign-user-role",
      expect.anything(),
    );

    // The client must NOT call signInWithPassword directly anymore — the
    // edge function owns that call so the lockout counter can only be
    // incremented in response to a real GoTrue failure.
    expect(supabase.auth.signInWithPassword).not.toHaveBeenCalled();
    // Same for the lockout RPCs: anon-execute was revoked, so the client
    // must never call them on the sign-in path.
    expect(supabase.rpc).not.toHaveBeenCalledWith("check_login_allowed", expect.anything());
    expect(supabase.rpc).not.toHaveBeenCalledWith("record_failed_login", expect.anything());
    expect(supabase.rpc).not.toHaveBeenCalledWith("reset_login_attempts", expect.anything());
  });

  it("signIn returns error on invalid credentials", async () => {
    mockInvoke({
      "secure-signin": async () => ({
        data: { ok: false, code: "INVALID_CREDENTIALS", message: "Invalid login credentials" },
        error: null,
      }),
    });

    const { result } = renderHook(() => useAuth(), {
      wrapper: createWrapper(),
    });

    await act(async () => {
      const response = await result.current.signIn("wrong@example.com", "wrong");
      expect(response.error?.message).toBe("Invalid login credentials");
    });

    // Session must not be installed on a failed sign in.
    expect(supabase.auth.setSession).not.toHaveBeenCalled();
  });

  it("signUp llama a la edge function register-user, no a GoTrue", async () => {
    // GoTrue crea la cuenta Y manda la confirmacion en el mismo paso, asi que mientras el alta
    // salga del navegador el correo lo despacha el servicio integrado de Supabase, con su techo
    // de 2 por hora.
    vi.mocked(supabase.functions.invoke).mockResolvedValue({
      data: { ok: true, emailConfirmationRequired: true },
      error: null,
    } as any);

    const { result } = renderHook(() => useAuth(), { wrapper: createWrapper() });

    await act(async () => {
      const response = await result.current.signUp(
        "new@example.com",
        "password123",
        "John",
        "Doe"
      );
      expect(response.error).toBe(null);
      expect(response.emailConfirmationRequired).toBe(true);
    });

    expect(supabase.functions.invoke).toHaveBeenCalledWith(
      "register-user",
      expect.objectContaining({
        body: expect.objectContaining({
          email: "new@example.com",
          password: "password123",
          firstName: "John",
          lastName: "Doe",
        }),
      })
    );
    expect(supabase.auth.signUp).not.toHaveBeenCalled();
  });

  it("signUp devuelve el codigo de validacion del servidor", async () => {
    // En producción un 400 llega como FunctionsHttpError; el código queda en el cuerpo de
    // `context`, no en `data`.
    vi.mocked(supabase.functions.invoke).mockResolvedValue({
      data: null,
      error: {
        name: "FunctionsHttpError",
        context: {
          json: async () => ({ ok: false, code: "INVALID_DOMAIN" }),
        },
      },
    } as any);

    const { result } = renderHook(() => useAuth(), { wrapper: createWrapper() });

    await act(async () => {
      const response = await result.current.signUp("fuera@gmail.com", "password123", "John", "Doe");
      expect(response.error?.message).toBe("INVALID_DOMAIN");
    });
  });

  it("signUp no delata que el correo ya tiene cuenta", async () => {
    // La funcion responde igual que en un alta nueva: distinguirlos convertiria el registro en
    // un detector de usuarios. El aviso viaja por correo.
    vi.mocked(supabase.functions.invoke).mockResolvedValue({
      data: { ok: true, emailConfirmationRequired: true },
      error: null,
    } as any);

    const { result } = renderHook(() => useAuth(), { wrapper: createWrapper() });

    await act(async () => {
      const response = await result.current.signUp(
        "ya.existe@ruizmier.com",
        "password123",
        "John",
        "Doe"
      );
      expect(response.error).toBe(null);
      expect(response.emailConfirmationRequired).toBe(true);
    });
  });

  it("signOut limpia la sesion local cuando el cierre global falla", async () => {
    // La sesion del servidor ya no existe (la revoco un cambio de contrasena, o vencio). Sin
    // este respaldo el usuario queda encerrado: el boton no hace nada y sigue adentro.
    vi.mocked(supabase.auth.signOut)
      .mockResolvedValueOnce({ error: new Error("Session from session_id claim in JWT does not exist") as any })
      .mockResolvedValueOnce({ error: null });

    const { result } = renderHook(() => useAuth(), { wrapper: createWrapper() });

    await act(async () => {
      await result.current.signOut();
    });

    expect(supabase.auth.signOut).toHaveBeenCalledTimes(2);
    expect(supabase.auth.signOut).toHaveBeenLastCalledWith({ scope: "local" });
  });

  it("signOut calls supabase signOut", async () => {
    vi.mocked(supabase.auth.signOut).mockResolvedValue({ error: null });

    const { result } = renderHook(() => useAuth(), {
      wrapper: createWrapper(),
    });

    await act(async () => {
      await result.current.signOut();
    });

    expect(supabase.auth.signOut).toHaveBeenCalled();
  });

  it("updatePassword calls supabase updateUser", async () => {
    vi.mocked(supabase.auth.updateUser).mockResolvedValue({
      data: { user: null },
      error: null,
    });

    const { result } = renderHook(() => useAuth(), {
      wrapper: createWrapper(),
    });

    await act(async () => {
      const response = await result.current.updatePassword("newPassword123");
      expect(response.error).toBe(null);
    });

    expect(supabase.auth.updateUser).toHaveBeenCalledWith({
      password: "newPassword123",
    });
  });

  it("updatePassword returns error on failure", async () => {
    const mockError = new Error("Password too weak");
    vi.mocked(supabase.auth.updateUser).mockResolvedValue({
      data: { user: null },
      error: mockError as any,
    });

    const { result } = renderHook(() => useAuth(), {
      wrapper: createWrapper(),
    });

    await act(async () => {
      const response = await result.current.updatePassword("weak");
      expect(response.error).toBeTruthy();
    });
  });

  it("updatePassword clears the lockout state on success (BUG 0514-115)", async () => {
    // Pass a non-normalized email on the mocked user to also prove
    // the email is lower-cased + trimmed before reaching the RPC.
    vi.mocked(supabase.auth.updateUser).mockResolvedValue({
      data: { user: { id: "user-123", email: " User@Example.COM " } as any },
      error: null,
    });

    const { result } = renderHook(() => useAuth(), {
      wrapper: createWrapper(),
    });

    await act(async () => {
      const response = await result.current.updatePassword("newPassword123");
      expect(response.error).toBe(null);
    });

    // After a successful password reset, the residual lockout row must be
    // cleared so the user can sign in immediately with the new password.
    // reset_login_attempts is still client-callable for authenticated users
    // (its jwt-email guard prevents abuse).
    expect(supabase.rpc).toHaveBeenCalledWith("reset_login_attempts", {
      p_email: "user@example.com",
    });
  });

  it("updatePassword does NOT clear lockout when the update itself failed (BUG 0514-115)", async () => {
    const mockError = new Error("Password too weak");
    vi.mocked(supabase.auth.updateUser).mockResolvedValue({
      data: { user: null },
      error: mockError as any,
    });

    const { result } = renderHook(() => useAuth(), {
      wrapper: createWrapper(),
    });

    await act(async () => {
      const response = await result.current.updatePassword("weak");
      expect(response.error).toBeTruthy();
    });

    expect(supabase.rpc).not.toHaveBeenCalledWith(
      "reset_login_attempts",
      expect.anything()
    );
  });

  it("resetPasswordForEmail llama a la edge function, no a GoTrue", async () => {
    // El correo sale por Microsoft Graph. Si esto volviera a llamar a
    // supabase.auth.resetPasswordForEmail, el flujo quedaria otra vez atado al limite de 2
    // correos por hora del servicio integrado de Supabase.
    vi.mocked(supabase.functions.invoke).mockResolvedValue({
      data: { ok: true },
      error: null,
    } as any);

    const { result } = renderHook(() => useAuth(), {
      wrapper: createWrapper(),
    });

    await act(async () => {
      const response = await result.current.resetPasswordForEmail("test@example.com");
      expect(response.error).toBe(null);
    });

    expect(supabase.functions.invoke).toHaveBeenCalledWith(
      "request-password-reset",
      expect.objectContaining({
        body: expect.objectContaining({
          email: "test@example.com",
          redirectTo: expect.stringContaining("/reset-password"),
        }),
      })
    );
    expect(supabase.auth.resetPasswordForEmail).not.toHaveBeenCalled();
  });

  it("resetPasswordForEmail returns error on failure", async () => {
    const mockError = new Error("Function not reachable");
    vi.mocked(supabase.functions.invoke).mockResolvedValue({
      data: null,
      error: mockError as any,
    } as any);

    const { result } = renderHook(() => useAuth(), {
      wrapper: createWrapper(),
    });

    await act(async () => {
      const response = await result.current.resetPasswordForEmail("test@example.com");
      expect(response.error).toBeTruthy();
    });
  });
});

describe("signIn account lockout (BUG 0514-115)", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    vi.mocked(supabase.auth.getSession).mockResolvedValue({
      data: { session: null },
      error: null,
    });

    vi.mocked(supabase.auth.onAuthStateChange).mockReturnValue({
      data: {
        subscription: {
          id: "test",
          callback: vi.fn(),
          unsubscribe: vi.fn(),
        },
      },
    });

    vi.mocked(supabase.auth.setSession).mockResolvedValue({
      data: {
        session: { access_token: "token", refresh_token: "refresh" } as any,
        user: { id: "user-123" } as any,
      },
      error: null,
    });

    vi.mocked(supabase.rpc).mockResolvedValue({ data: null, error: null } as any);
  });

  it("AL-1: edge function pre-check surfaces ACCOUNT_LOCKED before any session is installed", async () => {
    mockInvoke({
      "secure-signin": async () => ({
        data: { ok: false, code: "ACCOUNT_LOCKED", remaining_seconds: 600 },
        error: null,
      }),
    });

    const { result } = renderHook(() => useAuth(), { wrapper: createWrapper() });

    await act(async () => {
      const response = await result.current.signIn("locked@example.com", "pw");
      expect(response.error?.message).toBe("ACCOUNT_LOCKED:600");
    });

    expect(supabase.auth.setSession).not.toHaveBeenCalled();
  });

  it("AL-2: credential failure that trips the counter is reported as ACCOUNT_LOCKED", async () => {
    // The edge function decides whether the failure tripped the counter and
    // collapses both signals (pre-check locked, fail-trip locked) into the
    // same ACCOUNT_LOCKED response. The client just relays the duration.
    mockInvoke({
      "secure-signin": async () => ({
        data: { ok: false, code: "ACCOUNT_LOCKED", remaining_seconds: 900 },
        error: null,
      }),
    });

    const { result } = renderHook(() => useAuth(), { wrapper: createWrapper() });

    await act(async () => {
      const response = await result.current.signIn("user@example.com", "wrong");
      expect(response.error?.message).toBe("ACCOUNT_LOCKED:900");
    });

    expect(supabase.auth.setSession).not.toHaveBeenCalled();
  });

  it("AL-3: credential failure below the threshold returns INVALID_CREDENTIALS", async () => {
    mockInvoke({
      "secure-signin": async () => ({
        data: { ok: false, code: "INVALID_CREDENTIALS", message: "Invalid login credentials" },
        error: null,
      }),
    });

    const { result } = renderHook(() => useAuth(), { wrapper: createWrapper() });

    await act(async () => {
      const response = await result.current.signIn("user@example.com", "wrong");
      expect(response.error?.message).toBe("Invalid login credentials");
    });
  });

  it("AL-4 (0625-146): remaining_attempts in response encodes as INVALID_CREDENTIALS:<n>", async () => {
    mockInvoke({
      "secure-signin": async () => ({
        data: {
          ok: false,
          code: "INVALID_CREDENTIALS",
          message: "Invalid login credentials",
          remaining_attempts: 3,
        },
        error: null,
      }),
    });

    const { result } = renderHook(() => useAuth(), { wrapper: createWrapper() });

    await act(async () => {
      const response = await result.current.signIn("user@example.com", "wrong");
      expect(response.error?.message).toBe("INVALID_CREDENTIALS:3");
    });

    // Session must not be installed when credentials are invalid.
    expect(supabase.auth.setSession).not.toHaveBeenCalled();
  });
});

// Fase 7 (plan v2 §A.3, "Tests to Update"): re-arm wiring inside the existing
// onAuthStateChange callback, plus a regression pin that signIn/signOut/
// lockout/setSession/staff+role lookups and the absence of any cache
// clearing in signOut are all byte-identical to before this phase.
describe("useAuth — session recovery re-arm (Fase 7, plan v2 §A.3)", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    vi.mocked(supabase.auth.getSession).mockResolvedValue({
      data: { session: null },
      error: null,
    });
    vi.mocked(supabase.auth.setSession).mockResolvedValue({
      data: {
        session: { access_token: "token", refresh_token: "refresh" } as any,
        user: { id: "user-123" } as any,
      },
      error: null,
    });
    vi.mocked(supabase.rpc).mockResolvedValue({ data: null, error: null } as any);
  });

  function captureAuthStateCallback() {
    let captured: ((event: string, session: unknown) => void) | undefined;
    vi.mocked(supabase.auth.onAuthStateChange).mockImplementation((callback) => {
      captured = callback as (event: string, session: unknown) => void;
      return {
        data: { subscription: { id: "test", callback, unsubscribe: vi.fn() } },
      };
    });
    renderHook(() => useAuth(), { wrapper: createWrapper() });
    return () => captured!;
  }

  const rearmCases: Array<[string, unknown, boolean]> = [
    ["SIGNED_IN", { user: { id: "u1" } }, true],
    ["TOKEN_REFRESHED", { user: { id: "u1" } }, true],
    ["INITIAL_SESSION", { user: { id: "u1" } }, true],
    ["SIGNED_OUT", null, false],
    ["INITIAL_SESSION", null, false],
  ];

  for (const [event, session, shouldRearm] of rearmCases) {
    it(`${event} with session=${session ? "present" : "null"} ${shouldRearm ? "re-arms" : "does not re-arm"}`, () => {
      const getCallback = captureAuthStateCallback();
      act(() => {
        getCallback()(event, session);
      });
      if (shouldRearm) {
        expect(rearmSessionRecovery).toHaveBeenCalled();
      } else {
        expect(rearmSessionRecovery).not.toHaveBeenCalled();
      }
    });
  }

  it("regression: signIn still invokes secure-signin and installs the session via setSession", async () => {
    vi.mocked(supabase.functions.invoke).mockImplementation((name: string) => {
      if (name === "secure-signin") {
        return Promise.resolve({
          data: { ok: true, session: { access_token: "token", refresh_token: "refresh" } },
          error: null,
        }) as any;
      }
      return Promise.resolve({ data: null, error: null }) as any;
    });

    const { result } = renderHook(() => useAuth(), { wrapper: createWrapper() });
    await act(async () => {
      const response = await result.current.signIn("user@example.com", "password123");
      expect(response.error).toBe(null);
    });

    expect(supabase.functions.invoke).toHaveBeenCalledWith("secure-signin", expect.any(Object));
    expect(supabase.auth.setSession).toHaveBeenCalledWith({
      access_token: "token",
      refresh_token: "refresh",
    });
  });

  it("regression: signOut still calls supabase.auth.signOut() and does nothing else (no cache clearing here)", async () => {
    vi.mocked(supabase.auth.signOut).mockResolvedValue({ error: null });

    const { result } = renderHook(() => useAuth(), { wrapper: createWrapper() });
    await act(async () => {
      await result.current.signOut();
    });

    expect(supabase.auth.signOut).toHaveBeenCalledTimes(1);
    expect(supabase.auth.signOut).toHaveBeenCalledWith();
  });

  it("regression: updatePassword still clears lockout via reset_login_attempts on success", async () => {
    vi.mocked(supabase.auth.updateUser).mockResolvedValue({
      data: { user: { id: "user-123", email: "user@example.com" } as any },
      error: null,
    });

    const { result } = renderHook(() => useAuth(), { wrapper: createWrapper() });
    await act(async () => {
      await result.current.updatePassword("newPassword123");
    });

    expect(supabase.rpc).toHaveBeenCalledWith("reset_login_attempts", {
      p_email: "user@example.com",
    });
  });

  it("signInWithMicrosoft: provider azure, vuelve a /auth y siempre pide elegir cuenta", async () => {
    vi.mocked(supabase.auth.signInWithOAuth).mockResolvedValue({ data: { provider: "azure", url: "x" }, error: null } as never);
    const { result } = renderHook(() => useAuth(), { wrapper: createWrapper() });

    await act(async () => {
      const response = await result.current.signInWithMicrosoft();
      expect(response.error).toBe(null);
    });

    expect(supabase.auth.signInWithOAuth).toHaveBeenCalledWith({
      provider: "azure",
      options: {
        scopes: "openid email profile offline_access User.Read",
        redirectTo: `${window.location.origin}/auth`,
        queryParams: { prompt: "select_account" },
      },
    });
  });

  it("sesión de Microsoft (con provider_token): pide la foto una sola vez por token", async () => {
    vi.useFakeTimers();
    try {
      const getCallback = captureAuthStateCallback();
      const session = { user: { id: "u1" }, provider_token: "graph-token" };
      act(() => {
        getCallback()("SIGNED_IN", session);
        getCallback()("INITIAL_SESSION", session);
      });
      await act(async () => {
        vi.runAllTimers();
      });
      expect(cacheMicrosoftPhoto).toHaveBeenCalledTimes(1);
      expect(cacheMicrosoftPhoto).toHaveBeenCalledWith("u1", "graph-token", expect.any(Function));
    } finally {
      vi.useRealTimers();
    }
  });

  it("sesión con contraseña (sin provider_token): no pide foto", async () => {
    vi.useFakeTimers();
    try {
      const getCallback = captureAuthStateCallback();
      act(() => {
        getCallback()("SIGNED_IN", { user: { id: "u1" } });
      });
      await act(async () => {
        vi.runAllTimers();
      });
      expect(cacheMicrosoftPhoto).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("SIGNED_OUT borra la foto guardada", () => {
    const getCallback = captureAuthStateCallback();
    act(() => {
      getCallback()("SIGNED_OUT", null);
    });
    expect(clearProfilePhotos).toHaveBeenCalledTimes(1);
  });

  it("cerrar sesión durante la descarga invalida la foto en curso", async () => {
    vi.useFakeTimers();
    try {
      const getCallback = captureAuthStateCallback();
      act(() => {
        getCallback()("SIGNED_IN", { user: { id: "u1" }, provider_token: "graph-token" });
      });
      await act(async () => {
        vi.runAllTimers();
      });
      const isCurrent = vi.mocked(cacheMicrosoftPhoto).mock.calls[0][2] as () => boolean;
      expect(isCurrent()).toBe(true);

      act(() => {
        getCallback()("SIGNED_OUT", null);
      });
      expect(isCurrent()).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
