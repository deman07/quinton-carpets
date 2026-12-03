import { describe, it, expect, beforeAll } from "vitest";
import { generateKeyPair, exportJWK, SignJWT, createLocalJWKSet, type JWK } from "jose";
import { accessEmail, normaliseEmail, usernameFor, EMAIL_RE } from "../src/lib/server/auth.ts";

const TEAM = "quinton.cloudflareaccess.com";
const AUD = "aud-123";
let keys: ReturnType<typeof createLocalJWKSet>;
let priv: CryptoKey;
let otherPriv: CryptoKey;

beforeAll(async () => {
  const kp = await generateKeyPair("RS256");
  priv = kp.privateKey;
  const jwk: JWK = { ...(await exportJWK(kp.publicKey)), kid: "k1", alg: "RS256" };
  keys = createLocalJWKSet({ keys: [jwk] });
  otherPriv = (await generateKeyPair("RS256")).privateKey;
});

const sign = (
  claims: Record<string, unknown>,
  opts: { key?: CryptoKey; iss?: string; aud?: string; exp?: string } = {},
) =>
  new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(opts.iss ?? `https://${TEAM}`)
    .setAudience(opts.aud ?? AUD)
    .setIssuedAt()
    .setExpirationTime(opts.exp ?? "1h")
    .sign(opts.key ?? priv);

describe("the Cloudflare Access sign-in", () => {
  it("gives the email from a genuine token, in lower case", async () => {
    expect(await accessEmail(await sign({ email: "Owner@Example.com" }), keys, TEAM, AUD)).toBe("owner@example.com");
  });

  it("refuses a token for another application or from another issuer", async () => {
    expect(await accessEmail(await sign({ email: "a@b.co" }, { aud: "other-app" }), keys, TEAM, AUD)).toBeNull();
    expect(await accessEmail(await sign({ email: "a@b.co" }, { iss: "https://evil.example" }), keys, TEAM, AUD)).toBeNull();
  });

  it("refuses a token Cloudflare did not sign", async () => {
    expect(await accessEmail(await sign({ email: "a@b.co" }, { key: otherPriv }), keys, TEAM, AUD)).toBeNull();
  });

  it("lets in a token Cloudflare has only just issued, when the clocks differ by a few seconds", async () => {
    const fresh = await new SignJWT({ email: "a@b.co" })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(`https://${TEAM}`)
      .setAudience(AUD)
      .setNotBefore("5s")
      .setIssuedAt(Math.floor(Date.now() / 1000) + 5)
      .setExpirationTime("1h")
      .sign(priv);
    expect(await accessEmail(fresh, keys, TEAM, AUD)).toBe("a@b.co");
  });

  it("refuses expired tokens, garbage, and tokens with no email", async () => {
    expect(await accessEmail(await sign({ email: "a@b.co" }, { exp: "-1m" }), keys, TEAM, AUD)).toBeNull();
    expect(await accessEmail("not.a.jwt", keys, TEAM, AUD)).toBeNull();
    expect(await accessEmail(await sign({}), keys, TEAM, AUD)).toBeNull();
  });
});

describe("staff emails", () => {
  it("are compared in lower case, without spaces", () => {
    expect(normaliseEmail("  Sam@Shop.CO.uk ")).toBe("sam@shop.co.uk");
  });

  it("must look like an email", () => {
    expect(EMAIL_RE.test("sam@shop.co.uk")).toBe(true);
    expect(EMAIL_RE.test("sam@shop")).toBe(false);
    expect(EMAIL_RE.test("sam shop@x.com")).toBe(false);
  });

  it("give a tidy internal username", () => {
    expect(usernameFor("Farjam.Kiyani@icloud.com")).toBe("farjam.kiyani");
    expect(usernameFor("a+b@x.com")).toBe("ab");
    expect(usernameFor("é@x.com")).toMatch(/^staff/);
  });
});
