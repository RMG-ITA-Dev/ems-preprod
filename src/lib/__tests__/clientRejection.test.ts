// Rechazo de clientes (docs/plan-rechazo-cliente-consolidado.md): cómo se leen los errores de reject_client.
import { describe, it, expect } from "vitest";
import { clientRejectionCode, clientRejectionErrorKey } from "@/lib/clientRejection";

describe("clientRejectionCode", () => {
  it("lee el código al inicio del mensaje del servidor", () => {
    expect(clientRejectionCode("CLIENT_NOT_PENDING: solo se puede rechazar un cliente pendiente")).toBe("CLIENT_NOT_PENDING");
    expect(clientRejectionCode("CLIENT_REJECTION_REASON_TOO_LONG: x")).toBe("CLIENT_REJECTION_REASON_TOO_LONG");
    expect(clientRejectionCode("CLIENT_ACTIVATION_FORBIDDEN: x")).toBe("CLIENT_ACTIVATION_FORBIDDEN");
  });

  it("cualquier otro error no tiene código", () => {
    expect(clientRejectionCode("network error")).toBeNull();
    expect(clientRejectionCode(undefined)).toBeNull();
    expect(clientRejectionCode("algo CLIENT_NOT_PENDING: en medio")).toBeNull();
  });
});

describe("clientRejectionErrorKey", () => {
  it("código conocido o genérico", () => {
    expect(clientRejectionErrorKey("CLIENT_REJECTION_REASON_REQUIRED: x")).toBe(
      "client.reject.errors.CLIENT_REJECTION_REASON_REQUIRED",
    );
    expect(clientRejectionErrorKey("boom")).toBe("client.reject.errors.generic");
  });
});
