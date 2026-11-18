import { afterEach, describe, expect, it, vi } from "vitest";
import { edgeRegionOption } from "../edgeRegion";

describe("edgeRegionOption", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("no fuerza ninguna región si la variable no está definida", () => {
    vi.stubEnv("VITE_EDGE_REGION", "");
    expect(edgeRegionOption()).toEqual({});
  });

  it("trata 'any' como sin región", () => {
    vi.stubEnv("VITE_EDGE_REGION", "any");
    expect(edgeRegionOption()).toEqual({});
  });

  it("devuelve la región configurada", () => {
    vi.stubEnv("VITE_EDGE_REGION", "us-west-2");
    expect(edgeRegionOption()).toEqual({ region: "us-west-2" });
  });

  it("tolera espacios alrededor del valor", () => {
    vi.stubEnv("VITE_EDGE_REGION", "  us-west-2 ");
    expect(edgeRegionOption()).toEqual({ region: "us-west-2" });
  });

  it("ignora un valor inválido en vez de romper el login", () => {
    vi.stubEnv("VITE_EDGE_REGION", "marte-1");
    expect(edgeRegionOption()).toEqual({});
  });
});
