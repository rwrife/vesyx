import path from "node:path";
import { NetStack, type KernelInstance, type Subprocess } from "unkernel";
import { parseMemoryMiB, SandboxSession } from "../backend/session.js";
import type { PortForward } from "../backend/forward.js";
import { OverlayFs } from "../fs/overlay-fs.js";
import { SecretRedactor, type NamedSecret } from "../utils/redact.js";
import { createManagedBackend, type FlowEvent } from "./backend.js";
import type { NetworkConfig, ServiceDef } from "./config.js";
import { NetworkPolicy } from "./policy.js";

export interface NetworkGroupOptions {
  /** Base directory for relative `mount` paths. Default process.cwd(). */
  baseDir?: string;
  /** Receives lifecycle lines and command output (`[svc] ...`). */
  log?: (line: string) => void;
  /** Receives every allow/deny decision the data plane makes. */
  onFlow?: (event: FlowEvent) => void;
  /** Where service `secrets` are read from. Default process.env. */
  hostEnv?: Record<string, string | undefined>;
}

/**
 * Look up a service's `secrets` in the host environment. Throws (naming the
 * variable, never a value) when one is unset or empty.
 */
export function resolveServiceSecrets(
  name: string,
  svc: ServiceDef,
  hostEnv: Record<string, string | undefined> = process.env,
): NamedSecret[] {
  return svc.secrets.map((secret) => {
    const value = hostEnv[secret];
    if (value === undefined || value === "") {
      throw new Error(
        `service "${name}" needs secret ${secret}, which is not set (or is empty) in the host environment.`,
      );
    }
    return { name: secret, value };
  });
}

export interface RunningService {
  readonly name: string;
  readonly address: string;
  readonly session: SandboxSession;
  readonly process?: Subprocess;
  readonly forwards: PortForward[];
}

async function pipeLines(
  stream: ReadableStream<Uint8Array>,
  prefix: string,
  log: (line: string) => void,
  secrets: NamedSecret[] = [],
): Promise<void> {
  const decoder = new TextDecoder();
  const redactor = new SecretRedactor(secrets);
  let buf = "";
  const emit = (bytes: Uint8Array, final = false): void => {
    buf += decoder.decode(bytes, { stream: !final });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      log(`${prefix}${buf.slice(0, nl)}`);
      buf = buf.slice(nl + 1);
    }
  };
  const reader = stream.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      emit(redactor.push(value));
    }
  } catch {
    // The VM went away.
  }
  emit(redactor.flush(), true);
  if (buf) log(`${prefix}${buf}`);
}

/**
 * A set of sandbox VMs wired together by a network manifest. Each VM gets
 * a private `NetStack` whose backend enforces the compiled policy; VM-to-VM
 * traffic is carried over vsock, so nothing is exposed on the host except
 * explicit `publish` entries (bound to 127.0.0.1).
 */
export class NetworkGroup {
  readonly policy: NetworkPolicy;
  private readonly services = new Map<string, RunningService>();
  private readonly vms = new Map<string, KernelInstance>();
  private stopped = false;

  private constructor(policy: NetworkPolicy) {
    this.policy = policy;
  }

  static async start(
    config: NetworkConfig,
    options: NetworkGroupOptions = {},
  ): Promise<NetworkGroup> {
    const group = new NetworkGroup(new NetworkPolicy(config));
    const log = options.log ?? (() => {});
    const baseDir = options.baseDir ?? process.cwd();
    // Fail on a missing secret before any VM boots.
    const secrets = new Map(
      group.policy.serviceNames.map((name) => [
        name,
        resolveServiceSecrets(name, group.policy.service(name), options.hostEnv),
      ]),
    );
    try {
      // Boot every VM first so peers exist before any command runs.
      for (const name of group.policy.serviceNames) {
        const svc = group.policy.service(name);
        log(`starting ${name} (${svc.distro}, ${group.policy.addressOf(name)})`);
        const backend = createManagedBackend({
          policy: group.policy,
          service: name,
          peers: (peer) => group.vms.get(peer),
          ...(options.onFlow ? { onFlow: options.onFlow } : {}),
        });
        const session = await SandboxSession.start({
          distro: svc.distro,
          netDevice: new NetStack({ backend, hostLoopback: true }),
          ...(svc.cpus !== undefined ? { cpus: svc.cpus } : {}),
          ...(svc.memory !== undefined
            ? { memoryMiB: parseMemoryMiB(String(svc.memory)) }
            : {}),
          ...(svc.mount
            ? { fs: new OverlayFs(path.resolve(baseDir, svc.mount)) }
            : {}),
        });
        group.vms.set(name, session.vm);
        group.services.set(name, {
          name,
          address: group.policy.addressOf(name),
          session,
          forwards: [],
        });
      }

      for (const name of group.policy.serviceNames) {
        const svc = group.policy.service(name);
        const running = group.services.get(name)!;
        let proc: Subprocess | undefined;
        if (svc.command) {
          const svcSecrets = secrets.get(name)!;
          proc = await running.session.spawnPipes("/bin/sh", ["-c", svc.command], {
            env: { ...svc.env, ...Object.fromEntries(svcSecrets.map((s) => [s.name, s.value])) },
          });
          void pipeLines(proc.stdout, `[${name}] `, log, svcSecrets);
          void pipeLines(proc.stderr, `[${name}] `, log, svcSecrets);
          void proc.ended.then((end) => {
            if (!group.stopped) {
              log(
                `[${name}] command ended (${end.type === "exit" ? `exit ${end.code}` : end.type})`,
              );
            }
          });
        }
        const forwards: PortForward[] = [];
        for (const pub of svc.publish) {
          const fwd = await running.session.forward(pub.hostPort, pub.guestPort);
          forwards.push(fwd);
          log(`published ${name}:${pub.guestPort} at http://127.0.0.1:${fwd.hostPort}`);
        }
        group.services.set(name, { ...running, process: proc, forwards });
      }
    } catch (err) {
      await group.stop();
      throw err;
    }
    return group;
  }

  get(name: string): RunningService {
    const svc = this.services.get(name);
    if (!svc) throw new Error(`Unknown service ${JSON.stringify(name)}`);
    return svc;
  }

  list(): RunningService[] {
    return [...this.services.values()];
  }

  /** Stop every VM (idempotent). */
  async stop(): Promise<void> {
    if (this.stopped) return;
    this.stopped = true;
    const all = [...this.services.values()];
    await Promise.allSettled(
      all.map(async (svc) => {
        await svc.process?.close().catch(() => {});
        await svc.session.stop();
      }),
    );
    this.services.clear();
    this.vms.clear();
  }
}
