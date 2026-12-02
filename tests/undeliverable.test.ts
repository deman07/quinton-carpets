import { describe, it, expect } from "vitest";
import { undeliverable } from "../src/lib/server/email.ts";

describe("test addresses are never emailed", () => {
  it("catches the reserved example and test domains", () => {
    for (const to of ["diary@example.com", "a@EXAMPLE.org", "b@mail.example.net", "c@shop.test", "d@x.invalid", "e@localhost"]) {
      expect(undeliverable(to), to).toBe(true);
    }
  });

  it("lets real addresses through", () => {
    for (const to of ["someone@gmail.com", "shop@quintoncarpets.com", "x@examples.com", "y@myexample.com", "z@test.co.uk"]) {
      expect(undeliverable(to), to).toBe(false);
    }
  });
});
