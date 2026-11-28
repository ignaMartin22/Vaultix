import { describe, expect, it } from "vitest";

import {
  claimCopy,
  claimStage,
  ORDER_STATUS_DISPLAY,
  statusColorVar,
  statusDisplay,
  statusFromIndex,
  type ClaimStage,
} from "./order-status";
import { ORDER_STATUSES } from "./vaultix/contract";

describe("order status display", () => {
  it("matches the table of 03 §3", () => {
    expect(ORDER_STATUS_DISPLAY).toEqual({
      Created: { label: "Creado", color: "steel" },
      Paid: { label: "En bóveda", color: "ultra-violet" },
      Shipped: { label: "Enviado", color: "ion-blue" },
      Disputed: { label: "En disputa", color: "plasma" },
      Released: { label: "Liberado", color: "released" },
      Refunded: { label: "Reembolsado", color: "steel" },
      Resolved: { label: "Resuelto", color: "steel" },
    });
  });

  it("covers every on-chain status", () => {
    for (const status of ORDER_STATUSES) {
      expect(statusDisplay(status).label).toBeTruthy();
    }
  });

  it("returns a CSS variable, not a hex", () => {
    expect(statusColorVar("Disputed")).toBe("var(--plasma)");
  });

  it("maps the enum discriminant like the Rust enum", () => {
    expect(statusFromIndex(0)).toBe("Created");
    expect(statusFromIndex(3)).toBe("Disputed");
    expect(statusFromIndex(6)).toBe("Resolved");
    expect(() => statusFromIndex(7)).toThrow(RangeError);
  });
});

describe("claimStage (07 §3.2)", () => {
  const legacy = { deliveredAt: 0n, deliveryWindowSecs: 0n };
  const awaiting = { deliveredAt: 0n, deliveryWindowSecs: 259_200n };
  const delivered = { deliveredAt: 1_000n, deliveryWindowSecs: 259_200n };

  it("keeps the dispatch-only copy for orders without a delivery window (devnet before 07)", () => {
    expect(claimStage(legacy, "physical")).toBe("legacy");
    expect(claimStage(legacy, "cs2")).toBe("legacy");
  });

  it("waits for the carrier or for Steam until the delivery is registered", () => {
    expect(claimStage(awaiting, "physical")).toBe("awaitingCarrier");
    expect(claimStage(awaiting, "cs2")).toBe("awaitingSteam");
  });

  it("runs from the registered delivery once there is one", () => {
    expect(claimStage(delivered, "physical")).toBe("delivered");
    expect(claimStage(delivered, "cs2")).toBe("protected");
  });
});

describe("claimCopy (07 §5)", () => {
  const input = { deadline: "viernes 14/11, 06:00", deliveredOn: "11/11", window: "3 días" };
  const stages: ClaimStage[] = ["legacy", "awaitingCarrier", "awaitingSteam", "delivered", "protected"];

  it("tells the buyer when the claim window closes", () => {
    expect(claimCopy("awaitingCarrier", "buyer", input)).toEqual({
      line: "Si el correo no informa la entrega, el plazo para reclamar vence el viernes 14/11, 06:00.",
      detail: "Si la informa, tenés 3 días desde la entrega.",
    });
    expect(claimCopy("delivered", "buyer", input).line).toBe(
      "Registramos la entrega el 11/11. Tenés hasta el viernes 14/11, 06:00 para reclamar.",
    );
    expect(claimCopy("protected", "buyer", input).line).toBe("En protección hasta el viernes 14/11, 06:00.");
  });

  it("tells the seller when they get paid", () => {
    expect(claimCopy("awaitingCarrier", "seller", input)).toEqual({
      line: "Si el correo no informa la entrega, cobrás el viernes 14/11, 06:00.",
      detail: "Si la informa, cobrás a los 3 días de la entrega, o antes si el comprador confirma.",
    });
    expect(claimCopy("delivered", "seller", input).line).toBe(
      "Registramos la entrega el 11/11. Cobrás el viernes 14/11, 06:00, o antes si el comprador confirma.",
    );
    expect(claimCopy("protected", "seller", input).line).toBe("Cobrás el viernes 14/11, 06:00.");
  });

  it("never promises the seller an earlier date while the delivery can still move it", () => {
    // A delivery reported late in the backup window pushes the deadline past it (07 §3.2):
    // "o antes si se informa la entrega" would be false then.
    for (const role of ["seller", "buyer"] as const) {
      expect(claimCopy("awaitingCarrier", role, input).line).not.toMatch(/antes si se informa/);
    }
  });

  it("only mentions the delivery window where one exists", () => {
    for (const role of ["seller", "buyer"] as const) {
      const copy = claimCopy("legacy", role, input);
      expect(copy.detail).toBeNull();
      expect(copy.line).not.toMatch(/entrega|3 días/);
    }
  });

  it("covers every stage for both roles", () => {
    for (const stage of stages) {
      for (const role of ["seller", "buyer"] as const) {
        expect(claimCopy(stage, role, input).line).toContain(input.deadline);
      }
    }
  });
});
