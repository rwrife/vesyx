import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UnkernelBackend } from "../src/backend/unkernel.js";
import { parseCliArgs } from "../src/cli.js";
import { InstanceConsole } from "../src/instances/console.js";
import { MIN_REDACTED_SECRET_LENGTH, SecretRedactor } from "../src/utils/redact.js";
import { parseSecretFile } from "../src/utils/secret-file.js";

const SECRET = "s3cr3t-T0KEN-value";
const stream = (r: SecretRedactor, chunks: string[]) =>
  Buffer.concat([...chunks.map((c) => r.push(Buffer.from(c))), r.flush()]).toString();

describe("secret redaction", () => {
  it("redacts a secret split at every possible chunk boundary", () => {
    const text = `before ${SECRET} middle ${SECRET}after`;
    for (let cut = 0; cut <= text.length; cut++) {
      for (let cut2 = cut; cut2 <= text.length; cut2 += 5) {
        const r = new SecretRedactor([{ name: "API_TOKEN", value: SECRET }]);
        const out = stream(r, [text.slice(0, cut), text.slice(cut, cut2), text.slice(cut2)]);
        expect(out).toBe("before [REDACTED:API_TOKEN] middle [REDACTED:API_TOKEN]after");
      }
    }
  });

  it("prefers the longest overlapping secret and leaves near-misses alone", () => {
    const r = new SecretRedactor([
      { name: "SHORT", value: "abcd" },
      { name: "LONG", value: "abcdefgh" },
    ]);
    expect(stream(r, ["xx abcdefgh ab", "cdX abcdefg"])).toBe("xx [REDACTED:LONG] [REDACTED:SHORT]X [REDACTED:SHORT]efg");
  });

  it("passes output through unchanged without secrets and ignores very short values", () => {
    expect(new SecretRedactor([]).active).toBe(false);
    const short = new SecretRedactor([{ name: "PIN", value: "1".repeat(MIN_REDACTED_SECRET_LENGTH - 1) }]);
    expect(short.active).toBe(false);
    expect(stream(short, ["111 one"])).toBe("111 one");
    expect(new SecretRedactor([]).redactAll(Buffer.from("plain"))).toEqual(Buffer.from("plain"));
  });

  it("keeps secrets out of the background console replay", async () => {
    const encoder = new TextEncoder();
    const console = new InstanceConsole(
      {
        output: new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoder.encode(`$ echo $API_TOKEN\r\n${SECRET.slice(0, 7)}`));
            controller.enqueue(encoder.encode(`${SECRET.slice(7)}\r\n$ `));
            controller.close();
          },
        }),
        ended: Promise.resolve({ type: "exit", code: 0 }),
        write: async () => {},
        resize: () => {},
      },
      [{ name: "API_TOKEN", value: SECRET }],
    );
    await console.ended;
    expect(console.output()).toBe("$ echo $API_TOKEN\r\n[REDACTED:API_TOKEN]\r\n$ ");
  });
});

describe("--secret", () => {
  const env = { API_TOKEN: SECRET, EMPTY: "" };

  it("forwards a named host variable and records it as a secret", () => {
    const opts = parseCliArgs(["--secret", "API_TOKEN", "--secret=API_TOKEN"], process.cwd(), env);
    expect(opts.env.API_TOKEN).toBe(SECRET);
    expect(opts.secretNames).toEqual(["API_TOKEN"]);
  });

  it("fails clearly without ever echoing a value", () => {
    const cases: Array<[string[], RegExp]> = [
      [["--secret", "MISSING"], /Secret MISSING is not set \(or is empty\)/],
      [["--secret", "EMPTY"], /Secret EMPTY is not set \(or is empty\)/],
      [["--secret", "API_TOKEN=inline-value"], /takes a host variable name, not a value.*--secret API_TOKEN/],
      [["--secret", "bad-name"], /Invalid --secret name/],
      [["--secret"], /Missing variable name/],
    ];
    for (const [args, message] of cases) {
      let error: Error | undefined;
      try { parseCliArgs(args, process.cwd(), env); } catch (err) { error = err as Error; }
      expect(error?.message).toMatch(message);
      expect(error?.message).not.toContain(SECRET);
      expect(error?.message).not.toContain("inline-value");
    }
  });
});

describe("--secret-file", () => {
  it("parses a minimal dotenv format literally", () => {
    const text = [
      "\uFEFF# comment",
      "",
      "API_TOKEN=abc#not-a-comment",
      "export DB_PASSWORD=\"value with spaces\"\r",
      "  SIGNING_KEY = 'no $expansion or \\escapes'  ",
    ].join("\n");
    expect(parseSecretFile(text, "f")).toEqual([
      { name: "API_TOKEN", value: "abc#not-a-comment" },
      { name: "DB_PASSWORD", value: "value with spaces" },
      { name: "SIGNING_KEY", value: "no $expansion or \\escapes" },
    ]);
  });

  it("rejects bad lines by file and line number without echoing content", () => {
    const cases: Array<[string, RegExp]> = [
      [`# ok\n${SECRET}`, /^f:2: expected NAME=VALUE\.$/],
      [`bad-name=${SECRET}`, /^f:1: invalid variable name\.$/],
      [`A=${SECRET}\nA=${SECRET}`, /^f:2: A is defined more than once\.$/],
      ["EMPTY=\nX=''", /^f:1: EMPTY is empty\.$/],
      [`Q="${SECRET}`, /^f:1: Q has an unterminated quote/],
    ];
    for (const [text, message] of cases) {
      let error: Error | undefined;
      try { parseSecretFile(text, "f"); } catch (err) { error = err as Error; }
      expect(error?.message).toMatch(message);
      expect(error?.message).not.toContain(SECRET);
    }
  });

  it("loads a file relative to cwd and marks every entry as a secret", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "vesyx-secret-file-"));
    try {
      fs.writeFileSync(path.join(dir, "deploy.secrets"), `API_TOKEN=${SECRET}\nOTHER=from-file\n`);
      const opts = parseCliArgs(
        ["--secret-file", "deploy.secrets", "--secret=OTHER"],
        dir,
        { OTHER: "from-host" },
      );
      expect(opts.env).toMatchObject({ API_TOKEN: SECRET, OTHER: "from-host" });
      expect(opts.secretNames).toEqual(["API_TOKEN", "OTHER"]);
      expect(() => parseCliArgs(["--secret-file=missing.secrets"], dir, {})).toThrow(
        `Cannot read secret file ${path.join(dir, "missing.secrets")} (ENOENT).`,
      );
      expect(() => parseCliArgs(["--secret-file"], dir, {})).toThrow("Missing path for --secret-file.");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("live --secret run", () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it("gives the guest the real value but redacts it from piped output", async () => {
    let stdout = "";
    let stderr = "";
    vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
      stdout += Buffer.from(chunk).toString();
      return true;
    });
    vi.spyOn(process.stderr, "write").mockImplementation((chunk: string | Uint8Array) => {
      stderr += Buffer.from(chunk).toString();
      return true;
    });
    const code = await new UnkernelBackend().run({
      distro: "alpine",
      netMode: "none",
      env: { API_TOKEN: SECRET },
      secrets: [{ name: "API_TOKEN", value: SECRET }],
      command: [
        "/bin/sh", "-c",
        'echo "out=$API_TOKEN"; echo "err=$API_TOKEN" >&2; [ "$API_TOKEN" = "' + SECRET + '" ] && echo guest-saw-real-value',
      ],
    });
    vi.restoreAllMocks();
    expect(code).toBe(0);
    expect(stdout).toContain("out=[REDACTED:API_TOKEN]");
    expect(stdout).toContain("guest-saw-real-value");
    expect(stderr).toContain("err=[REDACTED:API_TOKEN]");
    expect(stdout + stderr).not.toContain(SECRET);
  }, 90_000);
});
