/**
 * Passkeys in Playwright: route the page's navigator.credentials.create()/get() to a Humanless identity, which acts as
 * the authenticator (it holds the private key; the key never reaches the browser or the test process).
 *
 *   const passkeys = await installPasskeys(page, { humanless, identityId: inbox.id });
 *   await page.goto("https://localhost:3000/signup");
 *   await page.click("text=Create a passkey");     // the site's own JS calls navigator.credentials.create()
 *   await page.click("text=Sign in with a passkey"); // ... and navigator.credentials.get()
 *
 * How: an init script (added before any page script runs, in every frame) replaces navigator.credentials.create/get
 * for publicKey requests and forwards the options to a Playwright binding. The binding runs in the test process, takes
 * the frame's origin from Playwright (never from the page, so a page can't claim another site's origin), and calls the
 * Humanless API. The response is rebuilt in the page as a PublicKeyCredential (rawId, response.clientDataJSON,
 * attestationObject/getAuthenticatorData()/getPublicKey()/getTransports(), signature, userHandle, toJSON(),
 * getClientExtensionResults()). Errors become the DOMException a browser would throw (SecurityError,
 * NotAllowedError, InvalidStateError, NotSupportedError).
 *
 * Why not the CDP WebAuthn virtual authenticator (WebAuthn.addVirtualAuthenticator): it keeps the private keys inside
 * the browser (WebAuthn.addCredential needs the private key), so they would have to leave Humanless; it only exists in
 * Chromium; and it can't call out to a remote signer. The init-script bridge works in Chromium, Firefox and WebKit.
 *
 * For your own apps, or apps you have permission to test.
 */
import type { BrowserContext, Page } from "@playwright/test";
import { HumanlessError, type Humanless } from "humanless";

/** Name of the binding the init script calls. */
export const PASSKEY_BINDING = "__humanlessWebAuthn";

export interface InstallPasskeysOptions {
  humanless: Humanless;
  /** The identity whose passkeys sign. */
  identityId: string;
  /**
   * Answer conditional-mediation requests (passkey autofill, `mediation: "conditional"`) right away with the identity's
   * passkey, as if the user picked it from the autofill list. Default false: such requests stay pending until the page
   * aborts them, like a user who never opens autofill, and PublicKeyCredential.isConditionalMediationAvailable() is false.
   */
  autofill?: boolean;
  /** Pick this passkey (credential_id) when the identity has several for a site and the site lists none. */
  credentialId?: string;
}

export interface PasskeyCeremony {
  kind: "create" | "get";
  origin: string;
  ok: boolean;
  passkey_id?: string;
  credential_id?: string;
  rp_id?: string;
  sign_count?: number;
  /** DOMException name the page got, when it failed. */
  error?: string;
  message?: string;
}

export interface PasskeyBridge {
  readonly identityId: string;
  /** Every create()/get() the page made through the bridge, in order. */
  readonly ceremonies: PasskeyCeremony[];
  /** Points the bridge at another identity (e.g. sign in as a second user). */
  use(identityId: string, opts?: { credentialId?: string }): void;
}

interface BridgeState {
  hl: Humanless;
  identityId: string;
  credentialId?: string;
  ceremonies: PasskeyCeremony[];
}

interface BindingRequest {
  kind: "create" | "get";
  options: Record<string, unknown>;
}

type BindingReply = { ok: true; response: unknown } | { ok: false; name: string; message: string };

const installed = new WeakMap<Page | BrowserContext, BridgeState>();

function originOf(url: string): string | null {
  try {
    const o = new URL(url).origin;
    return o === "null" ? null : o;
  } catch {
    return null;
  }
}

/**
 * Installs the bridge on a page or a whole browser context (every page opened in it). Call it before the page loads
 * the site (before page.goto). Calling it again on the same target switches the identity.
 */
export async function installPasskeys(target: Page | BrowserContext, opts: InstallPasskeysOptions): Promise<PasskeyBridge> {
  const existing = installed.get(target);
  if (existing) {
    existing.hl = opts.humanless;
    existing.identityId = opts.identityId;
    existing.credentialId = opts.credentialId;
    return bridgeOf(existing);
  }
  const state: BridgeState = { hl: opts.humanless, identityId: opts.identityId, credentialId: opts.credentialId, ceremonies: [] };
  installed.set(target, state);

  await target.exposeBinding(PASSKEY_BINDING, async (source, req: BindingRequest): Promise<BindingReply> => {
    const fail = (name: string, message: string, origin = ""): BindingReply => {
      state.ceremonies.push({ kind: req?.kind, origin, ok: false, error: name, message });
      return { ok: false, name, message };
    };
    if (!req || (req.kind !== "create" && req.kind !== "get") || !req.options || typeof req.options !== "object") {
      return fail("TypeError", "Invalid WebAuthn request");
    }
    // The origin comes from Playwright's view of the frame, never from the page.
    const origin = originOf(source.frame.url());
    if (!origin) return fail("NotAllowedError", "WebAuthn needs a web origin (this frame is about:blank, data: or file:)");
    const top = source.page ? originOf(source.page.mainFrame().url()) : origin;
    if (source.page && source.frame !== source.page.mainFrame() && top !== origin) {
      return fail("NotAllowedError", "Humanless passkeys are not available in cross-origin iframes", origin);
    }
    try {
      if (req.kind === "create") {
        const r = await state.hl.registerPasskey(state.identityId, req.options, origin);
        state.ceremonies.push({ kind: "create", origin, ok: true, passkey_id: r.passkey_id, credential_id: r.credential_id, rp_id: r.rp_id, sign_count: 0 });
        return { ok: true, response: r.response };
      }
      const r = await state.hl.assertPasskey(state.identityId, req.options, origin, { credentialId: state.credentialId });
      state.ceremonies.push({ kind: "get", origin, ok: true, passkey_id: r.passkey_id, credential_id: r.credential_id, rp_id: r.rp_id, sign_count: r.sign_count });
      return { ok: true, response: r.response };
    } catch (err) {
      if (err instanceof HumanlessError) {
        const dom = typeof err.details?.dom_exception === "string" ? err.details.dom_exception : "NotAllowedError";
        return fail(dom, err.message, origin);
      }
      return fail("NotAllowedError", (err as Error).message, origin);
    }
  });
  await target.addInitScript({ content: passkeyInitScript({ autofill: !!opts.autofill }) });
  return bridgeOf(state);
}

function bridgeOf(state: BridgeState): PasskeyBridge {
  return {
    get identityId() {
      return state.identityId;
    },
    ceremonies: state.ceremonies,
    use(identityId, o = {}) {
      state.identityId = identityId;
      state.credentialId = o.credentialId;
    },
  };
}

/**
 * The init script, as source. Exported for other runners (e.g. Python Playwright: expose a binding named
 * PASSKEY_BINDING that calls the Humanless API, then add this script).
 */
export function passkeyInitScript(cfg: { autofill?: boolean } = {}): string {
  return `(${shim.toString()})(${JSON.stringify({ binding: PASSKEY_BINDING, autofill: !!cfg.autofill })});`;
}

/* Runs in the page. Plain ES2020, no imports, no TypeScript-only runtime helpers. */
function shim(cfg: { binding: string; autofill: boolean }) {
  const w = window as unknown as Record<string, unknown> & Window;
  if (!w.isSecureContext || !navigator.credentials || w.__humanlessPasskeys) return;
  Object.defineProperty(w, "__humanlessPasskeys", { value: true });
  const Container = (w as unknown as { CredentialsContainer?: { prototype: CredentialsContainer } }).CredentialsContainer;
  const proto = Container ? Container.prototype : (navigator.credentials as CredentialsContainer);
  const nativeCreate = proto.create;
  const nativeGet = proto.get;

  const isBuf = (v: unknown): v is ArrayBuffer | ArrayBufferView => v instanceof ArrayBuffer || ArrayBuffer.isView(v);
  const toBytes = (v: ArrayBuffer | ArrayBufferView) =>
    v instanceof ArrayBuffer ? new Uint8Array(v) : new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
  const b64u = (v: ArrayBuffer | ArrayBufferView) => {
    let s = "";
    const b = toBytes(v);
    for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]!);
    return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  };
  const fromB64u = (s: string): ArrayBuffer => {
    const t = s.replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(t + "===".slice((t.length + 3) % 4));
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out.buffer;
  };
  /** BufferSource values become base64url (the WebAuthn JSON encoding); strings stay as they are. */
  const enc = (v: unknown): unknown => (isBuf(v) ? b64u(v) : v);
  const descriptors = (list: unknown) =>
    Array.isArray(list) ? list.map((d) => ({ type: d.type, id: enc(d.id), ...(d.transports ? { transports: d.transports } : {}) })) : undefined;

  function optionsJSON(kind: "create" | "get", pk: Record<string, any>) {
    const o: Record<string, unknown> = {};
    for (const k of Object.keys(pk)) {
      const v = pk[k];
      if (k === "extensions" || isBuf(v) || v === undefined) continue;
      o[k] = v;
    }
    o.challenge = enc(pk.challenge);
    if (kind === "create" && pk.user) o.user = { ...pk.user, id: enc(pk.user.id) };
    if (pk.excludeCredentials) o.excludeCredentials = descriptors(pk.excludeCredentials);
    if (pk.allowCredentials) o.allowCredentials = descriptors(pk.allowCredentials);
    if (pk.extensions && pk.extensions.credProps) o.extensions = { credProps: true };
    return o;
  }

  const define = (proto: object | undefined, props: Record<string, unknown>) => {
    const o = Object.create(proto && typeof proto === "object" ? proto : Object.prototype);
    for (const k of Object.keys(props)) Object.defineProperty(o, k, { value: props[k], enumerable: typeof props[k] !== "function" });
    return o;
  };
  const protoOf = (name: string) => {
    const C = (w as unknown as Record<string, { prototype?: object } | undefined>)[name];
    return C && C.prototype ? C.prototype : Object.prototype;
  };

  function credential(kind: "create" | "get", json: any) {
    const r = json.response;
    const clientDataJSON = fromB64u(r.clientDataJSON);
    let response: unknown;
    if (kind === "create") {
      const attestationObject = fromB64u(r.attestationObject);
      const authenticatorData = fromB64u(r.authenticatorData);
      const publicKey = fromB64u(r.publicKey);
      response = define(protoOf("AuthenticatorAttestationResponse"), {
        clientDataJSON,
        attestationObject,
        getTransports: () => r.transports.slice(),
        getAuthenticatorData: () => authenticatorData.slice(0),
        getPublicKey: () => publicKey.slice(0),
        getPublicKeyAlgorithm: () => r.publicKeyAlgorithm,
        toJSON: () => JSON.parse(JSON.stringify(r)),
      });
    } else {
      response = define(protoOf("AuthenticatorAssertionResponse"), {
        clientDataJSON,
        authenticatorData: fromB64u(r.authenticatorData),
        signature: fromB64u(r.signature),
        userHandle: r.userHandle ? fromB64u(r.userHandle) : null,
        toJSON: () => JSON.parse(JSON.stringify(r)),
      });
    }
    return define(protoOf("PublicKeyCredential"), {
      id: json.id,
      rawId: fromB64u(json.rawId),
      type: "public-key",
      response,
      authenticatorAttachment: json.authenticatorAttachment,
      getClientExtensionResults: () => JSON.parse(JSON.stringify(json.clientExtensionResults || {})),
      toJSON: () => JSON.parse(JSON.stringify(json)),
    });
  }

  const abortError = (signal: AbortSignal) =>
    signal.reason !== undefined ? signal.reason : new DOMException("The operation was aborted.", "AbortError");

  async function ceremony(kind: "create" | "get", options: any) {
    const signal: AbortSignal | undefined = options.signal;
    if (signal && signal.aborted) throw abortError(signal);
    const aborted = new Promise<never>((_, reject) => {
      if (signal) signal.addEventListener("abort", () => reject(abortError(signal)), { once: true });
    });
    if (kind === "get" && options.mediation === "conditional" && !cfg.autofill) return aborted; // like a user who never picks
    const call = w[cfg.binding] as ((req: unknown) => Promise<any>) | undefined;
    if (typeof call !== "function") throw new DOMException("Humanless passkey bridge is not connected", "NotAllowedError");
    const reply = await Promise.race([call({ kind, options: optionsJSON(kind, options.publicKey) }), aborted]);
    if (!reply || !reply.ok) {
      const name = reply ? reply.name : "NotAllowedError";
      const message = reply ? reply.message : "The operation failed";
      throw name === "TypeError" ? new TypeError(message) : new DOMException(message, name);
    }
    return credential(kind, reply.response);
  }

  Object.defineProperty(proto, "create", {
    configurable: true,
    writable: true,
    value: function create(this: CredentialsContainer, options?: any) {
      if (!options || !options.publicKey) return nativeCreate.call(this, options);
      return ceremony("create", options);
    },
  });
  Object.defineProperty(proto, "get", {
    configurable: true,
    writable: true,
    value: function get(this: CredentialsContainer, options?: any) {
      if (!options || !options.publicKey) return nativeGet.call(this, options);
      return ceremony("get", options);
    },
  });

  const PKC = (w as unknown as Record<string, any>).PublicKeyCredential;
  if (PKC) {
    const stat = (name: string, value: unknown) => Object.defineProperty(PKC, name, { configurable: true, writable: true, value });
    stat("isUserVerifyingPlatformAuthenticatorAvailable", () => Promise.resolve(true));
    stat("isConditionalMediationAvailable", () => Promise.resolve(cfg.autofill));
    stat("getClientCapabilities", () =>
      Promise.resolve({
        conditionalCreate: false,
        conditionalGet: cfg.autofill,
        "extension:credProps": true,
        hybridTransport: false,
        passkeyPlatformAuthenticator: true,
        relatedOrigins: false,
        signalAllAcceptedCredentials: false,
        signalCurrentUserDetails: false,
        signalUnknownCredential: false,
        userVerifyingPlatformAuthenticator: true,
      }),
    );
    for (const s of ["signalUnknownCredential", "signalAllAcceptedCredentials", "signalCurrentUserDetails"]) stat(s, () => Promise.resolve());
  }
}
