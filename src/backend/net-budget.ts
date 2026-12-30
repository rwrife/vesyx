import type { NetBackend, NetConnection, NetConnectionEvents } from "unkernel";

type UdpFn = NonNullable<NetBackend["udp"]>;
type DatagramEvents = Parameters<UdpFn>[1];
type DatagramSocket = ReturnType<UdpFn>;

/** Guest network payload bytes carried so far. */
export interface NetUsage {
  /** Guest -> remote (TCP payload written plus UDP datagrams sent). */
  sentBytes: number;
  /** Remote -> guest (TCP payload received plus UDP datagrams received). */
  receivedBytes: number;
}

export interface NetBudgetOptions {
  /** Maximum combined sent + received payload bytes. Positive integer. */
  maxBytes: number;
  /** Called once, when traffic would first exceed `maxBytes`. */
  onExceeded?: (usage: NetUsage) => void;
}

export interface BudgetedNetBackend extends NetBackend {
  /** A snapshot of the bytes carried so far. */
  readonly usage: NetUsage;
  /** True once the budget has tripped; all traffic is then refused. */
  readonly exceeded: boolean;
}

export class NetBudgetExceededError extends Error {
  readonly code: string;
  constructor(maxBytes: number, code: "ECONNRESET" | "ECONNREFUSED") {
    super(`network budget of ${maxBytes} bytes exceeded`);
    this.name = "NetBudgetExceededError";
    this.code = code;
  }
}

/**
 * Wrap a NetBackend so the guest's combined TCP and UDP payload never
 * exceeds `maxBytes`. The chunk or datagram that would cross the limit is
 * dropped, every open flow is closed with an error, and every later
 * connection, datagram flow and DNS lookup is refused. Counting covers
 * payload only: TCP/IP headers and the DNS lookups the backend answers
 * itself are not counted.
 */
export function budgetBackend(
  inner: NetBackend,
  options: NetBudgetOptions,
): BudgetedNetBackend {
  const { maxBytes } = options;
  if (!Number.isSafeInteger(maxBytes) || maxBytes <= 0) {
    throw new RangeError(`network budget must be a positive integer number of bytes, got ${maxBytes}`);
  }

  let sent = 0;
  let received = 0;
  let exceeded = false;
  const kills = new Set<() => void>();

  const trip = (): void => {
    if (exceeded) return;
    exceeded = true;
    for (const kill of [...kills]) kill();
    kills.clear();
    options.onExceeded?.({ sentBytes: sent, receivedBytes: received });
  };

  /** Account for `n` bytes; false (and trip) if they don't fit. */
  const consume = (n: number, direction: "sent" | "received"): boolean => {
    if (exceeded) return false;
    if (sent + received + n > maxBytes) {
      trip();
      return false;
    }
    if (direction === "sent") sent += n;
    else received += n;
    return true;
  };

  const backend: BudgetedNetBackend = {
    get usage() {
      return { sentBytes: sent, receivedBytes: received };
    },
    get exceeded() {
      return exceeded;
    },

    connect(addr, ev): NetConnection {
      if (exceeded) return refusedConnection(ev, new NetBudgetExceededError(maxBytes, "ECONNREFUSED"));
      let done = false;
      const finish = (err: Error | null): void => {
        if (done) return;
        done = true;
        kills.delete(kill);
        ev.onClose(err);
      };
      const guarded: NetConnectionEvents = {
        onConnect: () => {
          if (!done) ev.onConnect();
        },
        onData: (data) => {
          if (!done && consume(data.length, "received")) ev.onData(data);
        },
        onEnd: () => {
          if (!done) ev.onEnd();
        },
        onDrain: () => {
          if (!done) ev.onDrain();
        },
        onClose: finish,
      };
      const conn = inner.connect(addr, guarded);
      const kill = (): void => {
        if (done) return;
        conn.destroy();
        // Report asynchronously: trip() may run inside the guest's own write().
        queueMicrotask(() => finish(new NetBudgetExceededError(maxBytes, "ECONNRESET")));
      };
      kills.add(kill);
      return {
        write(data) {
          if (!done && consume(data.length, "sent")) conn.write(data);
        },
        end() {
          if (!done) conn.end();
        },
        destroy() {
          done = true;
          kills.delete(kill);
          conn.destroy();
        },
        pause: () => conn.pause(),
        resume: () => conn.resume(),
        get buffered() {
          return conn.buffered;
        },
      };
    },

    async lookup(name) {
      if (exceeded) throw new NetBudgetExceededError(maxBytes, "ECONNREFUSED");
      return inner.lookup(name);
    },
  };

  if (inner.udp) {
    const udp = inner.udp.bind(inner);
    backend.udp = (addr, ev): DatagramSocket => {
      if (exceeded) {
        queueMicrotask(() => ev.onClose(new NetBudgetExceededError(maxBytes, "ECONNREFUSED")));
        return { send() {}, close() {} };
      }
      let done = false;
      const finish = (err: Error | null): void => {
        if (done) return;
        done = true;
        kills.delete(kill);
        ev.onClose(err);
      };
      const guarded: DatagramEvents = {
        onMessage: (data) => {
          if (!done && consume(data.length, "received")) ev.onMessage(data);
        },
        onClose: finish,
      };
      const sock = udp(addr, guarded);
      const kill = (): void => {
        if (done) return;
        sock.close();
        queueMicrotask(() => finish(new NetBudgetExceededError(maxBytes, "ECONNRESET")));
      };
      kills.add(kill);
      return {
        send(data) {
          if (!done && consume(data.length, "sent")) sock.send(data);
        },
        close() {
          done = true;
          kills.delete(kill);
          sock.close();
        },
      };
    };
  }
  if (inner.ping) {
    const ping = inner.ping.bind(inner);
    backend.ping = (host, timeoutMs) => (exceeded ? Promise.resolve(false) : ping(host, timeoutMs));
  }
  if (inner.close) {
    const close = inner.close.bind(inner);
    backend.close = () => close();
  }
  return backend;
}

function refusedConnection(ev: NetConnectionEvents, err: Error): NetConnection {
  let destroyed = false;
  queueMicrotask(() => {
    if (!destroyed) ev.onClose(err);
  });
  return {
    write() {},
    end() {},
    destroy() {
      destroyed = true;
    },
    pause() {},
    resume() {},
    buffered: 0,
  };
}
